import './loadEnv';

import path from 'path';
import cors from 'cors';
import express from 'express';
import 'express-async-errors';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';

import apiRouter from './api';
import { seedAdminIfNeeded } from './seed/seedOwner';

const host = process.env.HOST ?? 'localhost';
const port = process.env.PORT ? Number(process.env.PORT) : 4000;

async function bootstrap() {
  if (!process.env.DATABASE_URL?.trim()) {
    console.error(
      '[mindvault] DATABASE_URL is missing. Add it to `.env` at the project root (copy from `.env.example`), then run: npm run db:up && npx prisma db push'
    );
    process.exit(1);
  }

  await seedAdminIfNeeded();

  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '10mb' }));

  // Global limit (per IP). Dev + Vite proxy + many parallel /api calls can hit 200/15min quickly → 429.
  const windowMs = Number(process.env.RATE_LIMIT_WINDOW_MS ?? 15 * 60 * 1000);
  const defaultMax = process.env.NODE_ENV === 'production' ? 200 : 10_000;
  const max = Number(process.env.RATE_LIMIT_MAX ?? defaultMax);
  if (max > 0) {
    app.use(
      rateLimit({
        windowMs,
        max,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: { error: 'Too many requests, please try again later.' },
      })
    );
  }

  const webOrigins = (process.env.WEB_ORIGIN ?? process.env.CLIENT_URL ?? 'http://localhost:3001,http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin || webOrigins.includes(origin)) return cb(null, true);
        return cb(null, false);
      },
      credentials: true,
    })
  );

  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  const uploadsDir = path.join(process.cwd(), 'uploads');
  app.use(
    '/uploads',
    express.static(path.join(uploadsDir), {
      maxAge: process.env.NODE_ENV === 'production' ? '7d' : 0,
    })
  );

  app.use('/api', apiRouter);

  app.use(
    (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      console.error(err);
      const message =
        err instanceof Error ? err.message : typeof err === 'string' ? err : 'Internal server error';
      if (res.headersSent) return;
      res.status(500).json({ error: message });
    }
  );

  app.listen(port, host, () => {
    console.log(`✅ MindVault API → http://${host}:${port}`);
  });
}

void bootstrap();
