/**
 * Create or update a platform administrator.
 *
 *   node dist/src/scripts/admin-create.js <email> <password> [displayName]
 *
 * Compiled into dist/ so it runs on VMs that only have production dependencies
 * (ts-node is a devDependency). Locally: `pnpm admin:create <email> <password>`.
 * DATABASE_URL must be in the environment (on a VM, source the service env file).
 */
import pg from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { hashPassword } from '../common/crypto/password';

async function main() {
  const [rawEmail, password, displayName] = process.argv.slice(2);
  if (!rawEmail || !password) {
    console.error('Usage: admin-create <email> <password> [displayName]');
    process.exit(1);
  }
  if (!rawEmail.includes('@')) {
    console.error('The first argument must be an email address.');
    process.exit(1);
  }
  if (password.length < 12) {
    console.error('Password must be at least 12 characters.');
    process.exit(1);
  }
  const email = rawEmail.trim().toLowerCase();
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set.');
    process.exit(1);
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg(new pg.Pool({ connectionString: url })) });
  try {
    const passwordHash = hashPassword(password);
    await prisma.adminUser.upsert({
      where: { email },
      create: { email, passwordHash, displayName: displayName ?? null },
      update: { passwordHash, isActive: true, ...(displayName ? { displayName } : {}) },
    });
    console.log(`Administrator ready: ${email}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  // Message only: never print argv, which carries the password.
  console.error(`admin-create failed: ${err instanceof Error ? err.message : 'unknown error'}`);
  process.exit(1);
});
