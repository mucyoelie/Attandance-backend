import { prisma } from '../lib/prisma';

export async function getSettings() {
  const existing = await prisma.settings.findUnique({ where: { id: 'institution' } });
  if (existing) return existing;
  return prisma.settings.create({ data: { id: 'institution' } });
}

export const ATTENDANCE_STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'EXCUSED'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export interface AttendancePolicy {
  threshold: number;
  lateCountsPresent: boolean;
  excludeExcused: boolean;
}

export interface AttendanceSummary {
  eligibleSessions: number;
  countedSessions: number;
  present: number;
  absent: number;
  late: number;
  excused: number;
  attendedSessions: number;
  percentage: number;
}

export const EMPTY_SUMMARY: AttendanceSummary = {
  eligibleSessions: 0,
  countedSessions: 0,
  present: 0,
  absent: 0,
  late: 0,
  excused: 0,
  attendedSessions: 0,
  percentage: 0,
};

export const round1 = (value: number) => Math.round(value * 10) / 10;

/**
 * Applies the institution policy consistently to every report:
 *  - eligible sessions = sessions that have a record for the student
 *  - excused sessions are removed from the denominator when `excludeExcused`
 *  - late counts as attended when `lateCountsPresent`
 */
export function summarise(records: { status: string }[], policy: AttendancePolicy): AttendanceSummary {
  const summary: AttendanceSummary = { ...EMPTY_SUMMARY, eligibleSessions: records.length };
  for (const record of records) {
    if (record.status === 'PRESENT') summary.present += 1;
    if (record.status === 'ABSENT') summary.absent += 1;
    if (record.status === 'LATE') summary.late += 1;
    if (record.status === 'EXCUSED') summary.excused += 1;
  }
  summary.countedSessions = Math.max(
    0,
    summary.eligibleSessions - (policy.excludeExcused ? summary.excused : 0),
  );
  summary.attendedSessions = summary.present + (policy.lateCountsPresent ? summary.late : 0);
  summary.percentage =
    summary.countedSessions === 0
      ? 0
      : round1((summary.attendedSessions / summary.countedSessions) * 100);
  return summary;
}

export function isBelowThreshold(summary: AttendanceSummary, policy: AttendancePolicy) {
  return summary.eligibleSessions > 0 && summary.percentage < policy.threshold;
}
