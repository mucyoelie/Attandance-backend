import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { assertStudentAccess, teacherClassIds } from '../services/access';
import { recordAudit } from '../services/audit';
import { loadPolicy, studentSummary } from '../services/stats';
import { rangeFromQuery } from '../utils/dates';
import { paged, pagination } from '../utils/pagination';
import { correctAttendanceSchema, listQuerySchema, submitAttendanceSchema } from '../validators/schemas';

const router = Router();
router.use(authenticate);

const STATUS_LABEL: Record<string, string> = {
  PRESENT: 'present',
  ABSENT: 'absent',
  LATE: 'late',
  EXCUSED: 'excused',
};

router.post(
  '/',
  requireRole('ADMIN', 'TEACHER'),
  validate(submitAttendanceSchema),
  asyncHandler(async (req, res) => {
    const { sessionId, records } = req.body as {
      sessionId: string;
      records: { studentId: string; status: string; remarks?: string | null }[];
    };

    const session = await prisma.classSession.findUnique({
      where: { id: sessionId },
      include: { class: true, subject: true },
    });
    if (!session) throw new AppError(404, 'Session not found.', 'NOT_FOUND');
    if (session.status === 'CANCELLED') {
      throw new AppError(409, 'This session was cancelled.', 'SESSION_CANCELLED');
    }
    if (req.user!.role === 'TEACHER' && session.teacherId !== req.user!.teacherId) {
      throw new AppError(403, 'You can only record attendance for your own sessions.', 'FORBIDDEN');
    }

    const uniqueIds = new Set(records.map((record) => record.studentId));
    if (uniqueIds.size !== records.length) {
      throw new AppError(400, 'Each student can only be marked once per session.', 'DUPLICATE_STUDENT');
    }

    const enrollments = await prisma.classEnrollment.findMany({
      where: { classId: session.classId, status: 'ACTIVE' },
      select: { studentId: true },
    });
    const enrolledIds = new Set(enrollments.map((enrollment) => enrollment.studentId));
    const outsiders = records.filter((record) => !enrolledIds.has(record.studentId));
    if (outsiders.length > 0) {
      throw new AppError(400, 'Some students are not enrolled in this class.', 'NOT_ENROLLED');
    }

    const existingCount = await prisma.attendanceRecord.count({ where: { sessionId } });
    if (existingCount > 0) {
      throw new AppError(
        409,
        'Attendance for this session has already been submitted. Use the correction action to change a record.',
        'ALREADY_SUBMITTED',
      );
    }

    const studentUsers = await prisma.student.findMany({
      where: { id: { in: [...uniqueIds] } },
      select: { id: true, userId: true, fullName: true },
    });

    await prisma.$transaction(async (tx) => {
      for (const record of records) {
        await tx.attendanceRecord.create({
          data: {
            sessionId,
            studentId: record.studentId,
            status: record.status,
            remarks: record.remarks ?? null,
            recordedById: req.user!.id,
          },
        });
      }
      await tx.classSession.update({
        where: { id: sessionId },
        data: { status: 'SUBMITTED', submittedAt: new Date() },
      });
      const when = session.startsAt.toISOString().slice(0, 10);
      await tx.notification.createMany({
        data: studentUsers.map((student) => {
          const status = records.find((record) => record.studentId === student.id)?.status ?? 'ABSENT';
          return {
            userId: student.userId,
            type: 'ATTENDANCE',
            title: 'Attendance recorded',
            message: `You were marked ${STATUS_LABEL[status] ?? status.toLowerCase()} in ${session.subject.name} (${session.class.name}) on ${when}.`,
          };
        }),
      });
    });

    await recordAudit({
      actorUserId: req.user!.id,
      action: 'ATTENDANCE_SUBMITTED',
      entityType: 'ClassSession',
      entityId: sessionId,
      metadata: {
        classId: session.classId,
        subjectId: session.subjectId,
        records: records.length,
      },
    });

    // Low-attendance alerts for the students just marked.
    const policy = await loadPolicy();
    for (const student of studentUsers) {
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

    res.status(201).json({ message: 'Attendance submitted.', submitted: records.length });
  }),
);

router.get(
  '/',
  requireRole('ADMIN', 'TEACHER'),
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as {
      sessionId?: string;
      studentId?: string;
      classId?: string;
      subjectId?: string;
      status?: string;
      from?: string;
      to?: string;
      page?: number;
      limit?: number;
    };
    const { page, limit, skip } = pagination(query);

    const sessionFilter: Record<string, unknown> = {};
    if (query.classId) sessionFilter.classId = query.classId;
    if (query.subjectId) sessionFilter.subjectId = query.subjectId;
    if (query.from || query.to) sessionFilter.startsAt = rangeFromQuery(query.from, query.to);

    if (req.user!.role === 'TEACHER' && req.user!.teacherId) {
      if (query.classId) {
        const allowed = await teacherClassIds(req.user!.teacherId);
        if (!allowed.includes(query.classId)) {
          throw new AppError(403, 'You are not assigned to this class.', 'FORBIDDEN');
        }
      } else {
        sessionFilter.classId = { in: await teacherClassIds(req.user!.teacherId) };
      }
    }

    const where: Record<string, unknown> = {
      ...(query.sessionId ? { sessionId: query.sessionId } : {}),
      ...(query.studentId ? { studentId: query.studentId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(Object.keys(sessionFilter).length > 0 ? { session: sessionFilter } : {}),
    };

    const [records, total] = await Promise.all([
      prisma.attendanceRecord.findMany({
        where,
        include: {
          student: { select: { id: true, studentNumber: true, fullName: true } },
          session: {
            select: {
              id: true,
              startsAt: true,
              endsAt: true,
              class: { select: { id: true, name: true } },
              subject: { select: { id: true, code: true, name: true } },
            },
          },
        },
        orderBy: { session: { startsAt: 'desc' } },
        skip,
        take: limit,
      }),
      prisma.attendanceRecord.count({ where }),
    ]);

    res.json(paged(records, total, page, limit));
  }),
);

router.get(
  '/student/:id',
  requireRole('ADMIN', 'TEACHER', 'STUDENT'),
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    await assertStudentAccess(req.user!, req.params.id);
    const query = req.query as unknown as { from?: string; to?: string; limit?: number };
    const range = query.from || query.to ? rangeFromQuery(query.from, query.to) : undefined;

    const records = await prisma.attendanceRecord.findMany({
      where: {
        studentId: req.params.id,
        ...(range ? { session: { startsAt: range } } : {}),
      },
      include: {
        session: {
          include: {
            class: { select: { id: true, name: true } },
            subject: { select: { id: true, code: true, name: true } },
            teacher: { select: { id: true, fullName: true } },
          },
        },
      },
      orderBy: { session: { startsAt: 'desc' } },
      take: query.limit ?? 100,
    });

    const summary = await studentSummary(req.params.id, range);

    res.json({
      summary,
      records: records.map((record) => ({
        id: record.id,
        status: record.status,
        remarks: record.remarks,
        recordedAt: record.recordedAt,
        correctedAt: record.correctedAt,
        correctionReason: record.correctionReason,
        originalStatus: record.originalStatus,
        session: {
          id: record.session.id,
          startsAt: record.session.startsAt,
          endsAt: record.session.endsAt,
          class: record.session.class,
          subject: record.session.subject,
          teacher: record.session.teacher,
        },
      })),
    });
  }),
);

router.patch(
  '/:id',
  requireRole('ADMIN', 'TEACHER'),
  validate(correctAttendanceSchema),
  asyncHandler(async (req, res) => {
    const { status, remarks, reason } = req.body;
    const record = await prisma.attendanceRecord.findUnique({
      where: { id: req.params.id },
      include: { session: { include: { class: true, subject: true } }, student: true },
    });
    if (!record) throw new AppError(404, 'Attendance record not found.', 'NOT_FOUND');

    if (req.user!.role === 'TEACHER' && record.session.teacherId !== req.user!.teacherId) {
      throw new AppError(403, 'You can only correct attendance for your own sessions.', 'FORBIDDEN');
    }
    if (record.status === status && (record.remarks ?? null) === (remarks ?? null)) {
      throw new AppError(400, 'No changes were made to this record.', 'NO_CHANGES');
    }

    const updated = await prisma.attendanceRecord.update({
      where: { id: record.id },
      data: {
        originalStatus: record.originalStatus ?? record.status,
        status,
        remarks: remarks ?? null,
        correctedById: req.user!.id,
        correctedAt: new Date(),
        correctionReason: reason,
      },
    });

    await recordAudit({
      actorUserId: req.user!.id,
      action: 'ATTENDANCE_CORRECTED',
      entityType: 'AttendanceRecord',
      entityId: record.id,
      reason,
      metadata: {
        from: record.status,
        to: status,
        studentId: record.studentId,
        sessionId: record.sessionId,
      },
    });

    await prisma.notification.create({
      data: {
        userId: record.student.userId,
        type: 'ATTENDANCE',
        title: 'Attendance updated',
        message: `Your ${record.session.subject.name} record on ${record.session.startsAt
          .toISOString()
          .slice(0, 10)} was changed from ${STATUS_LABEL[record.status]} to ${STATUS_LABEL[status]}.`,
      },
    });

    res.json({ record: updated });
  }),
);

export default router;
