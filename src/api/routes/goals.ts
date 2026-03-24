import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';
import { syncGoalProgress } from '../../services/goalProgress';

const router = Router();
router.use(requireAuth);

const goalInclude = {
  milestones: true,
  tasks: {
    select: {
      id: true,
      title: true,
      completed: true,
      status: true,
      dueDate: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' as const },
  },
} as const;

function prismaGoalsErrorMessage(e: unknown): string {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === 'P2021' || e.code === 'P2022') {
      return 'Database schema is out of date. Run: npx prisma db push (from the project root, with DATABASE_URL set).';
    }
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (/column|does not exist|Unknown column|relation/i.test(msg)) {
    return 'Database schema may be out of date. Run: npx prisma db push';
  }
  return msg;
}

router.get('/', async (req, res) => {
  try {
    const goals = await prisma.goal.findMany({
      where: { userId: req.user!.userId },
      include: goalInclude,
      orderBy: { targetDate: 'asc' },
    });
    res.json({ goals });
  } catch (e) {
    console.error('[goals GET]', e);
    res.status(500).json({ error: prismaGoalsErrorMessage(e) });
  }
});

router.post('/', async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const { title, description, targetDate, progress = 0, milestones: milestonesRaw } = body;
    const t = title != null && String(title).trim() ? String(title).trim() : 'New goal';
    if (targetDate == null || targetDate === '') {
      return res.status(400).json({ error: 'targetDate is required' });
    }
    const td = new Date(String(targetDate));
    if (Number.isNaN(td.getTime())) {
      return res.status(400).json({ error: 'Invalid targetDate' });
    }
    const desc = description != null && description !== '' ? String(description) : undefined;
    const rawList = Array.isArray(milestonesRaw) ? milestonesRaw : [];
    const milestoneCreates = (rawList as { text?: string }[])
      .map((m) => String(m?.text ?? '').trim())
      .filter(Boolean)
      .map((text) => ({ text }));

    const goal = await prisma.goal.create({
      data: {
        userId: req.user!.userId,
        title: t,
        description: desc,
        targetDate: td,
        progress: Number(progress) || 0,
        ...(milestoneCreates.length > 0 ? { milestones: { create: milestoneCreates } } : {}),
      },
      include: goalInclude,
    });
    res.status(201).json({ goal });
  } catch (e) {
    console.error('[goals POST]', e);
    res.status(500).json({ error: prismaGoalsErrorMessage(e) });
  }
});

router.put('/:id', async (req, res) => {
  const g = await prisma.goal.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!g) return res.status(404).json({ error: 'Goal not found' });
  const { title, description, targetDate, progress } = req.body;
  const goal = await prisma.goal.update({
    where: { id: g.id },
    data: {
      title,
      description,
      targetDate: targetDate ? new Date(targetDate) : undefined,
      progress,
    },
    include: goalInclude,
  });
  res.json({ goal });
});

router.delete('/:id', async (req, res) => {
  const g = await prisma.goal.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!g) return res.status(404).json({ error: 'Goal not found' });
  await prisma.goal.delete({ where: { id: g.id } });
  res.json({ success: true });
});

router.post('/:id/milestones', async (req, res) => {
  const g = await prisma.goal.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!g) return res.status(404).json({ error: 'Goal not found' });
  const { text } = req.body;
  const m = await prisma.milestone.create({ data: { goalId: g.id, text } });
  await syncGoalProgress(prisma, g.id);
  res.status(201).json({ milestone: m });
});

router.patch('/milestones/:mid', async (req, res) => {
  const m = await prisma.milestone.findFirst({
    where: { id: req.params.mid },
    include: { goal: true },
  });
  if (!m || m.goal.userId !== req.user!.userId) return res.status(404).json({ error: 'Not found' });
  const { text, completed } = req.body;
  const milestone = await prisma.milestone.update({
    where: { id: m.id },
    data: { text, completed },
  });
  await syncGoalProgress(prisma, m.goalId);
  res.json({ milestone });
});

export default router;
