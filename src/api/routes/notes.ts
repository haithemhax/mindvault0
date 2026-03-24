import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';
import { requirePlan } from '../middleware/requirePlan';
import { summarizeNote } from '../../services/noteSummarize';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  const { search, tag, favorite, page = '1', limit = '20' } = req.query;
  const skip = (Number(page) - 1) * Number(limit);

  const where: Record<string, unknown> = {
    OR: [
      { userId: req.user!.userId },
      { isShared: true, sharedWith: { has: req.user!.userId } },
    ],
  };
  if (search) {
    where.AND = [
      {
        OR: [
          { title: { contains: String(search), mode: 'insensitive' } },
          { body: { contains: String(search), mode: 'insensitive' } },
        ],
      },
    ];
  }
  if (tag) Object.assign(where, { tags: { has: String(tag) } });
  if (favorite === 'true') {
    Object.assign(where, { userId: req.user!.userId, favorite: true });
  }

  const [notes, total] = await Promise.all([
    prisma.note.findMany({
      where,
      skip,
      take: Number(limit),
      orderBy: { updatedAt: 'desc' },
    }),
    prisma.note.count({ where }),
  ]);
  res.json({ notes, total, page: Number(page), pages: Math.ceil(total / Number(limit)) });
});

router.post('/', async (req, res) => {
  const count = await prisma.note.count({ where: { userId: req.user!.userId } });
  const plan = req.user!.plan?.toUpperCase();
  if (plan === 'FREE' && count >= 10) {
    return res.status(403).json({
      error: 'Note limit reached. Upgrade to Pro for unlimited notes.',
      requiredPlan: 'PRO',
    });
  }
  const { title, body, tags = [], favorite = false } = req.body;
  const note = await prisma.note.create({
    data: { userId: req.user!.userId, title, body, tags, favorite },
  });
  res.status(201).json({ note });
});

router.put('/:id', async (req, res) => {
  const note = await prisma.note.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!note) return res.status(404).json({ error: 'Note not found' });
  const { title, body, tags, favorite, isShared, sharedWith } = req.body;
  const updated = await prisma.note.update({
    where: { id: req.params.id },
    data: { title, body, tags, favorite, isShared, sharedWith },
  });
  res.json({ note: updated });
});

router.delete('/:id', async (req, res) => {
  const note = await prisma.note.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!note) return res.status(404).json({ error: 'Note not found' });
  await prisma.note.delete({ where: { id: req.params.id } });
  res.json({ success: true });
});

router.post('/:id/summarize', requirePlan('PRO'), async (req, res) => {
  const note = await prisma.note.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!note) return res.status(404).json({ error: 'Note not found' });
  try {
    const { summary, bullets, mode } = await summarizeNote(note.title, note.body);
    res.json({ summary, bullets, mode });
  } catch (e) {
    console.error('[notes summarize]', e);
    const message = e instanceof Error ? e.message : 'Summarization failed';
    return res.status(500).json({ error: message });
  }
});

router.post('/:id/share', requirePlan('ENTERPRISE'), async (req, res) => {
  const { memberIds } = req.body as { memberIds: string[] };
  const note = await prisma.note.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!note) return res.status(404).json({ error: 'Note not found' });
  const updated = await prisma.note.update({
    where: { id: req.params.id },
    data: { isShared: true, sharedWith: memberIds ?? [] },
  });
  res.json({ note: updated });
});

export default router;
