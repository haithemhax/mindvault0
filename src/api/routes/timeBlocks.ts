import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';
import { requirePlan } from '../middleware/requirePlan';

const router = Router();
router.use(requireAuth);

/** Parse HH:MM or HH:MM:SS (and optional fractional seconds) to minutes from midnight. */
function timeToMinutes(time: string): number {
  const s = time.trim();
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (!m) {
    const parts = s.split(':').map(Number);
    return (parts[0] || 0) * 60 + (parts[1] || 0);
  }
  const h = Math.min(23, Math.max(0, parseInt(m[1], 10)));
  const min = Math.min(59, Math.max(0, parseInt(m[2], 10)));
  const sec = m[3] != null ? Math.min(59, Math.max(0, parseInt(m[3], 10))) : 0;
  return h * 60 + min + sec / 60;
}

/** Store/compare as HH:MM so DB and clients stay consistent. */
function toHmString(time: string): string {
  const total = timeToMinutes(time);
  const rounded = Math.round(total);
  const h = Math.floor(rounded / 60);
  const min = rounded % 60;
  return `${String(Math.min(23, Math.max(0, h))).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function overlaps(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  const ns = timeToMinutes(aStart);
  const ne = timeToMinutes(aEnd);
  const bs = timeToMinutes(bStart);
  const be = timeToMinutes(bEnd);
  // Touching intervals (end === start) do not overlap.
  return ns < be && ne > bs;
}

function findOverlap(
  startTime: string,
  endTime: string,
  others: { id: string; title: string; startTime: string; endTime: string }[],
): { id: string; title: string; startTime: string; endTime: string } | undefined {
  return others.find((b) => overlaps(startTime, endTime, b.startTime, b.endTime));
}

function todayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
}

/** GET / — list blocks (must stay before /:id routes) */
router.get('/', async (req, res) => {
  try {
    const { date, weekStart } = req.query;
    const plan = req.user!.plan?.toUpperCase() ?? 'FREE';

    if (weekStart && plan === 'FREE') {
      return res.status(403).json({
        error: 'Weekly view requires Pro plan',
        requiredPlan: 'PRO',
      });
    }

    const todayStr = todayYmd();
    let where: { userId: string; date?: string | { in: string[] } } = { userId: req.user!.userId };

    if (weekStart) {
      const start = new Date(String(weekStart));
      if (Number.isNaN(start.getTime())) {
        return res.status(400).json({ error: 'Invalid weekStart' });
      }
      const dates: string[] = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(start);
        d.setDate(d.getDate() + i);
        dates.push(d.toISOString().slice(0, 10));
      }
      where.date = { in: dates };
    } else if (date) {
      const d = String(date);
      if (plan === 'FREE' && d !== todayStr) {
        return res.status(403).json({
          error: "Free plan can only view today's blocks. Upgrade to Pro for other dates.",
          requiredPlan: 'PRO',
        });
      }
      where.date = d;
    } else {
      where.date = todayStr;
    }

    const blocks = await prisma.timeBlock.findMany({
      where,
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    });
    res.json({ blocks });
  } catch (e) {
    console.error('[time-blocks GET]', e);
    res.status(500).json({ error: e instanceof Error ? e.message : 'Failed to load blocks' });
  }
});

/** Enterprise team schedule */
router.get('/team', requirePlan('ENTERPRISE'), async (req, res) => {
  try {
    const { date } = req.query;
    const day = date ? String(date) : todayYmd();

    const me = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { enterpriseId: true },
    });
    if (!me?.enterpriseId) {
      return res.json({ blocks: [] });
    }

    const enterprise = await prisma.enterprise.findUnique({
      where: { id: me.enterpriseId },
      include: { members: { select: { id: true } } },
    });
    if (!enterprise) return res.json({ blocks: [] });

    const ids = new Set<string>([enterprise.ownerId, ...enterprise.members.map((m) => m.id)]);

    const blocks = await prisma.timeBlock.findMany({
      where: {
        userId: { in: [...ids] },
        date: day,
      },
      include: {
        user: { select: { id: true, name: true, avatar: true } },
      },
      orderBy: { startTime: 'asc' },
    });
    res.json({ blocks });
  } catch (e) {
    console.error('[time-blocks team]', e);
    res.status(500).json({ error: e instanceof Error ? e.message : 'Failed' });
  }
});

router.get('/templates', requirePlan('PRO'), async (req, res) => {
  try {
    const templates = await prisma.timeBlockTemplate.findMany({
      where: { userId: req.user!.userId },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ templates });
  } catch (e) {
    console.error('[time-blocks templates GET]', e);
    res.status(500).json({ error: e instanceof Error ? e.message : 'Failed' });
  }
});

router.post('/templates', requirePlan('PRO'), async (req, res) => {
  try {
    const { name, blocks } = req.body as { name?: string; blocks?: unknown };
    if (!name?.trim()) return res.status(400).json({ error: 'name is required' });
    const template = await prisma.timeBlockTemplate.create({
      data: {
        userId: req.user!.userId,
        name: name.trim(),
        blocks: blocks === undefined ? [] : (blocks as object),
      },
    });
    res.status(201).json({ template });
  } catch (e) {
    console.error('[time-blocks templates POST]', e);
    res.status(500).json({ error: e instanceof Error ? e.message : 'Failed' });
  }
});

router.post('/templates/:id/apply', requirePlan('PRO'), async (req, res) => {
  try {
    const { date } = req.body as { date?: string };
    if (!date) return res.status(400).json({ error: 'date is required' });

    const template = await prisma.timeBlockTemplate.findFirst({
      where: { id: req.params.id, userId: req.user!.userId },
    });
    if (!template) return res.status(404).json({ error: 'Template not found' });

    const raw = template.blocks as unknown;
    const arr = Array.isArray(raw) ? raw : [];
    const blocks = arr as {
      title?: string;
      startTime?: string;
      endTime?: string;
      color?: string;
      category?: string;
    }[];

    await prisma.timeBlock.deleteMany({
      where: { userId: req.user!.userId, date: String(date) },
    });

    if (blocks.length === 0) {
      return res.json({ success: true, count: 0 });
    }

    await prisma.timeBlock.createMany({
      data: blocks.map((b) => ({
        userId: req.user!.userId,
        title: String(b.title ?? 'Block'),
        date: String(date),
        startTime: String(b.startTime ?? '09:00'),
        endTime: String(b.endTime ?? '10:00'),
        color: b.color ?? '#6366F1',
        category: b.category ?? 'work',
      })),
    });

    res.json({ success: true, count: blocks.length });
  } catch (e) {
    console.error('[time-blocks apply]', e);
    res.status(500).json({ error: e instanceof Error ? e.message : 'Failed' });
  }
});

router.post('/', async (req, res) => {
  try {
    const plan = req.user!.plan?.toUpperCase() ?? 'FREE';
    const body = req.body as Record<string, unknown>;
    const title = body.title != null ? String(body.title) : '';
    const date = body.date != null ? String(body.date) : '';
    const startTime = body.startTime != null ? String(body.startTime) : '';
    const endTime = body.endTime != null ? String(body.endTime) : '';

    if (!title.trim() || !date || !startTime || !endTime) {
      return res.status(400).json({ error: 'title, date, startTime and endTime are required' });
    }

    const todayStr = todayYmd();
    if (plan === 'FREE' && date !== todayStr) {
      return res.status(403).json({
        error: "Free plan can only add blocks for today. Upgrade to Pro for other dates.",
        requiredPlan: 'PRO',
      });
    }

    if (plan === 'FREE') {
      const count = await prisma.timeBlock.count({
        where: { userId: req.user!.userId, date },
      });
      if (count >= 3) {
        return res.status(403).json({
          error: 'Free plan allows max 3 time blocks per day. Upgrade to Pro for unlimited.',
          requiredPlan: 'PRO',
        });
      }
    }

    const taskId = body.taskId ? String(body.taskId) : null;
    const habitId = body.habitId ? String(body.habitId) : null;
    if (taskId) {
      const t = await prisma.task.findFirst({
        where: { id: taskId, creatorId: req.user!.userId },
      });
      if (!t) return res.status(400).json({ error: 'Invalid task' });
    }
    if (habitId) {
      const h = await prisma.habit.findFirst({
        where: { id: habitId, userId: req.user!.userId },
      });
      if (!h) return res.status(400).json({ error: 'Invalid habit' });
    }

    const startNorm = toHmString(startTime);
    const endNorm = toHmString(endTime);
    if (timeToMinutes(startNorm) >= timeToMinutes(endNorm)) {
      return res.status(400).json({ error: 'endTime must be after startTime' });
    }

    const existing = await prisma.timeBlock.findMany({
      where: { userId: req.user!.userId, date },
    });
    const conflict = findOverlap(startNorm, endNorm, existing);
    if (conflict) {
      return res.status(409).json({
        error: `Time overlaps with "${conflict.title}" (${conflict.startTime}–${conflict.endTime}). Choose a different time or edit that block.`,
      });
    }

    const recurringDays = Array.isArray(body.recurringDays)
      ? (body.recurringDays as unknown[]).map((n) => Number(n)).filter((n) => !Number.isNaN(n))
      : [];

    const block = await prisma.timeBlock.create({
      data: {
        userId: req.user!.userId,
        title: title.trim(),
        description: body.description != null && body.description !== '' ? String(body.description) : null,
        date,
        startTime: startNorm,
        endTime: endNorm,
        color: body.color != null ? String(body.color) : '#6366F1',
        category: body.category != null ? String(body.category) : 'work',
        taskId,
        habitId,
        isRecurring: Boolean(body.isRecurring),
        recurringDays,
      },
    });
    res.status(201).json({ block });
  } catch (e) {
    console.error('[time-blocks POST]', e);
    res.status(500).json({ error: e instanceof Error ? e.message : 'Failed' });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const block = await prisma.timeBlock.findFirst({
      where: { id: req.params.id, userId: req.user!.userId },
    });
    if (!block) return res.status(404).json({ error: 'Block not found' });

    const body = req.body as Record<string, unknown>;
    const startRaw = body.startTime != null ? String(body.startTime) : block.startTime;
    const endRaw = body.endTime != null ? String(body.endTime) : block.endTime;
    const date = body.date != null ? String(body.date) : block.date;

    if (timeToMinutes(startRaw) >= timeToMinutes(endRaw)) {
      return res.status(400).json({ error: 'endTime must be after startTime' });
    }

    const startNorm = toHmString(startRaw);
    const endNorm = toHmString(endRaw);
    if (timeToMinutes(startNorm) >= timeToMinutes(endNorm)) {
      return res.status(400).json({ error: 'endTime must be after startTime' });
    }

    const plan = req.user!.plan?.toUpperCase() ?? 'FREE';
    const todayStr = todayYmd();
    if (plan === 'FREE' && date !== todayStr) {
      return res.status(403).json({
        error: "Free plan can only edit today's blocks.",
        requiredPlan: 'PRO',
      });
    }

    const sameDay = await prisma.timeBlock.findMany({
      where: { userId: req.user!.userId, date },
    });
    const others = sameDay.filter((b) => b.id !== block.id);
    const conflict = findOverlap(startNorm, endNorm, others);
    if (conflict) {
      return res.status(409).json({
        error: `Time overlaps with "${conflict.title}" (${conflict.startTime}–${conflict.endTime}). Choose a different time or edit that block.`,
      });
    }

    const taskId =
      body.taskId === null || body.taskId === ''
        ? null
        : body.taskId !== undefined
          ? String(body.taskId)
          : block.taskId;
    const habitId =
      body.habitId === null || body.habitId === ''
        ? null
        : body.habitId !== undefined
          ? String(body.habitId)
          : block.habitId;

    if (taskId) {
      const t = await prisma.task.findFirst({ where: { id: taskId, creatorId: req.user!.userId } });
      if (!t) return res.status(400).json({ error: 'Invalid task' });
    }
    if (habitId) {
      const h = await prisma.habit.findFirst({ where: { id: habitId, userId: req.user!.userId } });
      if (!h) return res.status(400).json({ error: 'Invalid habit' });
    }

    const recurringDays =
      body.recurringDays !== undefined && Array.isArray(body.recurringDays)
        ? (body.recurringDays as unknown[]).map((n) => Number(n)).filter((n) => !Number.isNaN(n))
        : block.recurringDays;

    const updated = await prisma.timeBlock.update({
      where: { id: block.id },
      data: {
        title: body.title !== undefined ? String(body.title) : block.title,
        description:
          body.description === null
            ? null
            : body.description !== undefined
              ? String(body.description)
              : block.description,
        date,
        startTime: startNorm,
        endTime: endNorm,
        color: body.color !== undefined ? String(body.color) : block.color,
        category: body.category !== undefined ? String(body.category) : block.category,
        taskId,
        habitId,
        completed: body.completed !== undefined ? Boolean(body.completed) : block.completed,
        isRecurring: body.isRecurring !== undefined ? Boolean(body.isRecurring) : block.isRecurring,
        recurringDays,
      },
    });
    res.json({ block: updated });
  } catch (e) {
    console.error('[time-blocks PUT]', e);
    res.status(500).json({ error: e instanceof Error ? e.message : 'Failed' });
  }
});

router.patch('/:id/complete', async (req, res) => {
  try {
    const block = await prisma.timeBlock.findFirst({
      where: { id: req.params.id, userId: req.user!.userId },
    });
    if (!block) return res.status(404).json({ error: 'Block not found' });
    const updated = await prisma.timeBlock.update({
      where: { id: block.id },
      data: { completed: !block.completed },
    });
    res.json({ block: updated });
  } catch (e) {
    console.error('[time-blocks PATCH]', e);
    res.status(500).json({ error: e instanceof Error ? e.message : 'Failed' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const block = await prisma.timeBlock.findFirst({
      where: { id: req.params.id, userId: req.user!.userId },
    });
    if (!block) return res.status(404).json({ error: 'Block not found' });
    await prisma.timeBlock.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (e) {
    console.error('[time-blocks DELETE]', e);
    res.status(500).json({ error: e instanceof Error ? e.message : 'Failed' });
  }
});

export default router;
