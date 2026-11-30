import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { recordAudit } from '../services/audit';
import { nextStaffNumber } from '../utils/ids';
import { paged, pagination } from '../utils/pagination';
import {
  createTeacherSchema,
  listQuerySchema,
  updateTeacherSchema,
} from '../validators/schemas';

const router = Router();
router.use(authenticate);

router.post(
  '/',
  requireRole('ADMIN'),
  validate(createTeacherSchema),
  asyncHandler(async (req, res) => {
    const { fullName, email, phone, staffNumber, password } = req.body;

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) throw new AppError(409, 'A user with that email already exists.', 'DUPLICATE');

    const number = staffNumber ?? (await nextStaffNumber());
    const tempPassword = password ?? crypto.randomUUID().slice(0, 12);
    const passwordHash = await bcrypt.hash(tempPassword, 10);

    const teacher = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email, fullName, role: 'TEACHER', passwordHash },
      });
      return tx.teacher.create({
        data: { userId: user.id, staffNumber: number, fullName, email, phone: phone ?? null },
      });
    });

    await recordAudit({
      actorUserId: req.user!.id,
      action: 'TEACHER_CREATED',
      entityType: 'Teacher',
      entityId: teacher.id,
      metadata: { email },
    });

    res.status(201).json({
      teacher,
      temporaryPassword: password ? undefined : tempPassword,
    });
  }),
);

router.get(
  '/',
  requireRole('ADMIN'),
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as { search?: string; status?: string; page?: number; limit?: number };
    const { page, limit, skip } = pagination(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.search) {
      where.OR = [
        { fullName: { contains: query.search } },
        { staffNumber: { contains: query.search } },
        { email: { contains: query.search } },
      ];
    }

    const [teachers, total] = await Promise.all([
      prisma.teacher.findMany({
        where,
        include: {
          assignments: {
            include: {
              class: { select: { id: true, name: true } },
              subject: { select: { id: true, code: true, name: true } },
            },
          },
        },
        orderBy: { fullName: 'asc' },
        skip,
        take: limit,
      }),
      prisma.teacher.count({ where }),
    ]);

    res.json(
      paged(
        teachers.map((teacher) => ({
          ...teacher,
          assignments: teacher.assignments.map((assignment) => ({
            id: assignment.id,
            class: assignment.class,
            subject: assignment.subject,
          })),
        })),
        total,
        page,
        limit,
      ),
    );
  }),
);

router.patch(
  '/:id',
  requireRole('ADMIN'),
  validate(updateTeacherSchema),
  asyncHandler(async (req, res) => {
    const { fullName, email, phone, status } = req.body;
    const existing = await prisma.teacher.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new AppError(404, 'Teacher not found.', 'NOT_FOUND');

    if (email && email !== existing.email) {
      const clash = await prisma.user.findUnique({ where: { email } });
      if (clash) throw new AppError(409, 'A user with that email already exists.', 'DUPLICATE');
    }

    const teacher = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: existing.userId },
        data: {
          ...(email ? { email } : {}),
          ...(fullName ? { fullName } : {}),
          ...(status ? { status } : {}),
        },
      });
      return tx.teacher.update({
        where: { id: existing.id },
        data: {
          ...(fullName ? { fullName } : {}),
          ...(email ? { email } : {}),
          ...(phone !== undefined ? { phone } : {}),
          ...(status ? { status } : {}),
        },
      });
    });

    await recordAudit({
      actorUserId: req.user!.id,
      action: 'TEACHER_UPDATED',
      entityType: 'Teacher',
      entityId: teacher.id,
      metadata: { fields: Object.keys(req.body) },
    });

    res.json({ teacher });
  }),
);

export default router;
