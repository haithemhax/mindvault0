import type { NextFunction, Request, Response } from 'express';

const PLAN_RANK: Record<string, number> = { FREE: 0, PRO: 1, ENTERPRISE: 2 };

export const requirePlan =
  (minPlan: 'PRO' | 'ENTERPRISE') => (req: Request, res: Response, next: NextFunction) => {
    const rank = PLAN_RANK[req.user?.plan?.toUpperCase() || 'FREE'] ?? 0;
    if (rank < PLAN_RANK[minPlan]) {
      return res.status(403).json({
        error: `This feature requires ${minPlan} plan`,
        requiredPlan: minPlan,
        currentPlan: req.user?.plan,
      });
    }
    next();
  };
