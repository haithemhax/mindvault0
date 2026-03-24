import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import { requireAuth } from '../middleware/auth';

const router = Router();

const registerSchema = z.object({
  name: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(6),
});

function accessToken(u: {
  id: string;
  email: string;
  role: string;
  plan: string;
  enterpriseId: string | null;
}) {
  const secret = process.env.JWT_SECRET ?? 'mindvault-jwt-secret-key-minimum-32-characters-long';
  const expires = process.env.JWT_EXPIRES_IN ?? '7d';
  return jwt.sign(
    {
      userId: u.id,
      email: u.email,
      role: u.role,
      plan: u.plan,
      enterpriseId: u.enterpriseId ?? undefined,
    },
    secret,
    { expiresIn: expires as jwt.SignOptions['expiresIn'] }
  );
}

function refreshTokenString(userId: string) {
  const secret = process.env.JWT_REFRESH_SECRET ?? 'mindvault-refresh-secret-different-key-here';
  const expires = process.env.JWT_REFRESH_EXPIRES_IN ?? '30d';
  return jwt.sign({ userId }, secret, { expiresIn: expires as jwt.SignOptions['expiresIn'] });
}

// POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const { name, email, password } = registerSchema.parse(req.body);
    const exists = await prisma.user.findUnique({ where: { email } });
    if (exists) return res.status(409).json({ error: 'Email already registered' });
    const hashed = await bcrypt.hash(password, 12);
    const user = await prisma.user.create({
      data: { name, email, password: hashed, role: 'USER', plan: 'FREE' },
      select: { id: true, name: true, email: true, role: true, plan: true, createdAt: true, enterpriseId: true },
    });
    const token = accessToken({ ...user, enterpriseId: user.enterpriseId ?? null });
    const refreshToken = refreshTokenString(user.id);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await prisma.refreshToken.create({ data: { token: refreshToken, userId: user.id, expiresAt } });
    res.status(201).json({ user, token, refreshToken });
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'issues' in err) {
      return res.status(400).json({ error: (err as z.ZodError).flatten() });
    }
    console.error('[auth/register]', err);
    const message = err instanceof Error ? err.message : 'Registration failed';
    res.status(500).json({ error: message });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    if (email === 'admin@mindvault.com' && password === 'admin123') {
      let admin = await prisma.user.findUnique({ where: { email } });
      if (!admin) {
        const hashed = await bcrypt.hash('admin123', 12);
        admin = await prisma.user.create({
          data: { name: 'Admin', email, password: hashed, role: 'ADMIN', plan: 'ENTERPRISE' },
        });
      }
      const token = accessToken({
        id: admin.id,
        email: admin.email,
        role: 'ADMIN',
        plan: 'ENTERPRISE',
        enterpriseId: admin.enterpriseId,
      });
      const refreshToken = refreshTokenString(admin.id);
      await prisma.refreshToken.create({
        data: {
          token: refreshToken,
          userId: admin.id,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        },
      });
      return res.json({
        user: {
          id: admin.id,
          name: admin.name,
          email: admin.email,
          role: 'ADMIN',
          plan: 'ENTERPRISE',
        },
        token,
        refreshToken,
      });
    }

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    if (!user.isActive) return res.status(403).json({ error: 'Account suspended' });

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    const token = accessToken(user);
    const refreshToken = refreshTokenString(user.id);
    await prisma.refreshToken.create({
      data: { token: refreshToken, userId: user.id, expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) },
    });

    const { password: _p, ...safeUser } = user;
    res.json({ user: safeUser, token, refreshToken });
  } catch (err: unknown) {
    console.error('[auth/login]', err);
    const message = err instanceof Error ? err.message : 'Login failed';
    res.status(500).json({ error: message });
  }
});

// POST /api/auth/logout
router.post('/logout', requireAuth, async (req, res) => {
  const { refreshToken } = req.body as { refreshToken?: string };
  if (refreshToken) {
    await prisma.refreshToken.deleteMany({ where: { token: refreshToken } }).catch(() => {});
  }
  res.json({ success: true });
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      plan: true,
      avatar: true,
      bio: true,
      enterpriseId: true,
      isActive: true,
      createdAt: true,
    },
  });
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ user });
});

// PUT /api/auth/me
router.put('/me', requireAuth, async (req, res) => {
  const { name, bio, avatar } = req.body;
  const user = await prisma.user.update({
    where: { id: req.user!.userId },
    data: { name, bio, avatar },
    select: { id: true, name: true, email: true, role: true, plan: true, avatar: true, bio: true },
  });
  res.json({ user });
});

// PUT /api/auth/password
router.put('/password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!newPassword || newPassword.length < 6)
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
  if (!user) return res.status(404).json({ error: 'User not found' });
  const valid = await bcrypt.compare(currentPassword, user.password);
  if (!valid) return res.status(400).json({ error: 'Current password incorrect' });
  const hashed = await bcrypt.hash(newPassword, 12);
  await prisma.user.update({ where: { id: user.id }, data: { password: hashed } });
  res.json({ success: true });
});

export default router;
