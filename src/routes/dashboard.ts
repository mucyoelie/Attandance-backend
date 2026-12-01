import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate } from '../middleware/auth';
import { asyncHandler } from '../middleware/error';
import { summarise } from '../services/attendance';
import { isBelowThreshold } from '../services/attendance';
import { loadPolicy, studentSummary } from '../services/stats';
import { dayRange, formatUtcDate } from '../utils/dates';

const router = Router();
router.use(authenticate);

const sessionCard = {
  class: { select: { id: true, name: true } },
  subject: { select: { id: true, code: true, name: true } },
  teacher: { select: { id: true, fullName: true } },
  _count: { select: { records: true } },
} as const;

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const { start, end } = dayRange(formatUtcDate(new Date()));
    const unread = await prisma.notification.count({
      where: { userId: user.id, readAt: null },
    });
    const policy = await loadPolicy();

    if (user.role === 'ADMIN') {
      const [
        students,
        teachers,
        classes,
        sessions,
        todaySessions,
        pendingApprovals,
        recentAudit,
      ] = await Promise.all([
        prisma.student.count({ where: { status: 'ACTIVE' } }),
        prisma.teacher.count({ where: { status: 'ACTIVE' } }),
        prisma.class.count({ where: { status: 'ACTIVE' } }),
        prisma.classSession.count(),
        prisma.classSession.findMany({
          where: { startsAt: { gte: start, lt: end } },
          include: sessionCard,
          orderBy: { startsAt: 'asc' },
        }),
        prisma.classSession.findMany({
          where: { status: 'SUBMITTED', approvalStatus: 'PENDING_APPROVAL' },
          include: sessionCard,
          orderBy: { submittedAt: 'asc' },
          take: 10,
        }),
        prisma.auditLog.findMany({
          include: { actor: { select: { fullName: true, role: true } } },
          orderBy: { createdAt: 'desc' },
          take: 6,
        }),
      ]);

      const [allStudents, records] = await Promise.all([
        prisma.student.findMany({
          where: { status: 'ACTIVE' },
          select: { id: true, studentNumber: true, fullName: true },
        }),
        prisma.attendanceRecord.findMany({
          where: { session: { approvalStatus: 'APPROVED' } },
          select: { studentId: true, status: true },
        }),
      ]);
      const byStudent = new Map<string, { status: string }[]>();
      for (const record of records) {
        const list = byStudent.get(record.studentId) ?? [];
        list.push(record);
        byStudent.set(record.studentId, list);
      }
      const atRisk = allStudents
        .map((student) => {
          const summary = summarise(byStudent.get(student.id) ?? [], policy);
          return { ...student, summary, belowThreshold: isBelowThreshold(summary, policy) };
        })
        .filter((row) => row.belowThreshold)
        .sort((a, b) => a.summary.percentage - b.summary.percentage)
        .slice(0, 5);

      res.json({
        role: 'ADMIN',
        stats: { students, teachers, classes, sessions, unread },
        todaySessions,
        pendingApprovals,
        atRisk,
        recentAudit,
        policy,
      });
      return;
    }

    if (user.role === 'TEACHER' && user.teacherId) {
      const assignments = await prisma.teacherAssignment.findMany({
        where: { teacherId: user.teacherId },
        include: {
          class: { select: { id: true, name: true } },
          subject: { select: { id: true, code: true, name: true } },
        },
      });
      const classIds = [...new Set(assignments.map((assignment) => assignment.classId))];

      const [todaySessions, pending, recentSessions, enrollments] = await Promise.all([
        prisma.classSession.findMany({
          where: { teacherId: user.teacherId, startsAt: { gte: start, lt: end } },
          include: sessionCard,
          orderBy: { startsAt: 'asc' },
        }),
        prisma.classSession.findMany({
          where: { teacherId: user.teacherId, status: 'SCHEDULED', startsAt: { lt: new Date() } },
          include: sessionCard,
          orderBy: { startsAt: 'desc' },
          take: 5,
        }),
        prisma.classSession.findMany({
          where: { teacherId: user.teacherId, startsAt: { lt: start } },
          include: sessionCard,
          orderBy: { startsAt: 'desc' },
          take: 5,
        }),
        prisma.classEnrollment.findMany({
          where: { classId: { in: classIds }, status: 'ACTIVE' },
          select: { studentId: true },
        }),
      ]);

      const studentIds = [...new Set(enrollments.map((enrollment) => enrollment.studentId))];
      const records = await prisma.attendanceRecord.findMany({
        where: {
          studentId: { in: studentIds },
          session: { approvalStatus: 'APPROVED' },
        },
        select: { studentId: true, status: true },
      });
      const byStudent = new Map<string, { status: string }[]>();
      for (const record of records) {
        const list = byStudent.get(record.studentId) ?? [];
        list.push(record);
        byStudent.set(record.studentId, list);
      }
      const lowStudents = studentIds.filter((id) =>
        isBelowThreshold(summarise(byStudent.get(id) ?? [], policy), policy),
      ).length;

      res.json({
        role: 'TEACHER',
        stats: {
          classes: classIds.length,
          students: studentIds.length,
          todaySessions: todaySessions.length,
          pending: pending.length,
          lowStudents,
          unread,
        },
        assignments,
        todaySessions,
        pending,
        recentSessions,
        policy,
      });
      return;
    }

    // STUDENT
    const studentId = user.studentId!;
    const [student, summary, recent, enrolledSessions, upcoming, notifications] = await Promise.all([
      prisma.student.findUnique({
        where: { id: studentId },
        select: {
          id: true,
          studentNumber: true,
          fullName: true,
          enrollments: {
            where: { status: 'ACTIVE' },
            include: { class: { select: { id: true, name: true } } },
          },
        },
      }),
      studentSummary(studentId),
      prisma.attendanceRecord.findMany({
        where: { studentId, session: { approvalStatus: 'APPROVED' } },
        include: {
          session: {
            include: {
              class: { select: { id: true, name: true } },
              subject: { select: { id: true, code: true, name: true } },
            },
          },
        },
        orderBy: { session: { startsAt: 'desc' } },
        take: 5,
      }),
      prisma.classSession.findMany({
        where: {
          startsAt: { gte: start, lt: end },
          class: { enrollments: { some: { studentId } } },
        },
        include: {
          ...sessionCard,
          records: {
            where: { studentId, session: { approvalStatus: 'APPROVED' } },
            select: { status: true },
          },
        },
        orderBy: { startsAt: 'asc' },
      }),
      prisma.classSession.findMany({
        where: {
          startsAt: { gte: new Date() },
          class: { enrollments: { some: { studentId } } },
        },
        include: sessionCard,
        orderBy: { startsAt: 'asc' },
        take: 3,
      }),
      prisma.notification.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        take: 3,
      }),
    ]);

    res.json({
      role: 'STUDENT',
      student,
      stats: {
        percentage: summary.percentage,
        present: summary.present,
        absent: summary.absent,
        late: summary.late,
        excused: summary.excused,
        sessions: summary.eligibleSessions,
        unread,
      },
      summary,
      belowThreshold: isBelowThreshold(summary, policy),
      recent,
      todaySessions: enrolledSessions.map(({ records, ...session }) => ({
        ...session,
        myStatus:
          session.approvalStatus === 'APPROVED' ? records[0]?.status ?? null : null,
      })),
      upcoming,
      notifications,
      policy,
    });
  }),
);

export default router;
