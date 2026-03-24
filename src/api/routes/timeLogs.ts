import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';
import { requirePlan } from '../middleware/requirePlan';

const router = Router();
router.use(requireAuth, requirePlan('PRO'));

router.get('/', async (req, res) => {
  const logs = await prisma.timeLog.findMany({
    where: { userId: req.user!.userId },
    orderBy: { startTime: 'desc' },
    take: 500,
  });
  res.json({ logs });
});

router.post('/', async (req, res) => {
  const { taskId, projectId, label, startTime, endTime, duration } = req.body;
  const log = await prisma.timeLog.create({
    data: {
      userId: req.user!.userId,
      taskId,
      projectId,
      label,
      startTime: new Date(startTime),
      endTime: new Date(endTime),
      duration: Number(duration),
    },
  });
  res.status(201).json({ log });
});

router.delete('/:id', async (req, res) => {
  const log = await prisma.timeLog.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!log) return res.status(404).json({ error: 'Not found' });
  await prisma.timeLog.delete({ where: { id: log.id } });
  res.json({ success: true });
});

export default router;
