import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { assertClassAccess, assertTeacherAssignment, teacherClassIds } from '../services/access';
import { recordAudit } from '../services/audit';
import { rangeFromQuery } from '../utils/dates';
import { paged, pagination } from '../utils/pagination';
import { createSessionSchema, listQuerySchema } from '../validators/schemas';

const router = Router();
router.use(authenticate);

router.post(
  '/',
  requireRole('ADMIN', 'TEACHER'),
  validate(createSessionSchema),
  asyncHandler(async (req, res) => {
    const { classId, subjectId, startsAt, endsAt, title } = req.body;
    let teacherId: string | undefined = req.body.teacherId;

    if (req.user!.role === 'TEACHER') {
      if (!req.user!.teacherId) throw new AppError(403, 'Teacher profile missing.', 'FORBIDDEN');
      teacherId = req.user!.teacherId;
      await assertTeacherAssignment(teacherId, classId, subjectId);
    } else {
      const assignments = await prisma.teacherAssignment.findMany({ where: { classId, subjectId } });
      if (!teacherId) {
        if (assignments.length !== 1) {
          throw new AppError(400, 'Select the teacher for this session.', 'TEACHER_REQUIRED');
        }
        teacherId = assignments[0].teacherId;
      }
      if (!assignments.some((assignment) => assignment.teacherId === teacherId)) {
        throw new AppError(400, 'That teacher is not assigned to this class and subject.', 'INVALID_TEACHER');
      }
    }

    const start = new Date(startsAt);
    const end = new Date(endsAt);

    const duplicate = await prisma.classSession.findFirst({
      where: { classId, subjectId, startsAt: start },
    });
    if (duplicate) {
      throw new AppError(409, 'A session already exists for this class and start time.', 'DUPLICATE_SESSION');
    }

    const session = await prisma.classSession.create({
      data: { classId, subjectId, teacherId: teacherId!, title: title ?? null, startsAt: start, endsAt: end },
      include: {
        class: { select: { id: true, name: true } },
        subject: true,
        teacher: { select: { id: true, fullName: true } },
      },
    });

    await recordAudit({
      actorUserId: req.user!.id,
      action: 'SESSION_CREATED',
      entityType: 'ClassSession',
      entityId: session.id,
      metadata: { classId, subjectId },
    });

    res.status(201).json({ session });
  }),
);

router.get(
  '/',
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as {
      classId?: string;
      subjectId?: string;
      status?: string;
      from?: string;
      to?: string;
      mine?: string;
      page?: number;
      limit?: number;
    };
    const { page, limit, skip } = pagination(query);

    const where: Record<string, unknown> = {};
    if (query.classId) where.classId = query.classId;
    if (query.subjectId) where.subjectId = query.subjectId;
    if (query.status) where.status = query.status;
    if (query.from || query.to) where.startsAt = rangeFromQuery(query.from, query.to);

    if (req.user!.role === 'TEACHER' && req.user!.teacherId) {
      if (query.mine === 'true') {
        where.teacherId = req.user!.teacherId;
      } else {
        where.classId = query.classId
          ? query.classId
          : { in: await teacherClassIds(req.user!.teacherId) };
      }
      if (query.classId) {
        const allowed = await teacherClassIds(req.user!.teacherId);
        if (!allowed.includes(query.classId)) {
          throw new AppError(403, 'You are not assigned to this class.', 'FORBIDDEN');
        }
      }
    } else if (req.user!.role === 'STUDENT' && req.user!.studentId) {
      const enrollments = await prisma.classEnrollment.findMany({
        where: { studentId: req.user!.studentId },
        select: { classId: true },
      });
      where.classId = { in: enrollments.map((enrollment) => enrollment.classId) };
    }

    const [sessions, total] = await Promise.all([
      prisma.classSession.findMany({
        where,
        include: {
          class: { select: { id: true, name: true } },
          subject: { select: { id: true, code: true, name: true } },
          teacher: { select: { id: true, fullName: true } },
          _count: { select: { records: true } },
        },
        orderBy: { startsAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.classSession.count({ where }),
    ]);

    res.json(
      paged(
        sessions.map((session) => ({
          ...session,
          recordedCount: session._count.records,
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
  asyncHandler(async (req, res) => {
    const session = await prisma.classSession.findUnique({
      where: { id: req.params.id },
      include: {
        class: true,
        subject: true,
        teacher: { select: { id: true, fullName: true } },
        records: {
          include: {
            student: { select: { id: true, studentNumber: true, fullName: true } },
          },
        },
      },
    });
    if (!session) throw new AppError(404, 'Session not found.', 'NOT_FOUND');
    await assertClassAccess(req.user!, session.classId);

    if (req.user!.role === 'STUDENT') {
      const own = session.records.find((record) => record.studentId === req.user!.studentId);
      res.json({
        session: {
          id: session.id,
          class: session.class,
          subject: session.subject,
          startsAt: session.startsAt,
          endsAt: session.endsAt,
          status: session.status,
          myRecord: own
            ? { status: own.status, remarks: own.remarks }
            : null,
        },
      });
      return;
    }

    const roster = await prisma.student.findMany({
      where: { enrollments: { some: { classId: session.classId, status: 'ACTIVE' } } },
      orderBy: { fullName: 'asc' },
    });

    res.json({
      session: {
        ...session,
        roster: roster.map((student) => {
          const record = session.records.find((item) => item.studentId === student.id);
          return {
            studentId: student.id,
            studentNumber: student.studentNumber,
            fullName: student.fullName,
            status: record?.status ?? null,
            remarks: record?.remarks ?? null,
            recordId: record?.id ?? null,
          };
        }),
        recordedCount: session.records.length,
        studentCount: roster.length,
      },
    });
  }),
);

export default router;
