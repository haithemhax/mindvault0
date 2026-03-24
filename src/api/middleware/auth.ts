import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../../db/prisma';

export interface AuthPayload {
  userId: string;
  email: string;
  role: string;
  plan: string;
  enterpriseId?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

export const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    const secret = process.env.JWT_SECRET ?? 'mindvault-jwt-secret-key-minimum-32-characters-long';
    const payload = jwt.verify(token, secret) as AuthPayload;
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { plan: true, role: true, isActive: true, enterpriseId: true },
    });
    if (!user) return res.status(401).json({ error: 'User not found' });
    if (!user.isActive) return res.status(403).json({ error: 'Account suspended' });
    req.user = {
      userId: payload.userId,
      email: payload.email,
      plan: user.plan,
      role: user.role,
      enterpriseId: user.enterpriseId ?? undefined,
    };
    next();
  } catch (e) {
    if (e instanceof jwt.JsonWebTokenError) {
      return res.status(401).json({ error: 'Token invalid or expired' });
    }
    console.error('[requireAuth]', e);
    const msg = e instanceof Error ? e.message : String(e);
    const dbLike = /prisma|database|query engine|ECONNREFUSED|ETIMEDOUT|password authentication|does not exist|connection/i.test(
      msg
    );
    if (dbLike) {
      return res.status(503).json({
        error:
          'Database unavailable. Check DATABASE_URL, that Postgres is running (e.g. npm run db:up), and run: npx prisma db push',
      });
    }
    return res.status(500).json({ error: 'Authentication failed' });
  }
};
