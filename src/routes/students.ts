import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { assertStudentAccess, teacherClassIds, teacherStudentIds } from '../services/access';
import { recordAudit } from '../services/audit';
import { nextStudentNumber } from '../utils/ids';
import { paged, pagination } from '../utils/pagination';
import {
  createStudentSchema,
  listQuerySchema,
  updateStudentSchema,
} from '../validators/schemas';

const router = Router();
router.use(authenticate);

router.post(
  '/',
  requireRole('ADMIN'),
  validate(createStudentSchema),
  asyncHandler(async (req, res) => {
    const { fullName, email, phone, studentNumber, enrollmentDate, classId, password } = req.body;

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) throw new AppError(409, 'A user with that email already exists.', 'DUPLICATE');

    let classRecord = null;
    if (classId) {
      classRecord = await prisma.class.findUnique({ where: { id: classId } });
      if (!classRecord) throw new AppError(404, 'Class not found.', 'NOT_FOUND');
    }

    const number = studentNumber ?? (await nextStudentNumber());
    const tempPassword = password ?? crypto.randomUUID().slice(0, 12);
    const passwordHash = await bcrypt.hash(tempPassword, 10);

    const student = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email, fullName, role: 'STUDENT', passwordHash },
      });
      const created = await tx.student.create({
        data: {
          userId: user.id,
          studentNumber: number,
          fullName,
          email,
          phone: phone ?? null,
          enrollmentDate: enrollmentDate ? new Date(enrollmentDate) : new Date(),
        },
      });
      if (classId) {
        await tx.classEnrollment.create({
          data: {
            studentId: created.id,
            classId,
            startDate: enrollmentDate ? new Date(enrollmentDate) : new Date(),
          },
        });
      }
      return created;
    });

    await recordAudit({
      actorUserId: req.user!.id,
      action: 'STUDENT_CREATED',
      entityType: 'Student',
      entityId: student.id,
      metadata: { email, classId: classId ?? null },
    });

    res.status(201).json({
      student: {
        ...student,
        enrollments: classRecord ? [{ class: classRecord }] : [],
      },
      // Only exposed on first creation so the admin can share initial credentials.
      temporaryPassword: password ? undefined : tempPassword,
    });
  }),
);

router.get(
  '/',
  requireRole('ADMIN', 'TEACHER'),
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as {
      search?: string;
      classId?: string;
      status?: string;
      page?: number;
      limit?: number;
    };
    const { page, limit, skip } = pagination(query);

    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.search) {
      where.OR = [
        { fullName: { contains: query.search } },
        { studentNumber: { contains: query.search } },
        { email: { contains: query.search } },
      ];
    }
    if (query.classId) {
      if (req.user!.role === 'TEACHER') {
        const allowed = await teacherClassIds(req.user!.teacherId!);
        if (!allowed.includes(query.classId)) {
          throw new AppError(403, 'You are not assigned to this class.', 'FORBIDDEN');
        }
      }
      where.enrollments = { some: { classId: query.classId, status: 'ACTIVE' } };
    } else if (req.user!.role === 'TEACHER') {
      const studentIds = await teacherStudentIds(req.user!.teacherId!);
      where.id = { in: studentIds };
    }

    const [students, total] = await Promise.all([
      prisma.student.findMany({
        where,
        include: {
          enrollments: {
            where: { status: 'ACTIVE' },
            include: { class: { select: { id: true, name: true } } },
          },
          attendance: { select: { status: true } },
        },
        orderBy: { fullName: 'asc' },
        skip,
        take: limit,
      }),
      prisma.student.count({ where }),
    ]);

    res.json(
      paged(
        students.map((student) => ({
          id: student.id,
          studentNumber: student.studentNumber,
          fullName: student.fullName,
          email: student.email,
          phone: student.phone,
          status: student.status,
          enrollmentDate: student.enrollmentDate,
          classes: student.enrollments.map((enrollment) => enrollment.class),
          totalRecords: student.attendance.length,
        })),
        total,
        page,
        limit,
      ),
    );
  }),
);

router.get(
  '/:id',
  requireRole('ADMIN', 'TEACHER', 'STUDENT'),
  asyncHandler(async (req, res) => {
    await assertStudentAccess(req.user!, req.params.id);

    const student = await prisma.student.findUnique({
      where: { id: req.params.id },
      include: {
        user: { select: { id: true, email: true, status: true, lastLoginAt: true } },
        enrollments: {
          include: { class: { include: { academicYear: true } } },
          orderBy: { startDate: 'desc' },
        },
      },
    });
    if (!student) throw new AppError(404, 'Student not found.', 'NOT_FOUND');

    res.json({
      student: {
        ...student,
        user: undefined,
        accountStatus: student.user.status,
        lastLoginAt: student.user.lastLoginAt,
      },
    });
  }),
);

router.patch(
  '/:id',
  requireRole('ADMIN'),
  validate(updateStudentSchema),
  asyncHandler(async (req, res) => {
    const { fullName, email, phone, status, enrollmentDate } = req.body;
    const existing = await prisma.student.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new AppError(404, 'Student not found.', 'NOT_FOUND');

    if (email && email !== existing.email) {
      const clash = await prisma.user.findUnique({ where: { email } });
      if (clash) throw new AppError(409, 'A user with that email already exists.', 'DUPLICATE');
    }

    const student = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: existing.userId },
        data: {
          ...(email ? { email } : {}),
          ...(fullName ? { fullName } : {}),
          ...(status ? { status } : {}),
        },
      });
      return tx.student.update({
        where: { id: existing.id },
        data: {
          ...(fullName ? { fullName } : {}),
          ...(email ? { email } : {}),
          ...(phone !== undefined ? { phone } : {}),
          ...(status ? { status } : {}),
          ...(enrollmentDate ? { enrollmentDate: new Date(enrollmentDate) } : {}),
        },
      });
    });

    await recordAudit({
      actorUserId: req.user!.id,
      action: 'STUDENT_UPDATED',
      entityType: 'Student',
      entityId: student.id,
      metadata: { fields: Object.keys(req.body) },
    });

    res.json({ student });
  }),
);

export default router;
