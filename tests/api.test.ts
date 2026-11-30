import bcrypt from 'bcryptjs';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { summarise } from '../src/services/attendance';

const app = createApp();
const PASSWORD = 'Password123!';

const state: {
  adminToken: string;
  teacherToken: string;
  studentToken: string;
  studentId: string;
  otherClassId: string;
  sessionId: string;
} = {
  adminToken: '',
  teacherToken: '',
  studentToken: '',
  studentId: '',
  otherClassId: '',
  sessionId: '',
};

async function makeUser(email: string, role: 'ADMIN' | 'TEACHER' | 'STUDENT', fullName: string) {
  return prisma.user.create({
    data: { email, fullName, role, passwordHash: await bcrypt.hash(PASSWORD, 10) },
  });
}

beforeAll(async () => {
  const passwordHash = await bcrypt.hash(PASSWORD, 10);

  await makeUser('admin@test.local', 'ADMIN', 'Admin Test');
  const teacherUser = await makeUser('teacher@test.local', 'TEACHER', 'Teacher Test');
  const studentUser = await prisma.user.create({
    data: {
      email: 'student@test.local',
      fullName: 'Student Test',
      role: 'STUDENT',
      passwordHash,
    },
  });
  const otherUser = await prisma.user.create({
    data: {
      email: 'other@test.local',
      fullName: 'Other Student',
      role: 'STUDENT',
      passwordHash,
    },
  });

  const teacher = await prisma.teacher.create({
    data: {
      userId: teacherUser.id,
      staffNumber: 'TCH-900',
      fullName: 'Teacher Test',
      email: teacherUser.email,
    },
  });

  const student = await prisma.student.create({
    data: {
      userId: studentUser.id,
      studentNumber: 'STU-900',
      fullName: 'Student Test',
      email: studentUser.email,
      enrollmentDate: new Date('2025-09-01T00:00:00.000Z'),
    },
  });
  const otherStudent = await prisma.student.create({
    data: {
      userId: otherUser.id,
      studentNumber: 'STU-901',
      fullName: 'Other Student',
      email: otherUser.email,
      enrollmentDate: new Date('2025-09-01T00:00:00.000Z'),
    },
  });
  state.studentId = student.id;

  const year = await prisma.academicYear.create({
    data: {
      name: '2025/2026',
      startDate: new Date('2025-09-01T00:00:00.000Z'),
      endDate: new Date('2026-06-30T00:00:00.000Z'),
      isActive: true,
    },
  });
  const subject = await prisma.subject.create({
    data: { code: 'CS101', name: 'Introduction to Programming' },
  });
  const classRecord = await prisma.class.create({
    data: { name: 'Test Class', academicYearId: year.id },
  });
  const otherClass = await prisma.class.create({
    data: { name: 'Unassigned Class', academicYearId: year.id },
  });
  state.otherClassId = otherClass.id;

  await prisma.classEnrollment.createMany({
    data: [
      { studentId: student.id, classId: classRecord.id, startDate: new Date() },
      { studentId: otherStudent.id, classId: classRecord.id, startDate: new Date() },
    ],
  });
  await prisma.teacherAssignment.create({
    data: { teacherId: teacher.id, classId: classRecord.id, subjectId: subject.id },
  });

  const session = await prisma.classSession.create({
    data: {
      classId: classRecord.id,
      subjectId: subject.id,
      teacherId: teacher.id,
      startsAt: new Date('2026-01-12T08:00:00.000Z'),
      endsAt: new Date('2026-01-12T09:30:00.000Z'),
    },
  });
  state.sessionId = session.id;

  const adminLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: 'admin@test.local', password: PASSWORD });
  state.adminToken = adminLogin.body.token;

  const teacherLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: 'teacher@test.local', password: PASSWORD });
  state.teacherToken = teacherLogin.body.token;

  const studentLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: 'student@test.local', password: PASSWORD });
  state.studentToken = studentLogin.body.token;
});

describe('attendance policy', () => {
  it('applies late and excused rules consistently', () => {
    const records = [
      { status: 'PRESENT' },
      { status: 'LATE' },
      { status: 'EXCUSED' },
      { status: 'ABSENT' },
    ];
    const policy = { threshold: 75, lateCountsPresent: true, excludeExcused: true };
    const summary = summarise(records, policy);

    expect(summary.attendedSessions).toBe(2);
    expect(summary.countedSessions).toBe(3);
    expect(summary.percentage).toBe(66.7);

    const strict = summarise(records, { ...policy, lateCountsPresent: false, excludeExcused: false });
    expect(strict.countedSessions).toBe(4);
    expect(strict.percentage).toBe(25);
  });
});

describe('authentication and authorization', () => {
  it('registers student accounts and signs them in', async () => {
    try {
      const response = await request(app)
        .post('/api/auth/register')
        .send({
          fullName: 'New Student',
          email: 'new.student@test.local',
          password: PASSWORD,
          role: 'STUDENT',
        });

      expect(response.status).toBe(201);
      expect(response.body.user.role).toBe('STUDENT');
      expect(response.body.user.studentNumber).toMatch(/^STU-\d{3}$/);
      expect(response.body.token).toBeTruthy();

      const student = await prisma.student.findUnique({
        where: { studentNumber: response.body.user.studentNumber },
        include: { user: true },
      });
      expect(student?.email).toBe('new.student@test.local');
      expect(student?.user.role).toBe('STUDENT');

      const profile = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${response.body.token}`);
      expect(profile.status).toBe(200);
      expect(profile.body.user.studentId).toBe(student?.id);
    } finally {
      await prisma.user.deleteMany({ where: { email: 'new.student@test.local' } });
    }
  });

  it('registers teacher accounts with generated staff numbers', async () => {
    try {
      const response = await request(app)
        .post('/api/auth/register')
        .send({
          fullName: 'New Teacher',
          email: 'new.teacher@test.local',
          password: PASSWORD,
          role: 'TEACHER',
        });

      expect(response.status).toBe(201);
      expect(response.body.user.role).toBe('TEACHER');
      expect(response.body.user.staffNumber).toMatch(/^TCH-\d{3}$/);
      expect(response.body.user.teacherId).toBeTruthy();

      const teacher = await prisma.teacher.findUnique({
        where: { staffNumber: response.body.user.staffNumber },
        include: { user: true },
      });
      expect(teacher?.email).toBe('new.teacher@test.local');
      expect(teacher?.user.role).toBe('TEACHER');

      const profile = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${response.body.token}`);
      expect(profile.status).toBe(200);
      expect(profile.body.user.teacherId).toBe(teacher?.id);
    } finally {
      await prisma.user.deleteMany({ where: { email: 'new.teacher@test.local' } });
    }
  });

  it('does not allow public administrator registration', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        fullName: 'Admin Attempt',
        email: 'public.admin@test.local',
        password: PASSWORD,
        role: 'ADMIN',
      });
    expect(response.status).toBe(422);
  });

  it('rejects duplicate email addresses during registration', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        fullName: 'Duplicate User',
        email: 'student@test.local',
        password: PASSWORD,
        role: 'STUDENT',
      });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('DUPLICATE');
  });

  it('rejects an incorrect password', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@test.local', password: 'wrong-password' });
    expect(response.status).toBe(401);
  });

  it('requires authentication for protected endpoints', async () => {
    const response = await request(app).get('/api/students');
    expect(response.status).toBe(401);
  });

  it('prevents a student from reading another student record', async () => {
    const other = await prisma.student.findUnique({ where: { studentNumber: 'STU-901' } });
    const response = await request(app)
      .get(`/api/attendance/student/${other!.id}`)
      .set('Authorization', `Bearer ${state.studentToken}`);
    expect(response.status).toBe(403);
  });

  it('prevents a teacher from reporting on an unassigned class', async () => {
    const response = await request(app)
      .get(`/api/reports/class/${state.otherClassId}`)
      .set('Authorization', `Bearer ${state.teacherToken}`);
    expect(response.status).toBe(403);
  });
});

describe('attendance submission', () => {
  it('submits attendance once and rejects duplicates', async () => {
    const roster = await prisma.student.findMany({ select: { id: true } });
    const records = roster.map((student) => ({
      studentId: student.id,
      status: student.id === state.studentId ? 'PRESENT' : 'ABSENT',
    }));

    const submit = await request(app)
      .post('/api/attendance')
      .set('Authorization', `Bearer ${state.teacherToken}`)
      .send({ sessionId: state.sessionId, records });
    expect(submit.status).toBe(201);

    const duplicate = await request(app)
      .post('/api/attendance')
      .set('Authorization', `Bearer ${state.teacherToken}`)
      .send({ sessionId: state.sessionId, records });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('ALREADY_SUBMITTED');

    const stored = await prisma.attendanceRecord.count({ where: { sessionId: state.sessionId } });
    expect(stored).toBe(roster.length);
  });

  it('computes the student percentage from the stored records', async () => {
    const response = await request(app)
      .get('/api/reports/student/' + state.studentId)
      .set('Authorization', `Bearer ${state.studentToken}`);

    expect(response.status).toBe(200);
    expect(response.body.summary.percentage).toBe(100);
    expect(response.body.summary.present).toBe(1);
    expect(response.body.records).toHaveLength(1);
  });

  it('records a correction with a reason and audit entry', async () => {
    const record = await prisma.attendanceRecord.findFirst({
      where: { sessionId: state.sessionId, studentId: state.studentId },
    });

    const response = await request(app)
      .patch(`/api/attendance/${record!.id}`)
      .set('Authorization', `Bearer ${state.teacherToken}`)
      .send({ status: 'LATE', reason: 'Student arrived during the lesson' });

    expect(response.status).toBe(200);
    expect(response.body.record.status).toBe('LATE');
    expect(response.body.record.originalStatus).toBe('PRESENT');

    const audit = await prisma.auditLog.findFirst({
      where: { entityType: 'AttendanceRecord', entityId: record!.id, action: 'ATTENDANCE_CORRECTED' },
    });
    expect(audit?.reason).toBe('Student arrived during the lesson');
  });
});
