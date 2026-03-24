import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';

const router = Router();
router.use(requireAuth, requireRole('ADMIN'));

router.get('/stats', async (_req, res) => {
  const [totalUsers, pendingPayments, revenueAgg] = await Promise.all([
    prisma.user.count(),
    prisma.payment.count({ where: { status: 'PENDING' } }),
    prisma.payment.aggregate({
      where: { status: 'CONFIRMED' },
      _sum: { amount: true },
    }),
  ]);
  res.json({
    totalUsers,
    pendingPayments,
    revenueUsd: revenueAgg._sum.amount ?? 0,
  });
});

router.get('/users', async (req, res) => {
  const { search = '', page = '1', limit = '10' } = req.query;
  const skip = (Number(page) - 1) * Number(limit);
  const where =
    search && String(search).trim()
      ? {
          OR: [
            { email: { contains: String(search), mode: 'insensitive' as const } },
            { name: { contains: String(search), mode: 'insensitive' as const } },
          ],
        }
      : {};
  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take: Number(limit),
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        email: true,
        plan: true,
        role: true,
        isActive: true,
        createdAt: true,
        avatar: true,
      },
    }),
    prisma.user.count({ where }),
  ]);
  res.json({ users, total, page: Number(page), pages: Math.ceil(total / Number(limit)) });
});

router.patch('/users/:id', async (req, res) => {
  const { plan, isActive, role } = req.body as {
    plan?: 'FREE' | 'PRO' | 'ENTERPRISE';
    isActive?: boolean;
    role?: 'USER' | 'ADMIN' | 'ENTERPRISE_OWNER' | 'ENTERPRISE_MEMBER';
  };
  const user = await prisma.user.update({
    where: { id: req.params.id },
    data: { plan, isActive, role },
    select: { id: true, email: true, name: true, plan: true, role: true, isActive: true },
  });
  res.json({ user });
});

router.delete('/users/:id', async (req, res) => {
  await prisma.user.delete({ where: { id: req.params.id } });
  res.json({ success: true });
});

export default router;
