import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { assertClassAccess, assertStudentAccess, teacherClassIds } from '../services/access';
import { summarise } from '../services/attendance';
import { classReport, loadPolicy, studentSummary } from '../services/stats';
import { toCsv } from '../utils/csv';
import { dayRange, formatUtcDate, monthRange, rangeFromQuery } from '../utils/dates';
import { listQuerySchema } from '../validators/schemas';

const router = Router();
router.use(authenticate);

type ReportQuery = {
  date?: string;
  year?: number;
  month?: number;
  classId?: string;
  subjectId?: string;
  from?: string;
  to?: string;
  type?: 'class' | 'student' | 'daily';
};

async function scopedClassIds(userRole: string, teacherId?: string) {
  if (userRole === 'TEACHER' && teacherId) return teacherClassIds(teacherId);
  return undefined;
}

router.get(
  '/daily',
  requireRole('ADMIN', 'TEACHER'),
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as ReportQuery;
    const { start, end } = dayRange(query.date ?? formatUtcDate(new Date()));

    if (query.classId) await assertClassAccess(req.user!, query.classId);
    const allowed = await scopedClassIds(req.user!.role, req.user!.teacherId);

    const sessions = await prisma.classSession.findMany({
      where: {
        approvalStatus: 'APPROVED',
        startsAt: { gte: start, lt: end },
        ...(query.classId ? { classId: query.classId } : {}),
        ...(allowed ? { classId: { in: allowed } } : {}),
      },
      include: {
        class: { select: { id: true, name: true } },
        subject: { select: { id: true, code: true, name: true } },
        teacher: { select: { id: true, fullName: true } },
        records: { select: { status: true } },
      },
      orderBy: { startsAt: 'asc' },
    });

    const policy = await loadPolicy();
    const totals = summarise(sessions.flatMap((session) => session.records), policy);

    res.json({
      date: formatUtcDate(start),
      totals,
      sessions: sessions.map((session) => ({
        id: session.id,
        startsAt: session.startsAt,
        endsAt: session.endsAt,
        status: session.status,
        class: session.class,
        subject: session.subject,
        teacher: session.teacher,
        summary: summarise(session.records, policy),
      })),
    });
  }),
);

router.get(
  '/monthly',
  requireRole('ADMIN', 'TEACHER'),
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as ReportQuery;
    const now = new Date();
    const year = query.year ?? now.getUTCFullYear();
    const month = query.month ?? now.getUTCMonth() + 1;
    const { start, end } = monthRange(year, month);

    if (query.classId) await assertClassAccess(req.user!, query.classId);
    const allowed = await scopedClassIds(req.user!.role, req.user!.teacherId);

    const sessions = await prisma.classSession.findMany({
      where: {
        approvalStatus: 'APPROVED',
        startsAt: { gte: start, lt: end },
        ...(query.classId ? { classId: query.classId } : {}),
        ...(allowed ? { classId: { in: allowed } } : {}),
      },
      include: {
        records: { select: { status: true } },
        class: { select: { id: true, name: true } },
      },
      orderBy: { startsAt: 'asc' },
    });

    const policy = await loadPolicy();
    const days = new Map<string, { statuses: { status: string }[]; sessions: number }>();
    for (const session of sessions) {
      const key = formatUtcDate(session.startsAt);
      const entry = days.get(key) ?? { statuses: [], sessions: 0 };
      entry.statuses.push(...session.records);
      entry.sessions += 1;
      days.set(key, entry);
    }

    const byClass = new Map<string, { name: string; statuses: { status: string }[]; sessions: number }>();
    for (const session of sessions) {
      const entry = byClass.get(session.classId) ?? {
        name: session.class.name,
        statuses: [],
        sessions: 0,
      };
      entry.statuses.push(...session.records);
      entry.sessions += 1;
      byClass.set(session.classId, entry);
    }

    res.json({
      year,
      month,
      totals: summarise(sessions.flatMap((session) => session.records), policy),
      days: [...days.entries()].map(([date, entry]) => ({
        date,
        sessions: entry.sessions,
        summary: summarise(entry.statuses, policy),
      })),
      classes: [...byClass.entries()].map(([classId, entry]) => ({
        classId,
        className: entry.name,
        sessions: entry.sessions,
        summary: summarise(entry.statuses, policy),
      })),
    });
  }),
);

router.get(
  '/student/:id',
  requireRole('ADMIN', 'TEACHER', 'STUDENT'),
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    await assertStudentAccess(req.user!, req.params.id);
    const query = req.query as unknown as ReportQuery;
    const range = query.from || query.to ? rangeFromQuery(query.from, query.to) : undefined;

    const [student, summary, records] = await Promise.all([
      prisma.student.findUnique({
        where: { id: req.params.id },
        select: { id: true, studentNumber: true, fullName: true, email: true, status: true },
      }),
      studentSummary(req.params.id, range),
      prisma.attendanceRecord.findMany({
        where: {
          studentId: req.params.id,
          session: {
            approvalStatus: 'APPROVED',
            ...(range ? { startsAt: range } : {}),
          },
        },
        include: {
          recordedBy: { select: { fullName: true, role: true } },
          correctedBy: { select: { fullName: true, role: true } },
          session: {
            include: {
              class: { select: { id: true, name: true } },
              subject: { select: { id: true, code: true, name: true } },
            },
          },
        },
        orderBy: { session: { startsAt: 'desc' } },
      }),
    ]);
    if (!student) throw new AppError(404, 'Student not found.', 'NOT_FOUND');

    const policy = await loadPolicy();
    res.json({
      student,
      summary,
      policy,
      belowThreshold: summary.eligibleSessions > 0 && summary.percentage < policy.threshold,
      records: records.map((record) => ({
        id: record.id,
        status: record.status,
        remarks: record.remarks,
        recordedAt: record.recordedAt,
        recordedBy: record.recordedBy,
        correctedAt: record.correctedAt,
        correctedBy: record.correctedBy,
        correctionReason: record.correctionReason,
        session: {
          id: record.session.id,
          startsAt: record.session.startsAt,
          class: record.session.class,
          subject: record.session.subject,
        },
      })),
    });
  }),
);

router.get(
  '/class/:id',
  requireRole('ADMIN', 'TEACHER'),
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    await assertClassAccess(req.user!, req.params.id);
    const query = req.query as unknown as ReportQuery;
    const range = query.from || query.to ? rangeFromQuery(query.from, query.to) : undefined;

    const report = await classReport(req.params.id, {
      range,
      subjectId: query.subjectId,
    });
    const classRecord = await prisma.class.findUnique({
      where: { id: req.params.id },
      select: { id: true, name: true, academicYear: { select: { name: true } } },
    });

    res.json({ class: classRecord, ...report });
  }),
);

router.get(
  '/export',
  requireRole('ADMIN', 'TEACHER'),
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as ReportQuery;
    const type = query.type ?? 'daily';
    let csv = '';
    let filename = 'attendance-report.csv';

    if (type === 'class') {
      if (!query.classId) throw new AppError(400, 'classId is required for a class export.', 'CLASS_REQUIRED');
      await assertClassAccess(req.user!, query.classId);
      const range = query.from || query.to ? rangeFromQuery(query.from, query.to) : undefined;
      const report = await classReport(query.classId, { range, subjectId: query.subjectId });
      const classRecord = await prisma.class.findUnique({
        where: { id: query.classId },
        select: { name: true },
      });
      csv = toCsv(
        report.students.map((row) => ({
          student_number: row.studentNumber,
          student_name: row.fullName,
          email: row.email,
          sessions: row.summary.eligibleSessions,
          present: row.summary.present,
          absent: row.summary.absent,
          late: row.summary.late,
          excused: row.summary.excused,
          percentage: row.summary.percentage.toFixed(1),
          below_threshold: row.belowThreshold ? 'YES' : 'NO',
        })),
        [
          'student_number',
          'student_name',
          'email',
          'sessions',
          'present',
          'absent',
          'late',
          'excused',
          'percentage',
          'below_threshold',
        ],
      );
      filename = `class-report-${classRecord?.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() ?? 'class'}.csv`;
    } else if (type === 'student') {
      throw new AppError(400, 'Use /api/reports/student/:id for individual totals; export supports class or daily.', 'NOT_SUPPORTED');
    } else {
      const { start, end } = dayRange(query.date ?? formatUtcDate(new Date()));
      if (query.classId) await assertClassAccess(req.user!, query.classId);
      const allowed = await scopedClassIds(req.user!.role, req.user!.teacherId);
      const sessions = await prisma.classSession.findMany({
        where: {
          approvalStatus: 'APPROVED',
          startsAt: { gte: start, lt: end },
          ...(query.classId ? { classId: query.classId } : {}),
          ...(allowed ? { classId: { in: allowed } } : {}),
        },
        include: {
          class: { select: { name: true } },
          subject: { select: { name: true } },
          teacher: { select: { fullName: true } },
          records: { select: { status: true } },
        },
        orderBy: { startsAt: 'asc' },
      });
      const policy = await loadPolicy();
      csv = toCsv(
        sessions.map((session) => {
          const summary = summarise(session.records, policy);
          return {
            date: formatUtcDate(session.startsAt),
            start_time: session.startsAt.toISOString().slice(11, 16),
            class: session.class.name,
            subject: session.subject.name,
            teacher: session.teacher.fullName,
            status: session.status,
            sessions: summary.eligibleSessions > 0 ? 1 : 0,
            present: summary.present,
            absent: summary.absent,
            late: summary.late,
            excused: summary.excused,
            percentage: summary.percentage.toFixed(1),
          };
        }),
      );
      filename = `daily-report-${formatUtcDate(start)}.csv`;
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }),
);

export default router;
