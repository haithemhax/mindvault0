import bcrypt from 'bcrypt';
import { prisma } from '../db/prisma';

const ownerEmail = process.env.OWNER_EMAIL ?? 'admin@mindvault.com';
const ownerPassword = process.env.OWNER_PASSWORD ?? 'admin123';

export async function seedAdminIfNeeded() {
  const existing = await prisma.user.findUnique({ where: { email: ownerEmail } });
  if (existing) return;
  const hashed = await bcrypt.hash(ownerPassword, 12);
  await prisma.user.create({
    data: {
      email: ownerEmail,
      name: 'Admin',
      password: hashed,
      role: 'ADMIN',
      plan: 'ENTERPRISE',
    },
  });
  console.log(`[seed] Created admin user ${ownerEmail}`);
}
