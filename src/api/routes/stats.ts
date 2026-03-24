import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  const uid = req.user!.userId;
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  const [notesCount, tasksToday, habits, journalCount] = await Promise.all([
    prisma.note.count({ where: { userId: uid } }),
    prisma.task.count({
      where: {
        OR: [{ creatorId: uid }, { assigneeId: uid }],
        dueDate: { gte: startOfDay, lte: new Date(startOfDay.getTime() + 86400000) },
        completed: false,
      },
    }),
    prisma.habit.findMany({
      where: { userId: uid },
      include: { checks: true },
    }),
    prisma.journalEntry.count({ where: { userId: uid } }),
  ]);

  let maxStreak = 0;
  for (const h of habits) {
    const dates = new Set(h.checks.map((c) => c.date));
    let streak = 0;
    for (let i = 0; i < 365; i++) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      if (dates.has(key)) streak++;
      else if (i === 0) break;
      else break;
    }
    maxStreak = Math.max(maxStreak, streak);
  }

  res.json({
    notesCount,
    tasksToday,
    habitStreak: maxStreak,
    journalDays: journalCount,
  });
});

export default router;
