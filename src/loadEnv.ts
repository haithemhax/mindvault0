import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

/**
 * Load `.env` from the repo root even when the API is started with cwd set to
 * `apps/backend`, `dist/...`, or another nested folder (Nx, IDEs, etc.).
 * Must be imported before any module that reads `process.env` (e.g. Prisma).
 */
function loadEnvFromAncestors(): void {
  let dir = process.cwd();
  for (let i = 0; i < 12; i++) {
    const envPath = path.join(dir, '.env');
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
      return;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  dotenv.config();
}

loadEnvFromAncestors();
