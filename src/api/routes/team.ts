import { Router } from 'express';
import bcrypt from 'bcrypt';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';
import { requirePlan } from '../middleware/requirePlan';
import { requireRole } from '../middleware/requireRole';
import { sendTeamInvitation } from '../services/emailService';

const router = Router();
router.use(requireAuth, requirePlan('ENTERPRISE'));

router.post('/enterprise', async (req, res) => {
  const u = await prisma.user.findUnique({ where: { id: req.user!.userId } });
  if (!u) return res.status(404).json({ error: 'User not found' });
  if (u.enterpriseId) return res.status(400).json({ error: 'Already part of an enterprise' });
  const { name } = req.body as { name: string };
  if (!name?.trim()) return res.status(400).json({ error: 'Enterprise name required' });
  const ent = await prisma.enterprise.create({
    data: { name: name.trim(), ownerId: u.id },
  });
  await prisma.user.update({
    where: { id: u.id },
    data: { enterpriseId: ent.id, role: 'ENTERPRISE_OWNER' },
  });
  res.status(201).json({ enterprise: ent });
});

router.get('/members', async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: {
      enterprise: {
        include: {
          members: {
            select: {
              id: true,
              name: true,
              email: true,
              role: true,
              plan: true,
              avatar: true,
              createdAt: true,
            },
          },
        },
      },
    },
  });
  const members = user?.enterprise?.members ?? [];
  res.json({ members });
});

router.post('/invite', requireRole('ENTERPRISE_OWNER'), async (req, res) => {
  const { email, name } = req.body as { email: string; name: string };
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return res.status(409).json({ error: 'User already registered' });
  const owner = await prisma.user.findUnique({ where: { id: req.user!.userId } });
  if (!owner?.enterpriseId) return res.status(400).json({ error: 'Enterprise not found' });
  const tempPassword = Math.random().toString(36).slice(-8);
  const hashed = await bcrypt.hash(tempPassword, 12);
  await prisma.user.create({
    data: {
      name,
      email,
      password: hashed,
      role: 'ENTERPRISE_MEMBER',
      plan: 'ENTERPRISE',
      enterpriseId: owner.enterpriseId,
    },
  });
  void sendTeamInvitation(email, name, owner.name, tempPassword);
  res.status(201).json({ success: true, message: `Invitation envoyée à ${email}` });
});

router.delete('/members/:id', requireRole('ENTERPRISE_OWNER'), async (req, res) => {
  const member = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!member || member.enterpriseId !== req.user!.enterpriseId) {
    return res.status(404).json({ error: 'Member not found in your enterprise' });
  }
  await prisma.user.update({
    where: { id: req.params.id },
    data: { enterpriseId: null, role: 'USER', plan: 'FREE' },
  });
  res.json({ success: true });
});

router.get('/notes', requireRole('ENTERPRISE_OWNER'), async (req, res) => {
  const enterprise = await prisma.enterprise.findUnique({
    where: { ownerId: req.user!.userId },
    include: { members: { select: { id: true } } },
  });
  const memberIds = enterprise?.members.map((m) => m.id) ?? [];
  const notes = await prisma.note.findMany({
    where: {
      OR: [{ userId: { in: [req.user!.userId, ...memberIds] } }, { isShared: true }],
    },
    include: { user: { select: { id: true, name: true, avatar: true } } },
    orderBy: { updatedAt: 'desc' },
  });
  res.json({ notes });
});

router.get('/activity', async (req, res) => {
  const me = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: { enterpriseId: true },
  });
  if (!me?.enterpriseId) return res.json({ activity: [] });
  const enterprise = await prisma.enterprise.findUnique({
    where: { id: me.enterpriseId },
    include: { members: { select: { id: true } } },
  });
  const memberIds = enterprise?.members.map((m) => m.id) ?? [];
  const allIds = [req.user!.userId, ...memberIds];
  const [recentTasks, recentNotes] = await Promise.all([
    prisma.task.findMany({
      where: { creatorId: { in: allIds }, completed: true },
      include: { creator: { select: { id: true, name: true, avatar: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 10,
    }),
    prisma.note.findMany({
      where: { userId: { in: allIds } },
      include: { user: { select: { id: true, name: true, avatar: true } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
  ]);
  const activity = [
    ...recentTasks.map((t) => ({
      type: 'task_complete' as const,
      user: t.creator,
      entity: t.title,
      createdAt: t.updatedAt,
    })),
    ...recentNotes.map((n) => ({
      type: 'note_created' as const,
      user: n.user,
      entity: n.title,
      createdAt: n.createdAt,
    })),
  ]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 20);
  res.json({ activity });
});

export default router;
