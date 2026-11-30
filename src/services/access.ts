import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/error';
import { AuthUser } from '../middleware/auth';

export async function teacherClassIds(teacherId: string): Promise<string[]> {
  const assignments = await prisma.teacherAssignment.findMany({
    where: { teacherId },
    select: { classId: true },
  });
  return [...new Set(assignments.map((assignment) => assignment.classId))];
}

export async function teacherStudentIds(teacherId: string): Promise<string[]> {
  const classIds = await teacherClassIds(teacherId);
  const enrollments = await prisma.classEnrollment.findMany({
    where: { classId: { in: classIds }, status: 'ACTIVE' },
    select: { studentId: true },
  });
  return [...new Set(enrollments.map((enrollment) => enrollment.studentId))];
}

export async function assertTeacherAssignment(
  teacherId: string,
  classId: string,
  subjectId?: string,
) {
  const assignment = await prisma.teacherAssignment.findFirst({
    where: { teacherId, classId, ...(subjectId ? { subjectId } : {}) },
  });
  if (!assignment) {
    throw new AppError(403, 'You are not assigned to this class or subject.', 'FORBIDDEN');
  }
  return assignment;
}

/** Confirms the caller may read attendance/report data for a class. */
export async function assertClassAccess(user: AuthUser, classId: string) {
  if (user.role === 'ADMIN') return;
  if (user.role === 'TEACHER' && user.teacherId) {
    const assignment = await prisma.teacherAssignment.findFirst({
      where: { teacherId: user.teacherId, classId },
    });
    if (assignment) return;
    throw new AppError(403, 'You are not assigned to this class.', 'FORBIDDEN');
  }
  if (user.role === 'STUDENT' && user.studentId) {
    const enrollment = await prisma.classEnrollment.findFirst({
      where: { studentId: user.studentId, classId },
    });
    if (enrollment) return;
    throw new AppError(403, 'You are not enrolled in this class.', 'FORBIDDEN');
  }
  throw new AppError(403, 'You do not have permission to view this class.', 'FORBIDDEN');
}

/** Confirms the caller may read a student's records. */
export async function assertStudentAccess(user: AuthUser, studentId: string) {
  if (user.role === 'ADMIN') return;
  if (user.role === 'STUDENT') {
    if (user.studentId === studentId) return;
    throw new AppError(403, 'Students can only view their own attendance.', 'FORBIDDEN');
  }
  if (user.role === 'TEACHER' && user.teacherId) {
    const studentIds = await teacherStudentIds(user.teacherId);
    if (studentIds.includes(studentId)) return;
    throw new AppError(403, 'This student is not enrolled in your classes.', 'FORBIDDEN');
  }
  throw new AppError(403, 'You do not have permission to view this student.', 'FORBIDDEN');
}
