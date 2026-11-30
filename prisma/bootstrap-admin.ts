import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../src/lib/prisma';

const initialAdminSchema = z.object({
  email: z.string().trim().email().transform((email) => email.toLowerCase()),
  fullName: z.string().trim().min(2),
  password: z.string().min(12),
});

async function main() {
  const existingAdmin = await prisma.user.findFirst({
    where: { role: 'ADMIN' },
    select: { id: true },
  });
  if (existingAdmin) {
    console.log('Initial administrator already exists; skipping bootstrap.');
    return;
  }

  const admin = initialAdminSchema.parse({
    email: process.env.INITIAL_ADMIN_EMAIL,
    fullName: process.env.INITIAL_ADMIN_NAME,
    password: process.env.INITIAL_ADMIN_PASSWORD,
  });

  const existingUser = await prisma.user.findUnique({
    where: { email: admin.email },
    select: { id: true },
  });
  if (existingUser) {
    throw new Error(`Cannot bootstrap administrator: ${admin.email} is already registered.`);
  }

  const passwordHash = await bcrypt.hash(admin.password, 12);
  await prisma.$transaction(async (tx) => {
    await tx.user.create({
      data: {
        email: admin.email,
        fullName: admin.fullName,
        role: 'ADMIN',
        passwordHash,
      },
    });
    await tx.settings.upsert({
      where: { id: 'institution' },
      update: {},
      create: { id: 'institution' },
    });
  });

  console.log(`Created initial administrator ${admin.email}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
