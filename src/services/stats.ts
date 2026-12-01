import { prisma } from '../lib/prisma';
import { AttendancePolicy, getSettings, isBelowThreshold, summarise, AttendanceSummary } from './attendance';

export interface DateRange {
  gte?: Date;
  lte?: Date;
}

export async function loadPolicy(): Promise<AttendancePolicy> {
  const settings = await getSettings();
  return {
    threshold: settings.threshold,
    lateCountsPresent: settings.lateCountsPresent,
    excludeExcused: settings.excludeExcused,
  };
}

export async function studentSummary(studentId: string, range?: DateRange): Promise<AttendanceSummary> {
  const policy = await loadPolicy();
  const records = await prisma.attendanceRecord.findMany({
    where: {
      studentId,
      session: {
        approvalStatus: 'APPROVED',
        ...(range ? { startsAt: range } : {}),
      },
    },
    select: { status: true },
  });
  return summarise(records, policy);
}

export interface ClassReportRow {
  studentId: string;
  studentNumber: string;
  fullName: string;
  email: string;
  summary: AttendanceSummary;
  belowThreshold: boolean;
}

export async function classReport(
  classId: string,
  options: { range?: DateRange; subjectId?: string } = {},
) {
  const policy = await loadPolicy();
  const sessions = await prisma.classSession.findMany({
    where: {
      classId,
      approvalStatus: 'APPROVED',
      ...(options.subjectId ? { subjectId: options.subjectId } : {}),
      ...(options.range ? { startsAt: options.range } : {}),
    },
    include: { records: { select: { studentId: true, status: true } } },
  });

  const enrollments = await prisma.classEnrollment.findMany({
    where: { classId, status: 'ACTIVE' },
    include: {
      student: {
        select: { id: true, studentNumber: true, fullName: true, email: true },
      },
    },
    orderBy: { student: { fullName: 'asc' } },
  });

  const rows: ClassReportRow[] = enrollments.map((enrollment) => {
    const records = sessions.flatMap((session) =>
      session.records.filter((record) => record.studentId === enrollment.studentId),
    );
    const summary = summarise(records, policy);
    return {
      studentId: enrollment.student.id,
      studentNumber: enrollment.student.studentNumber,
      fullName: enrollment.student.fullName,
      email: enrollment.student.email,
      summary,
      belowThreshold: isBelowThreshold(summary, policy),
    };
  });

  const totals = summarise(
    sessions.flatMap((session) => session.records),
    policy,
  );

  return {
    sessions: sessions.length,
    totals,
    students: rows,
    atRisk: rows.filter((row) => row.belowThreshold),
    policy,
  };
}
