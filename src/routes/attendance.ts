import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { assertStudentAccess, assertTeacherAssignment, teacherClassIds } from '../services/access';
import { recordAudit } from '../services/audit';
import { studentSummary } from '../services/stats';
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
    if (req.user!.role === 'TEACHER' && req.user!.teacherId) {
      await assertTeacherAssignment(req.user!.teacherId, session.classId, session.subjectId);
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
    const missingStudents = [...enrolledIds].filter((studentId) => !uniqueIds.has(studentId));
    if (missingStudents.length > 0) {
      throw new AppError(
        400,
        'Mark attendance for every student enrolled in this class before submitting.',
        'INCOMPLETE_ROSTER',
      );
    }

    const existingCount = await prisma.attendanceRecord.count({ where: { sessionId } });
    if (existingCount > 0) {
      throw new AppError(
        409,
        'Attendance for this session has already been submitted. Use the correction action to change a record.',
        'ALREADY_SUBMITTED',
      );
    }

    const attendanceDate = session.startsAt.toISOString().slice(0, 10);
    const dayStart = new Date(`${attendanceDate}T00:00:00.000Z`);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    const existingForDay = await prisma.attendanceRecord.findFirst({
      where: {
        studentId: { in: [...uniqueIds] },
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
        'Attendance has already been recorded for a student in this class on this date.',
        'DAILY_ATTENDANCE_EXISTS',
      );
    }

    const administrators = await prisma.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' },
      select: { id: true },
    });

    await prisma.$transaction(async (tx) => {
      const alreadySubmitted = await tx.attendanceRecord.count({ where: { sessionId } });
      if (alreadySubmitted > 0) {
        throw new AppError(
          409,
          'Attendance for this session has already been submitted. Use the correction action to change a record.',
          'ALREADY_SUBMITTED',
        );
      }
      const duplicateDayRecord = await tx.attendanceRecord.findFirst({
        where: {
          studentId: { in: [...uniqueIds] },
          attendanceClassId: session.classId,
          attendanceDate,
        },
        select: { id: true },
      });
      if (duplicateDayRecord) {
        throw new AppError(
          409,
          'Attendance has already been recorded for a student in this class on this date.',
          'DAILY_ATTENDANCE_EXISTS',
        );
      }
      for (const record of records) {
        await tx.attendanceRecord.create({
          data: {
            sessionId,
            studentId: record.studentId,
            attendanceClassId: session.classId,
            attendanceDate,
            status: record.status,
            remarks: record.remarks ?? null,
            recordedById: req.user!.id,
          },
        });
      }
      await tx.classSession.update({
        where: { id: sessionId },
        data: {
          status: 'SUBMITTED',
          submittedAt: new Date(),
          approvalStatus: 'PENDING_APPROVAL',
          approvedAt: null,
          approvedById: null,
        },
      });
      const when = session.startsAt.toISOString().slice(0, 10);
      await tx.notification.createMany({
        data: administrators.map((administrator) => ({
          userId: administrator.id,
          type: 'ATTENDANCE',
          title: 'Attendance awaiting approval',
          message: `${req.user!.fullName} submitted attendance for ${session.class.name} · ${session.subject.name} on ${when}. Review the report to approve it.`,
        })),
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

    res.status(201).json({
      message: 'Attendance submitted for administrator approval.',
      submitted: records.length,
      approvalStatus: 'PENDING_APPROVAL',
    });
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

    const sessionWhere = {
      ...(range ? { startsAt: range } : {}),
      ...(req.user!.role === 'STUDENT' ? { approvalStatus: 'APPROVED' } : {}),
    };
    const records = await prisma.attendanceRecord.findMany({
      where: {
        studentId: req.params.id,
        ...(Object.keys(sessionWhere).length > 0 ? { session: sessionWhere } : {}),
      },
      include: {
        recordedBy: { select: { fullName: true, role: true } },
        correctedBy: { select: { fullName: true, role: true } },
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
        recordedBy: record.recordedBy,
        correctedAt: record.correctedAt,
        correctedBy: record.correctedBy,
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
    if (req.user!.role === 'TEACHER' && req.user!.teacherId) {
      await assertTeacherAssignment(
        req.user!.teacherId,
        record.session.classId,
        record.session.subjectId,
      );
    }
    if (record.status === status && (record.remarks ?? null) === (remarks ?? null)) {
      throw new AppError(400, 'No changes were made to this record.', 'NO_CHANGES');
    }

    const updated = await prisma.$transaction(async (tx) => {
      const corrected = await tx.attendanceRecord.update({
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

      await tx.auditLog.create({
        data: {
          actorUserId: req.user!.id,
          action: 'ATTENDANCE_CORRECTED',
          entityType: 'AttendanceRecord',
          entityId: record.id,
          reason,
          metadata: JSON.stringify({
            from: record.status,
            to: status,
            studentId: record.studentId,
            sessionId: record.sessionId,
          }),
        },
      });

      if (record.session.approvalStatus === 'APPROVED') {
        await tx.notification.create({
          data: {
            userId: record.student.userId,
            type: 'ATTENDANCE',
            title: 'Attendance updated',
            message: `Your attendance for ${record.session.class.name} (${record.session.subject.name}) on ${record.session.startsAt
              .toISOString()
              .slice(0, 10)} was changed from ${STATUS_LABEL[record.status]} to ${STATUS_LABEL[status]}.`,
          },
        });
      }

      return corrected;
    });

    res.json({ record: updated });
  }),
);

export default router;
