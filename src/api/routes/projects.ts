import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';
import { requirePlan } from '../middleware/requirePlan';

const router = Router();
router.use(requireAuth, requirePlan('PRO'));

function parseDateOrUndefined(v: unknown): Date | undefined {
  if (!v) return undefined;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return undefined;
  return d;
}

function projectErrorMessage(e: unknown): string {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === 'P2021' || e.code === 'P2022') {
      return 'Database schema is out of date. Run: npx prisma db push';
    }
  }
  return e instanceof Error ? e.message : String(e);
}

async function getOwnedProject(projectId: string, userId: string) {
  return prisma.project.findFirst({
    where: { id: projectId, userId },
    select: { id: true, userId: true },
  });
}

async function refreshProjectSpent(projectId: string): Promise<void> {
  const total = await prisma.projectExpense.aggregate({
    where: { projectId },
    _sum: { amount: true },
  });
  await prisma.project.update({
    where: { id: projectId },
    data: { spent: total._sum.amount ?? 0 },
  });
}

router.get('/', async (req, res) => {
  try {
    const projects = await prisma.project.findMany({
      where: { userId: req.user!.userId },
      include: {
        tasks: { select: { id: true, status: true } },
        goals: { select: { id: true, status: true } },
        milestones: { select: { id: true, completed: true } },
        risks: { select: { id: true, status: true, riskScore: true } },
        expenses: { select: { amount: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const enriched = projects.map((p) => {
      const total = p.tasks.length;
      const done = p.tasks.filter((t) => t.status === 'completed').length;
      const progress = total > 0 ? Math.round((done / total) * 100) : 0;
      const spent = p.expenses.reduce((s, e) => s + e.amount, 0);
      return { ...p, progress, spent };
    });

    res.json({ projects: enriched });
  } catch (e) {
    res.status(500).json({ error: projectErrorMessage(e) });
  }
});

router.get('/stats', async (req, res) => {
  try {
    const projects = await prisma.project.findMany({
      where: { userId: req.user!.userId },
      include: {
        tasks: { select: { status: true, priority: true } },
        risks: { select: { riskScore: true, category: true } },
        expenses: { select: { amount: true, isPlanned: true } },
      },
    });

    const statusCount = {
      not_started: 0,
      in_progress: 0,
      completed: 0,
      on_hold: 0,
    };
    for (const p of projects) {
      const key = p.status as keyof typeof statusCount;
      if (key in statusCount) statusCount[key] += 1;
    }

    const taskStatusCount = { not_started: 0, in_progress: 0, completed: 0 };
    const priorityCount = { low: 0, medium: 0, high: 0 };
    for (const p of projects) {
      for (const t of p.tasks) {
        const st = t.status as keyof typeof taskStatusCount;
        const pr = t.priority as keyof typeof priorityCount;
        if (st in taskStatusCount) taskStatusCount[st] += 1;
        if (pr in priorityCount) priorityCount[pr] += 1;
      }
    }

    const totalBudget = projects.reduce((s, p) => s + (p.budget ?? 0), 0);
    const totalSpent = projects.reduce((s, p) => s + p.expenses.reduce((es, e) => es + e.amount, 0), 0);

    res.json({
      projectsByStatus: Object.entries(statusCount).map(([name, value]) => ({ name, value })),
      tasksByStatus: Object.entries(taskStatusCount).map(([name, value]) => ({ name, value })),
      tasksByPriority: Object.entries(priorityCount).map(([name, value]) => ({ name, value })),
      budget: { total: totalBudget, spent: totalSpent, remaining: totalBudget - totalSpent },
      totals: {
        projects: projects.length,
        tasks: projects.reduce((s, p) => s + p.tasks.length, 0),
        risks: projects.reduce((s, p) => s + p.risks.length, 0),
      },
    });
  } catch (e) {
    res.status(500).json({ error: projectErrorMessage(e) });
  }
});

router.post('/', async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const title = body.title ? String(body.title).trim() : '';
    if (!title) return res.status(400).json({ error: 'title is required' });

    const project = await prisma.project.create({
      data: {
        userId: req.user!.userId,
        title,
        description: body.description ? String(body.description) : null,
        status: body.status ? String(body.status) : undefined,
        color: body.color ? String(body.color) : undefined,
        icon: body.icon ? String(body.icon) : undefined,
        startDate: parseDateOrUndefined(body.startDate),
        dueDate: parseDateOrUndefined(body.dueDate),
        budget: body.budget !== undefined && body.budget !== '' ? Number(body.budget) : undefined,
        ownerId: body.ownerId ? String(body.ownerId) : null,
      },
    });
    res.status(201).json({ project });
  } catch (e) {
    res.status(500).json({ error: projectErrorMessage(e) });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const project = await prisma.project.findFirst({
      where: { id: req.params.id, userId: req.user!.userId },
      include: {
        tasks: { orderBy: { createdAt: 'desc' } },
        goals: { orderBy: { createdAt: 'desc' } },
        risks: { orderBy: { riskScore: 'desc' } },
        expenses: { orderBy: { date: 'desc' } },
        milestones: { orderBy: { dueDate: 'asc' } },
        resources: { orderBy: { createdAt: 'desc' } },
        docs: { orderBy: { updatedAt: 'desc' } },
      },
    });
    if (!project) return res.status(404).json({ error: 'Project not found' });
    res.json({ project });
  } catch (e) {
    res.status(500).json({ error: projectErrorMessage(e) });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const p = await getOwnedProject(req.params.id, req.user!.userId);
    if (!p) return res.status(404).json({ error: 'Project not found' });
    const body = req.body as Record<string, unknown>;
    const updated = await prisma.project.update({
      where: { id: p.id },
      data: {
        title: body.title !== undefined ? String(body.title) : undefined,
        description: body.description !== undefined ? (body.description ? String(body.description) : null) : undefined,
        status: body.status !== undefined ? String(body.status) : undefined,
        color: body.color !== undefined ? String(body.color) : undefined,
        icon: body.icon !== undefined ? String(body.icon) : undefined,
        startDate: body.startDate !== undefined ? parseDateOrUndefined(body.startDate) ?? null : undefined,
        dueDate: body.dueDate !== undefined ? parseDateOrUndefined(body.dueDate) ?? null : undefined,
        budget: body.budget !== undefined ? (body.budget === '' ? null : Number(body.budget)) : undefined,
        progress: body.progress !== undefined ? Number(body.progress) : undefined,
        ownerId: body.ownerId !== undefined ? (body.ownerId ? String(body.ownerId) : null) : undefined,
      },
    });
    res.json({ project: updated });
  } catch (e) {
    res.status(500).json({ error: projectErrorMessage(e) });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const p = await getOwnedProject(req.params.id, req.user!.userId);
    if (!p) return res.status(404).json({ error: 'Project not found' });
    await prisma.project.delete({ where: { id: p.id } });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: projectErrorMessage(e) });
  }
});

router.get('/:id/tasks', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const tasks = await prisma.projectTask.findMany({
    where: { projectId: p.id },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ tasks });
});

router.post('/:id/tasks', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const body = req.body as Record<string, unknown>;
  const title = body.title ? String(body.title).trim() : '';
  if (!title) return res.status(400).json({ error: 'title is required' });
  const task = await prisma.projectTask.create({
    data: {
      projectId: p.id,
      title,
      description: body.description ? String(body.description) : null,
      status: body.status ? String(body.status) : undefined,
      priority: body.priority ? String(body.priority) : undefined,
      dueDate: parseDateOrUndefined(body.dueDate),
      assigneeId: body.assigneeId ? String(body.assigneeId) : null,
    },
  });
  res.status(201).json({ task });
});

router.put('/:id/tasks/:taskId', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const current = await prisma.projectTask.findFirst({ where: { id: req.params.taskId, projectId: p.id } });
  if (!current) return res.status(404).json({ error: 'Task not found' });
  const body = req.body as Record<string, unknown>;
  const task = await prisma.projectTask.update({
    where: { id: current.id },
    data: {
      title: body.title !== undefined ? String(body.title) : undefined,
      description: body.description !== undefined ? (body.description ? String(body.description) : null) : undefined,
      status: body.status !== undefined ? String(body.status) : undefined,
      priority: body.priority !== undefined ? String(body.priority) : undefined,
      dueDate: body.dueDate !== undefined ? parseDateOrUndefined(body.dueDate) ?? null : undefined,
      assigneeId: body.assigneeId !== undefined ? (body.assigneeId ? String(body.assigneeId) : null) : undefined,
    },
  });
  res.json({ task });
});

router.delete('/:id/tasks/:taskId', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const current = await prisma.projectTask.findFirst({ where: { id: req.params.taskId, projectId: p.id } });
  if (!current) return res.status(404).json({ error: 'Task not found' });
  await prisma.projectTask.delete({ where: { id: current.id } });
  res.json({ success: true });
});

router.post('/:id/goals', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const body = req.body as Record<string, unknown>;
  const title = body.title ? String(body.title).trim() : '';
  if (!title) return res.status(400).json({ error: 'title is required' });
  const goal = await prisma.projectGoal.create({
    data: {
      projectId: p.id,
      title,
      status: body.status ? String(body.status) : undefined,
      progress: body.progress !== undefined ? Number(body.progress) : undefined,
      dueDate: parseDateOrUndefined(body.dueDate),
    },
  });
  res.status(201).json({ goal });
});

router.put('/:id/goals/:goalId', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const current = await prisma.projectGoal.findFirst({ where: { id: req.params.goalId, projectId: p.id } });
  if (!current) return res.status(404).json({ error: 'Goal not found' });
  const body = req.body as Record<string, unknown>;
  const goal = await prisma.projectGoal.update({
    where: { id: current.id },
    data: {
      title: body.title !== undefined ? String(body.title) : undefined,
      status: body.status !== undefined ? String(body.status) : undefined,
      progress: body.progress !== undefined ? Number(body.progress) : undefined,
      dueDate: body.dueDate !== undefined ? parseDateOrUndefined(body.dueDate) ?? null : undefined,
    },
  });
  res.json({ goal });
});

router.delete('/:id/goals/:goalId', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const current = await prisma.projectGoal.findFirst({ where: { id: req.params.goalId, projectId: p.id } });
  if (!current) return res.status(404).json({ error: 'Goal not found' });
  await prisma.projectGoal.delete({ where: { id: current.id } });
  res.json({ success: true });
});

router.post('/:id/risks', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const body = req.body as Record<string, unknown>;
  const title = body.title ? String(body.title).trim() : '';
  if (!title) return res.status(400).json({ error: 'title is required' });
  const risk = await prisma.projectRisk.create({
    data: {
      projectId: p.id,
      title,
      category: body.category ? String(body.category) : undefined,
      riskScore: body.riskScore !== undefined ? Number(body.riskScore) : undefined,
      mitigationNotes: body.mitigationNotes ? String(body.mitigationNotes) : null,
      status: body.status ? String(body.status) : undefined,
    },
  });
  res.status(201).json({ risk });
});

router.put('/:id/risks/:riskId', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const current = await prisma.projectRisk.findFirst({ where: { id: req.params.riskId, projectId: p.id } });
  if (!current) return res.status(404).json({ error: 'Risk not found' });
  const body = req.body as Record<string, unknown>;
  const risk = await prisma.projectRisk.update({
    where: { id: current.id },
    data: {
      title: body.title !== undefined ? String(body.title) : undefined,
      category: body.category !== undefined ? String(body.category) : undefined,
      riskScore: body.riskScore !== undefined ? Number(body.riskScore) : undefined,
      mitigationNotes: body.mitigationNotes !== undefined ? (body.mitigationNotes ? String(body.mitigationNotes) : null) : undefined,
      status: body.status !== undefined ? String(body.status) : undefined,
    },
  });
  res.json({ risk });
});

router.delete('/:id/risks/:riskId', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const current = await prisma.projectRisk.findFirst({ where: { id: req.params.riskId, projectId: p.id } });
  if (!current) return res.status(404).json({ error: 'Risk not found' });
  await prisma.projectRisk.delete({ where: { id: current.id } });
  res.json({ success: true });
});

router.post('/:id/expenses', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const body = req.body as Record<string, unknown>;
  const title = body.title ? String(body.title).trim() : '';
  if (!title) return res.status(400).json({ error: 'title is required' });
  const amount = Number(body.amount);
  if (Number.isNaN(amount)) return res.status(400).json({ error: 'amount must be a number' });
  const expense = await prisma.projectExpense.create({
    data: {
      projectId: p.id,
      title,
      amount,
      category: body.category ? String(body.category) : undefined,
      date: parseDateOrUndefined(body.date) ?? new Date(),
      isPlanned: Boolean(body.isPlanned),
    },
  });
  await refreshProjectSpent(p.id);
  res.status(201).json({ expense });
});

router.delete('/:id/expenses/:expId', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const current = await prisma.projectExpense.findFirst({ where: { id: req.params.expId, projectId: p.id } });
  if (!current) return res.status(404).json({ error: 'Expense not found' });
  await prisma.projectExpense.delete({ where: { id: current.id } });
  await refreshProjectSpent(p.id);
  res.json({ success: true });
});

router.post('/:id/milestones', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const body = req.body as Record<string, unknown>;
  const title = body.title ? String(body.title).trim() : '';
  if (!title) return res.status(400).json({ error: 'title is required' });
  const milestone = await prisma.projectMilestone.create({
    data: { projectId: p.id, title, dueDate: parseDateOrUndefined(body.dueDate) },
  });
  res.status(201).json({ milestone });
});

router.patch('/:id/milestones/:msId/complete', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const ms = await prisma.projectMilestone.findFirst({ where: { id: req.params.msId, projectId: p.id } });
  if (!ms) return res.status(404).json({ error: 'Milestone not found' });
  const milestone = await prisma.projectMilestone.update({
    where: { id: ms.id },
    data: { completed: !ms.completed, completedAt: !ms.completed ? new Date() : null },
  });
  res.json({ milestone });
});

router.post('/:id/resources', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const body = req.body as Record<string, unknown>;
  const name = body.name ? String(body.name).trim() : '';
  if (!name) return res.status(400).json({ error: 'name is required' });
  const resource = await prisma.projectResource.create({
    data: {
      projectId: p.id,
      name,
      role: body.role ? String(body.role) : null,
      email: body.email ? String(body.email) : null,
      avatar: body.avatar ? String(body.avatar) : null,
    },
  });
  res.status(201).json({ resource });
});

router.delete('/:id/resources/:resId', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const current = await prisma.projectResource.findFirst({ where: { id: req.params.resId, projectId: p.id } });
  if (!current) return res.status(404).json({ error: 'Resource not found' });
  await prisma.projectResource.delete({ where: { id: current.id } });
  res.json({ success: true });
});

router.post('/:id/docs', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const body = req.body as Record<string, unknown>;
  const title = body.title ? String(body.title).trim() : '';
  if (!title) return res.status(400).json({ error: 'title is required' });
  const doc = await prisma.projectDoc.create({
    data: {
      projectId: p.id,
      title,
      content: body.content ? String(body.content) : null,
      type: body.type ? String(body.type) : undefined,
    },
  });
  res.status(201).json({ doc });
});

router.put('/:id/docs/:docId', async (req, res) => {
  const p = await getOwnedProject(req.params.id, req.user!.userId);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  const current = await prisma.projectDoc.findFirst({ where: { id: req.params.docId, projectId: p.id } });
  if (!current) return res.status(404).json({ error: 'Doc not found' });
  const body = req.body as Record<string, unknown>;
  const doc = await prisma.projectDoc.update({
    where: { id: current.id },
    data: {
      title: body.title !== undefined ? String(body.title) : undefined,
      content: body.content !== undefined ? (body.content ? String(body.content) : null) : undefined,
      type: body.type !== undefined ? String(body.type) : undefined,
    },
  });
  res.json({ doc });
});

export default router;
