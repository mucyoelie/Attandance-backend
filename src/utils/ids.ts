import { prisma } from '../lib/prisma';

export async function nextStudentNumber(): Promise<string> {
  return nextSequentialNumber('STU', async (candidate) =>
    Boolean(await prisma.student.findUnique({ where: { studentNumber: candidate } })),
  );
}

export async function nextStaffNumber(): Promise<string> {
  return nextSequentialNumber('TCH', async (candidate) =>
    Boolean(await prisma.teacher.findUnique({ where: { staffNumber: candidate } })),
  );
}

async function nextSequentialNumber(
  prefix: string,
  taken: (candidate: string) => Promise<boolean>,
): Promise<string> {
  let counter = 1;
  // Find a free identifier without relying on provider-specific SQL.
  for (;;) {
    const candidate = `${prefix}-${String(counter).padStart(3, '0')}`;
    if (!(await taken(candidate))) return candidate;
    counter += 1;
  }
}
