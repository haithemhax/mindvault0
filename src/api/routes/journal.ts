import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';

const router = Router();
router.use(requireAuth);

function parseJournalBody(body: unknown): {
  date: string;
  mood: number;
  gratitude: string[];
  reflection: string;
  blocks: Prisma.InputJsonValue | undefined;
} | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'Invalid JSON body' };
  const b = body as Record<string, unknown>;

  const date = typeof b.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : null;
  if (!date) return { error: 'Invalid or missing date (use YYYY-MM-DD)' };

  const moodRaw = b.mood;
  const moodNum =
    typeof moodRaw === 'number' ? moodRaw : typeof moodRaw === 'string' ? parseInt(moodRaw, 10) : NaN;
  if (!Number.isFinite(moodNum) || moodNum < 1 || moodNum > 5 || !Number.isInteger(moodNum)) {
    return { error: 'Mood must be an integer from 1 to 5' };
  }

  let gratitude: string[] = [];
  if (Array.isArray(b.gratitude)) {
    gratitude = b.gratitude.map((g) => (g == null ? '' : String(g)));
  }

  const reflection = typeof b.reflection === 'string' ? b.reflection : '';

  let blocks: Prisma.InputJsonValue | undefined;
  if ('blocks' in b && b.blocks !== undefined) {
    try {
      blocks = JSON.parse(JSON.stringify(b.blocks)) as Prisma.InputJsonValue;
    } catch {
      return { error: 'Invalid blocks payload' };
    }
  }

  return { date, mood: moodNum, gratitude, reflection, blocks };
}

function prismaJournalErrorMessage(e: unknown): string | null {
  if (e && typeof e === 'object' && 'code' in e) {
    const code = (e as { code?: string }).code;
    if (code === 'P2022') {
      return 'Database is out of sync. From the project root run: npx prisma db push';
    }
  }
  return null;
}

router.get('/', async (req, res) => {
  try {
    const entries = await prisma.journalEntry.findMany({
      where: { userId: req.user!.userId },
      orderBy: { date: 'desc' },
    });
    res.json({ entries });
  } catch (e) {
    const hint = prismaJournalErrorMessage(e);
    console.error('[journal GET]', e);
    if (hint) return res.status(500).json({ error: hint });
    const message = e instanceof Error ? e.message : 'Could not load journal';
    return res.status(500).json({ error: message });
  }
});

router.post('/', async (req, res) => {
  const parsed = parseJournalBody(req.body);
  if ('error' in parsed) {
    return res.status(400).json({ error: parsed.error });
  }
  const { date, mood, gratitude, reflection, blocks: blocksPayload } = parsed;

  try {
    const entry = await prisma.journalEntry.upsert({
      where: { userId_date: { userId: req.user!.userId, date } },
      create: {
        userId: req.user!.userId,
        date,
        mood,
        gratitude,
        reflection,
        blocks: blocksPayload !== undefined ? blocksPayload : null,
      },
      update: {
        mood,
        gratitude,
        reflection,
        ...(blocksPayload !== undefined ? { blocks: blocksPayload } : {}),
      },
    });
    res.json({ entry });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientValidationError) {
      console.error('[journal POST] validation', e.message);
      return res.status(400).json({ error: e.message });
    }
    const hint = prismaJournalErrorMessage(e);
    console.error('[journal POST]', e);
    if (hint) return res.status(500).json({ error: hint });
    const message = e instanceof Error ? e.message : 'Could not save journal entry';
    return res.status(500).json({ error: message });
  }
});

router.get('/:date', async (req, res) => {
  const entry = await prisma.journalEntry.findUnique({
    where: { userId_date: { userId: req.user!.userId, date: req.params.date } },
  });
  res.json({ entry });
});

export default router;
