import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { assertClassAccess, assertTeacherAssignment, teacherClassIds } from '../services/access';
import { recordAudit } from '../services/audit';
import { loadPolicy, studentSummary } from '../services/stats';
import { rangeFromQuery } from '../utils/dates';
import { paged, pagination } from '../utils/pagination';
import {
  backfillAttendanceSchema,
  createSessionSchema,
  listQuerySchema,
} from '../validators/schemas';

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
        sessions.map(({ _count, ...session }) => ({
          ...session,
          _count: {
            records:
              req.user!.role === 'STUDENT' && session.approvalStatus !== 'APPROVED'
                ? 0
                : _count.records,
          },
          recordedCount:
            req.user!.role === 'STUDENT' && session.approvalStatus !== 'APPROVED'
              ? 0
              : _count.records,
        })),
        total,
        page,
        limit,
      ),
    );
  }),
);

router.post(
  '/:id/records',
  requireRole('ADMIN'),
  validate(backfillAttendanceSchema),
  asyncHandler(async (req, res) => {
    const { studentId, status, remarks, reason } = req.body as {
      studentId: string;
      status: string;
      remarks?: string | null;
      reason: string;
    };

    const record = await prisma.$transaction(async (tx) => {
      const session = await tx.classSession.findUnique({
        where: { id: req.params.id },
        include: {
          class: { select: { name: true } },
          subject: { select: { name: true } },
        },
      });
      if (!session) throw new AppError(404, 'Session not found.', 'NOT_FOUND');
      if (session.status !== 'SUBMITTED' || session.approvalStatus !== 'APPROVED') {
        throw new AppError(
          409,
          'Attendance can only be added to an approved session.',
          'SESSION_NOT_APPROVED',
        );
      }

      const enrollment = await tx.classEnrollment.findFirst({
        where: { classId: session.classId, studentId, status: 'ACTIVE' },
        select: { student: { select: { userId: true } } },
      });
      if (!enrollment) {
        throw new AppError(400, 'The student is not actively enrolled in this class.', 'NOT_ENROLLED');
      }

      const existing = await tx.attendanceRecord.findFirst({
        where: { sessionId: session.id, studentId },
        select: { id: true },
      });
      if (existing) {
        throw new AppError(409, 'Attendance is already recorded for this student.', 'ALREADY_RECORDED');
      }

      const attendanceDate = session.startsAt.toISOString().slice(0, 10);
      const dayStart = new Date(`${attendanceDate}T00:00:00.000Z`);
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
      const existingForDay = await tx.attendanceRecord.findFirst({
        where: {
          studentId,
          OR: [
            { attendanceClassId: session.classId, attendanceDate },
            {
              attendanceClassId: null,
              session: {
                classId: session.classId,
                startsAt: { gte: dayStart, lt: dayEnd },
              },
            },
          ],
        },
        select: { id: true },
      });
      if (existingForDay) {
        throw new AppError(
          409,
          'Attendance has already been recorded for this student in this class on this date.',
          'DAILY_ATTENDANCE_EXISTS',
        );
      }

      const created = await tx.attendanceRecord.create({
        data: {
          sessionId: session.id,
          studentId,
          attendanceClassId: session.classId,
          attendanceDate,
          status,
          remarks: remarks ?? null,
          recordedById: req.user!.id,
        },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: req.user!.id,
          action: 'ATTENDANCE_BACKFILLED',
          entityType: 'AttendanceRecord',
          entityId: created.id,
          reason,
          metadata: JSON.stringify({
            sessionId: session.id,
            classId: session.classId,
            subjectId: session.subjectId,
            studentId,
            status,
          }),
        },
      });

      await tx.notification.create({
        data: {
          userId: enrollment.student.userId,
          type: 'ATTENDANCE',
          title: 'Attendance recorded',
          message: `An administrator added your attendance for ${session.class.name} (${session.subject.name}) on ${attendanceDate}. You were marked ${status.toLowerCase()}.`,
        },
      });

      return created;
    });

    res.status(201).json({ record });
  }),
);

router.post(
  '/:id/approve',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const approvedAt = new Date();
    const approval = await prisma.$transaction(async (tx) => {
      const session = await tx.classSession.findUnique({
        where: { id: req.params.id },
        include: {
          class: { select: { name: true } },
          subject: { select: { name: true } },
          records: {
            include: {
              student: { select: { id: true, userId: true } },
            },
          },
        },
      });
      if (!session) throw new AppError(404, 'Session not found.', 'NOT_FOUND');
      if (session.status !== 'SUBMITTED' || session.approvalStatus !== 'PENDING_APPROVAL') {
        throw new AppError(409, 'This attendance report is not awaiting approval.', 'NOT_PENDING');
      }
      if (session.records.length === 0) {
        throw new AppError(409, 'This session has no attendance records to approve.', 'NO_RECORDS');
      }

      const updated = await tx.classSession.updateMany({
        where: {
          id: session.id,
          status: 'SUBMITTED',
          approvalStatus: 'PENDING_APPROVAL',
        },
        data: {
          approvalStatus: 'APPROVED',
          approvedAt,
          approvedById: req.user!.id,
        },
      });
      if (updated.count !== 1) {
        throw new AppError(409, 'This attendance report is not awaiting approval.', 'NOT_PENDING');
      }

      const attendanceDate = session.startsAt.toISOString().slice(0, 10);
      await tx.notification.createMany({
        data: session.records.map((record) => ({
          userId: record.student.userId,
          type: 'ATTENDANCE',
          title: 'Attendance approved',
          message: `Your attendance for ${session.class.name} (${session.subject.name}) on ${attendanceDate} was approved. You were marked ${record.status.toLowerCase()}.`,
        })),
      });
      await tx.auditLog.create({
        data: {
          actorUserId: req.user!.id,
          action: 'ATTENDANCE_APPROVED',
          entityType: 'ClassSession',
          entityId: session.id,
          metadata: JSON.stringify({
            classId: session.classId,
            subjectId: session.subjectId,
            records: session.records.length,
          }),
        },
      });

      return {
        sessionId: session.id,
        studentIds: session.records.map((record) => ({
          id: record.student.id,
          userId: record.student.userId,
        })),
      };
    });

    const policy = await loadPolicy();
    for (const student of approval.studentIds) {
      const summary = await studentSummary(student.id);
      if (summary.percentage < policy.threshold && summary.eligibleSessions > 0) {
        await prisma.notification.create({
          data: {
            userId: student.userId,
            type: 'ALERT',
            title: 'Attendance below threshold',
            message: `Your attendance is ${summary.percentage}%, below the required ${policy.threshold}%.`,
          },
        });
      }
    }

    res.json({
      message: 'Attendance approved and released to students.',
      sessionId: approval.sessionId,
      approvalStatus: 'APPROVED',
      approvedAt,
      approvedById: req.user!.id,
    });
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
        approvedBy: { select: { fullName: true } },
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
          approvalStatus: session.approvalStatus,
          myRecord: own && session.approvalStatus === 'APPROVED'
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
