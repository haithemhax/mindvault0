import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { Router } from 'express';
import multer from 'multer';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';

const router = Router();
router.use(requireAuth);

const habitsUploadDir = path.join(process.cwd(), 'uploads', 'habits');
fs.mkdirSync(habitsUploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, habitsUploadDir),
  filename: (req, file, cb) => {
    const userId = req.user!.userId;
    const ext = path.extname(file.originalname).toLowerCase();
    const safe = ['.jpg', '.jpeg', '.png', '.gif', '.webp'].includes(ext) ? ext : '.png';
    cb(null, `${userId}-${randomUUID()}${safe}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /^image\/(jpeg|png|gif|webp)$/.test(file.mimetype);
    cb(null, ok);
  },
});

/** POST /api/habits/upload-icon — multipart field name: `file` */
router.post('/upload-icon', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Image required (JPEG, PNG, GIF, or WebP, max 2MB)' });
  }
  const publicPath = `/uploads/habits/${req.file.filename}`;
  res.status(201).json({ url: publicPath, filename: req.file.filename });
});

router.get('/', async (req, res) => {
  const habits = await prisma.habit.findMany({
    where: { userId: req.user!.userId },
    include: { checks: true },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ habits });
});

router.post('/', async (req, res) => {
  const count = await prisma.habit.count({ where: { userId: req.user!.userId } });
  if (req.user!.plan?.toUpperCase() === 'FREE' && count >= 3) {
    return res.status(403).json({ error: 'Habit limit reached (3). Upgrade to Pro.', requiredPlan: 'PRO' });
  }
  const { name, icon, color, iconUrl } = req.body as Record<string, unknown>;
  const habit = await prisma.habit.create({
    data: {
      userId: req.user!.userId,
      name: String(name ?? 'Habit'),
      icon: typeof icon === 'string' ? icon : '⭐',
      color: typeof color === 'string' ? color : '#6366F1',
      iconUrl:
        typeof iconUrl === 'string' && iconUrl.trim()
          ? iconUrl.trim()
          : iconUrl === null || iconUrl === ''
            ? null
            : undefined,
    },
    include: { checks: true },
  });
  res.status(201).json({ habit });
});

router.put('/:id', async (req, res) => {
  const habit = await prisma.habit.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!habit) return res.status(404).json({ error: 'Habit not found' });
  const { name, icon, color, iconUrl } = req.body as Record<string, unknown>;
  const data: { name?: string; icon?: string; color?: string; iconUrl?: string | null } = {};
  if (name !== undefined) data.name = String(name);
  if (icon !== undefined) data.icon = String(icon);
  if (color !== undefined) data.color = String(color);
  if (iconUrl !== undefined) {
    data.iconUrl =
      iconUrl === null || iconUrl === '' ? null : String(iconUrl).trim() || null;
  }
  if (Object.keys(data).length === 0) {
    return res.status(400).json({ error: 'Provide at least one of name, icon, color, iconUrl' });
  }
  const updated = await prisma.habit.update({
    where: { id: habit.id },
    data,
    include: { checks: true },
  });
  res.json({ habit: updated });
});

router.post('/:id/check', async (req, res) => {
  const { date } = req.body as { date: string };
  const habit = await prisma.habit.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!habit) return res.status(404).json({ error: 'Habit not found' });
  const check = await prisma.habitCheck.upsert({
    where: { habitId_date: { habitId: habit.id, date } },
    create: { habitId: habit.id, date, checked: true },
    update: { checked: true },
  });
  res.json({ check });
});

router.delete('/:id/check/:date', async (req, res) => {
  const habit = await prisma.habit.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!habit) return res.status(404).json({ error: 'Habit not found' });
  await prisma.habitCheck.deleteMany({
    where: { habitId: habit.id, date: req.params.date },
  });
  res.json({ success: true });
});

router.delete('/:id', async (req, res) => {
  const habit = await prisma.habit.findFirst({
    where: { id: req.params.id, userId: req.user!.userId },
  });
  if (!habit) return res.status(404).json({ error: 'Habit not found' });
  await prisma.habit.delete({ where: { id: habit.id } });
  res.json({ success: true });
});

export default router;
