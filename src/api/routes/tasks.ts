import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';
import { requirePlan } from '../middleware/requirePlan';
import { syncGoalProgress, syncGoalsForTaskGoals } from '../../services/goalProgress';
import { sendTaskAssignment } from '../services/emailService';

const router = Router();
router.use(requireAuth);

const taskUserInclude = {
  subtasks: true,
  assignee: { select: { id: true, name: true, avatar: true } },
  creator: { select: { id: true, name: true, avatar: true } },
} as const;

router.get('/', async (req, res) => {
  const { status, priority, page = '1', limit = '50' } = req.query;
  const where: Record<string, unknown> = {
    OR: [{ creatorId: req.user!.userId }, { assigneeId: req.user!.userId }],
  };
  if (status) where.status = String(status).toUpperCase();
  if (priority) where.priority = String(priority);
  const tasks = await prisma.task.findMany({
    where,
    skip: (Number(page) - 1) * Number(limit),
    take: Number(limit),
    include: taskUserInclude,
    orderBy: { createdAt: 'desc' },
  });
  res.json({ tasks });
});

router.post('/', async (req, res) => {
  const plan = req.user!.plan?.toUpperCase();
  if (plan === 'FREE') {
    const count = await prisma.task.count({ where: { creatorId: req.user!.userId } });
    if (count >= 20)
      return res.status(403).json({ error: 'Task limit reached. Upgrade to Pro.', requiredPlan: 'PRO' });
  }
  const body = req.body as Record<string, unknown>;
  const {
    title: titleRaw,
    description: descRaw,
    dueDate,
    priority: priRaw = 'medium',
    subtasks = [],
    recurring: recRaw,
    recurringType: rtRaw,
    status,
    goalId: goalIdBody,
  } = body;
  const title = titleRaw != null ? String(titleRaw) : 'New task';
  const description = descRaw != null && descRaw !== '' ? String(descRaw) : undefined;
  const priority = String(priRaw);
  const recurring = Boolean(recRaw);
  const recurringType = rtRaw != null && rtRaw !== '' ? String(rtRaw) : undefined;
  const statusUpper = (status ? String(status).toUpperCase() : 'TODO') as
    | 'TODO'
    | 'IN_PROGRESS'
    | 'IN_REVIEW'
    | 'DONE';

  let resolvedGoalId: string | undefined;
  if (goalIdBody != null && goalIdBody !== '') {
    const g = await prisma.goal.findFirst({
      where: { id: String(goalIdBody), userId: req.user!.userId },
    });
    if (!g) return res.status(400).json({ error: 'Invalid goal' });
    resolvedGoalId = g.id;
  }

  const task = await prisma.task.create({
    data: {
      creatorId: req.user!.userId,
      title,
      description,
      dueDate: dueDate ? new Date(String(dueDate)) : undefined,
      priority,
      recurring,
      recurringType,
      status: statusUpper,
      completed: statusUpper === 'DONE',
      goalId: resolvedGoalId,
      subtasks: { create: (subtasks as { text: string }[]).map((s) => ({ text: String(s.text) })) },
    },
    include: taskUserInclude,
  });
  if (resolvedGoalId) await syncGoalProgress(prisma, resolvedGoalId);
  res.status(201).json({ task });
});

router.put('/:id', async (req, res) => {
  const task = await prisma.task.findFirst({
    where: {
      id: req.params.id,
      OR: [{ creatorId: req.user!.userId }, { assigneeId: req.user!.userId }],
    },
  });
  if (!task) return res.status(404).json({ error: 'Task not found' });
  const {
    title,
    description,
    dueDate,
    priority,
    completed,
    recurring,
    recurringType,
    status,
    assigneeId,
    goalId: goalIdBody,
  } = req.body as Record<string, unknown>;
  const prevGoalId = task.goalId;

  let goalIdUpdate: string | null | undefined;
  if (goalIdBody !== undefined) {
    if (goalIdBody === null || goalIdBody === '') {
      goalIdUpdate = null;
    } else {
      const g = await prisma.goal.findFirst({
        where: { id: String(goalIdBody), userId: req.user!.userId },
      });
      if (!g) return res.status(400).json({ error: 'Invalid goal' });
      goalIdUpdate = g.id;
    }
  }

  const updated = await prisma.task.update({
    where: { id: req.params.id },
    data: {
      title: title !== undefined ? String(title) : undefined,
      description: description !== undefined ? (description as string | null) : undefined,
      dueDate:
        dueDate === undefined
          ? undefined
          : dueDate === null || dueDate === ''
            ? null
            : new Date(String(dueDate)),
      priority: priority !== undefined ? String(priority) : undefined,
      completed: completed !== undefined ? Boolean(completed) : undefined,
      recurring: recurring !== undefined ? Boolean(recurring) : undefined,
      recurringType: recurringType !== undefined ? (recurringType as string | null) : undefined,
      status: status ? (String(status).toUpperCase() as 'TODO' | 'IN_PROGRESS' | 'IN_REVIEW' | 'DONE') : undefined,
      assigneeId: assigneeId !== undefined ? (assigneeId as string | null) : undefined,
      goalId: goalIdUpdate !== undefined ? goalIdUpdate : undefined,
    },
    include: taskUserInclude,
  });
  if (goalIdUpdate !== undefined || completed !== undefined || status) {
    await syncGoalsForTaskGoals(prisma, prevGoalId, updated.goalId);
  }
  res.json({ task: updated });
});

router.patch('/:id/complete', async (req, res) => {
  const task = await prisma.task.findFirst({
    where: {
      id: req.params.id,
      OR: [{ creatorId: req.user!.userId }, { assigneeId: req.user!.userId }],
    },
  });
  if (!task) return res.status(404).json({ error: 'Task not found' });
  const updated = await prisma.task.update({
    where: { id: req.params.id },
    data: { completed: !task.completed, status: !task.completed ? 'DONE' : 'TODO' },
    include: taskUserInclude,
  });
  if (updated.goalId) await syncGoalProgress(prisma, updated.goalId);
  res.json({ task: updated });
});

router.delete('/:id', async (req, res) => {
  const task = await prisma.task.findFirst({
    where: { id: req.params.id, creatorId: req.user!.userId },
  });
  if (!task) return res.status(404).json({ error: 'Task not found or unauthorized' });
  const gid = task.goalId;
  await prisma.task.delete({ where: { id: req.params.id } });
  if (gid) await syncGoalProgress(prisma, gid);
  res.json({ success: true });
});

router.post('/:id/assign', requirePlan('ENTERPRISE'), async (req, res) => {
  const { assigneeId } = req.body as { assigneeId: string };
  const task = await prisma.task.findFirst({
    where: { id: req.params.id, creatorId: req.user!.userId },
  });
  if (!task) return res.status(404).json({ error: 'Task not found' });
  const assignee = await prisma.user.findUnique({ where: { id: assigneeId } });
  if (!assignee || assignee.enterpriseId !== req.user!.enterpriseId) {
    return res.status(400).json({ error: 'Assignee must be a member of your enterprise' });
  }
  const updated = await prisma.task.update({
    where: { id: req.params.id },
    data: { assigneeId },
    include: taskUserInclude,
  });
  const creator = await prisma.user.findUnique({ where: { id: req.user!.userId } });
  if (creator) void sendTaskAssignment(assignee, updated, creator.name);
  res.json({ task: updated });
});

router.get('/team', requirePlan('ENTERPRISE'), async (req, res) => {
  const enterprise = await prisma.enterprise.findUnique({
    where: { ownerId: req.user!.userId },
    include: { members: { select: { id: true } } },
  });
  const memberIds = enterprise?.members.map((m) => m.id) ?? [];
  const allIds = [req.user!.userId, ...memberIds];
  const tasks = await prisma.task.findMany({
    where: { OR: [{ creatorId: { in: allIds } }, { assigneeId: { in: allIds } }] },
    include: taskUserInclude,
    orderBy: { createdAt: 'desc' },
  });
  res.json({ tasks });
});

export default router;
