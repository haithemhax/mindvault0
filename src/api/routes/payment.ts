import type { Plan } from '@prisma/client';
import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { generatePaymentRef, PLAN_PRICES, validateCard } from '../services/paymentService';
import { sendPaymentConfirmation } from '../services/emailService';

const router = Router();
router.use(requireAuth);

const PLAN_RANK: Record<Plan, number> = {
  FREE: 0,
  PRO: 1,
  ENTERPRISE: 2,
};

// POST /api/payment/process — simulated card charge, instant confirmation
router.post('/process', async (req, res) => {
  const { plan, cardNumber, expiry, cvv, cardholderName } = req.body as {
    plan?: string;
    cardNumber?: string;
    expiry?: string;
    cvv?: string;
    cardholderName?: string;
  };

  const planUpper = plan?.toUpperCase();
  if (planUpper !== 'PRO' && planUpper !== 'ENTERPRISE') {
    return res.status(400).json({ error: 'Invalid plan selected' });
  }

  const validation = validateCard(
    String(cardNumber ?? ''),
    String(expiry ?? ''),
    String(cvv ?? ''),
    String(cardholderName ?? '')
  );
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }

  const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
  if (!user) return res.status(404).json({ error: 'User not found' });

  if (PLAN_RANK[user.plan] >= PLAN_RANK[planUpper as Plan]) {
    return res.status(400).json({ error: 'You already have this plan or higher' });
  }

  const amount = PLAN_PRICES[planUpper as keyof typeof PLAN_PRICES];
  const reference = generatePaymentRef(req.user!.userId);

  await prisma.payment.create({
    data: {
      userId: req.user!.userId,
      plan: planUpper as Plan,
      amount,
      currency: 'USD',
      method: 'CARD',
      status: 'CONFIRMED',
      reference,
      transactionId: `TXN-${Date.now()}`,
      confirmedAt: new Date(),
    },
  });

  const updatedUser = await prisma.user.update({
    where: { id: req.user!.userId },
    data: { plan: planUpper as Plan },
    select: { id: true, name: true, email: true, role: true, plan: true },
  });

  void sendPaymentConfirmation(updatedUser, String(updatedUser.plan), amount, reference).catch(console.error);

  res.json({
    success: true,
    user: updatedUser,
    payment: { reference, amount, plan: planUpper, status: 'CONFIRMED' },
  });
});

// POST /api/payment/downgrade
router.post('/downgrade', async (req, res) => {
  const { plan } = req.body as { plan?: string };
  const p = plan?.toUpperCase();
  if (p !== 'FREE' && p !== 'PRO') {
    return res.status(400).json({ error: 'Invalid plan' });
  }
  const updatedUser = await prisma.user.update({
    where: { id: req.user!.userId },
    data: { plan: p as Plan },
    select: { id: true, name: true, email: true, role: true, plan: true },
  });
  res.json({ success: true, user: updatedUser });
});

// GET /api/payment/history — current user
router.get('/history', async (req, res) => {
  const payments = await prisma.payment.findMany({
    where: { userId: req.user!.userId },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ payments });
});

// GET /api/payment/pending — admin (empty with card-only flow; kept for compatibility)
router.get('/pending', requireRole('ADMIN'), async (_req, res) => {
  res.json({ payments: [] });
});

// GET /api/payment/admin/all — admin history
router.get('/admin/all', requireRole('ADMIN'), async (_req, res) => {
  const payments = await prisma.payment.findMany({
    orderBy: { createdAt: 'desc' },
    take: 500,
    include: { user: { select: { id: true, name: true, email: true } } },
  });
  res.json({ payments });
});

export default router;
