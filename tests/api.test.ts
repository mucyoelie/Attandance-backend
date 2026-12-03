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
  teacherId: string;
  studentToken: string;
  studentId: string;
  academicYearId: string;
  classId: string;
  otherClassId: string;
  sessionId: string;
} = {
  adminToken: '',
  teacherToken: '',
  teacherId: '',
  studentToken: '',
  studentId: '',
  academicYearId: '',
  classId: '',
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
  state.teacherId = teacher.id;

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
  state.academicYearId = year.id;
  const subject = await prisma.subject.create({
    data: { code: 'CS101', name: 'Introduction to Programming' },
  });
  const classRecord = await prisma.class.create({
    data: { name: 'Test Class', academicYearId: year.id },
  });
  state.classId = classRecord.id;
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
  it('lets admins deactivate and reactivate students without removing enrollment history', async () => {
    try {
      const deactivated = await request(app)
        .patch(`/api/students/${state.studentId}`)
        .set('Authorization', `Bearer ${state.adminToken}`)
        .send({ status: 'INACTIVE' });
      expect(deactivated.status).toBe(200);
      expect(deactivated.body.student.status).toBe('INACTIVE');

      const student = await prisma.student.findUnique({
        where: { id: state.studentId },
        include: { user: true },
      });
      expect(student?.user.status).toBe('INACTIVE');
      expect(
        await prisma.classEnrollment.count({ where: { studentId: state.studentId } }),
      ).toBeGreaterThan(0);
    } finally {
      await request(app)
        .patch(`/api/students/${state.studentId}`)
        .set('Authorization', `Bearer ${state.adminToken}`)
        .send({ status: 'ACTIVE' });
    }
  });

  it('lets admins deactivate and reactivate teachers while retaining assignments', async () => {
    try {
      const deactivated = await request(app)
        .patch(`/api/teachers/${state.teacherId}`)
        .set('Authorization', `Bearer ${state.adminToken}`)
        .send({ status: 'INACTIVE' });
      expect(deactivated.status).toBe(200);
      expect(deactivated.body.teacher.status).toBe('INACTIVE');

      const teacher = await prisma.teacher.findUnique({
        where: { id: state.teacherId },
        include: { user: true },
      });
      expect(teacher?.user.status).toBe('INACTIVE');
      expect(
        await prisma.teacherAssignment.count({ where: { teacherId: state.teacherId } }),
      ).toBeGreaterThan(0);
    } finally {
      await request(app)
        .patch(`/api/teachers/${state.teacherId}`)
        .set('Authorization', `Bearer ${state.adminToken}`)
        .send({ status: 'ACTIVE' });
    }
  });

  it('lists public student registration options', async () => {
    const response = await request(app).get('/api/auth/registration-options');

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: state.academicYearId,
          classes: expect.arrayContaining([
            expect.objectContaining({ id: state.classId, name: 'Test Class' }),
          ]),
        }),
      ]),
    );
  });

  it('requires students to select an academic year and class', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        fullName: 'Missing Enrollment',
        email: 'missing.enrollment@test.local',
        password: PASSWORD,
        role: 'STUDENT',
      });

    expect(response.status).toBe(422);
  });

  it('rejects classes that do not belong to the selected academic year', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        fullName: 'Mismatched Enrollment',
        email: 'mismatched.enrollment@test.local',
        password: PASSWORD,
        role: 'STUDENT',
        academicYearId: 'another-year',
        classId: state.classId,
      });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('INVALID_ENROLLMENT');
  });

  it('registers student accounts and signs them in', async () => {
    try {
      const response = await request(app)
        .post('/api/auth/register')
        .send({
          fullName: 'New Student',
          email: 'new.student@test.local',
          password: PASSWORD,
          role: 'STUDENT',
          academicYearId: state.academicYearId,
          classId: state.classId,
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
      if (!student) throw new Error('Registered student record was not created.');
      const enrollment = await prisma.classEnrollment.findUnique({
        where: {
          studentId_classId: {
            studentId: student.id,
            classId: state.classId,
          },
        },
      });
      expect(enrollment?.status).toBe('ACTIVE');

      const profile = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${response.body.token}`);
      expect(profile.status).toBe(200);
      expect(profile.body.user.studentId).toBe(student?.id);
    } finally {
      const student = await prisma.student.findFirst({
        where: { email: 'new.student@test.local' },
        select: { id: true },
      });
      if (student) {
        await prisma.classEnrollment.deleteMany({ where: { studentId: student.id } });
      }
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
        academicYearId: state.academicYearId,
        classId: state.classId,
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
  it('prevents teachers from submitting attendance for an unassigned class', async () => {
    const original = await prisma.classSession.findUniqueOrThrow({
      where: { id: state.sessionId },
    });
    const unassignedSession = await prisma.classSession.create({
      data: {
        classId: state.otherClassId,
        subjectId: original.subjectId,
        teacherId: original.teacherId,
        startsAt: new Date('2026-01-13T08:00:00.000Z'),
        endsAt: new Date('2026-01-13T09:30:00.000Z'),
      },
    });

    const response = await request(app)
      .post('/api/attendance')
      .set('Authorization', `Bearer ${state.teacherToken}`)
      .send({
        sessionId: unassignedSession.id,
        records: [{ studentId: state.studentId, status: 'PRESENT' }],
      });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects a report until every enrolled student is marked', async () => {
    const response = await request(app)
      .post('/api/attendance')
      .set('Authorization', `Bearer ${state.teacherToken}`)
      .send({
        sessionId: state.sessionId,
        records: [{ studentId: state.studentId, status: 'PRESENT' }],
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('INCOMPLETE_ROSTER');
  });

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

    const submittedSession = await prisma.classSession.findUniqueOrThrow({
      where: { id: state.sessionId },
    });
    expect(submittedSession.status).toBe('SUBMITTED');
    expect(submittedSession.approvalStatus).toBe('PENDING_APPROVAL');

    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: 'admin@test.local' },
    });
    const adminNotification = await prisma.notification.findFirst({
      where: {
        userId: admin.id,
        type: 'ATTENDANCE',
        title: 'Attendance awaiting approval',
      },
    });
    expect(adminNotification?.message).toContain('Test Class');
    expect(adminNotification?.message).toContain('2026-01-12');

    const student = await prisma.student.findUniqueOrThrow({
      where: { id: state.studentId },
      include: { user: true },
    });
    const studentNotification = await prisma.notification.findFirst({
      where: { userId: student.userId, type: 'ATTENDANCE', title: 'Attendance approved' },
    });
    expect(studentNotification).toBeNull();

    const historyBeforeApproval = await request(app)
      .get(`/api/attendance/student/${state.studentId}`)
      .set('Authorization', `Bearer ${state.studentToken}`);
    expect(historyBeforeApproval.status).toBe(200);
    expect(historyBeforeApproval.body.records).toHaveLength(0);
    expect(historyBeforeApproval.body.summary.eligibleSessions).toBe(0);

    const reportBeforeApproval = await request(app)
      .get(`/api/reports/student/${state.studentId}`)
      .set('Authorization', `Bearer ${state.studentToken}`);
    expect(reportBeforeApproval.status).toBe(200);
    expect(reportBeforeApproval.body.records).toHaveLength(0);
    expect(reportBeforeApproval.body.summary.eligibleSessions).toBe(0);

    const sessionBeforeApproval = await request(app)
      .get(`/api/sessions/${state.sessionId}`)
      .set('Authorization', `Bearer ${state.studentToken}`);
    expect(sessionBeforeApproval.status).toBe(200);
    expect(sessionBeforeApproval.body.session.myRecord).toBeNull();

    const dashboard = await request(app)
      .get('/api/dashboard')
      .set('Authorization', `Bearer ${state.adminToken}`);
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.pendingApprovals.map((session: { id: string }) => session.id))
      .toContain(state.sessionId);
  });

  it('lets only an administrator approve a report and then releases it to students', async () => {
    const denied = await request(app)
      .post(`/api/sessions/${state.sessionId}/approve`)
      .set('Authorization', `Bearer ${state.studentToken}`);
    expect(denied.status).toBe(403);

    const approved = await request(app)
      .post(`/api/sessions/${state.sessionId}/approve`)
      .set('Authorization', `Bearer ${state.adminToken}`);
    expect(approved.status).toBe(200);
    expect(approved.body.approvalStatus).toBe('APPROVED');

    const repeatedApproval = await request(app)
      .post(`/api/sessions/${state.sessionId}/approve`)
      .set('Authorization', `Bearer ${state.adminToken}`);
    expect(repeatedApproval.status).toBe(409);
    expect(repeatedApproval.body.error.code).toBe('NOT_PENDING');

    const session = await prisma.classSession.findUniqueOrThrow({
      where: { id: state.sessionId },
    });
    expect(session.approvalStatus).toBe('APPROVED');
    expect(session.approvedById).not.toBeNull();
    expect(session.approvedAt).not.toBeNull();

    const historyAfterApproval = await request(app)
      .get(`/api/attendance/student/${state.studentId}`)
      .set('Authorization', `Bearer ${state.studentToken}`);
    expect(historyAfterApproval.status).toBe(200);
    expect(historyAfterApproval.body.records).toHaveLength(1);
    expect(historyAfterApproval.body.summary.eligibleSessions).toBe(1);

    const student = await prisma.student.findUniqueOrThrow({
      where: { id: state.studentId },
      include: { user: true },
    });
    const notification = await prisma.notification.findFirst({
      where: { userId: student.userId, type: 'ATTENDANCE', title: 'Attendance approved' },
    });
    expect(notification?.message).toContain('Test Class');
    expect(notification?.message).toContain('2026-01-12');
    expect(notification?.message).toContain('present');
  });

  it('lets admins backfill a missing record on an approved session and releases it in the student portal', async () => {
    const user = await makeUser('backfill@test.local', 'STUDENT', 'Backfilled Student');
    const student = await prisma.student.create({
      data: {
        userId: user.id,
        studentNumber: 'STU-902',
        fullName: user.fullName,
        email: user.email,
        enrollmentDate: new Date('2026-01-13T00:00:00.000Z'),
      },
    });
    await prisma.classEnrollment.create({
      data: {
        studentId: student.id,
        classId: state.classId,
        startDate: new Date('2026-01-13T00:00:00.000Z'),
      },
    });

    const originalSession = await prisma.classSession.findUniqueOrThrow({
      where: { id: state.sessionId },
      select: { subjectId: true },
    });
    const scheduledSession = await prisma.classSession.create({
      data: {
        classId: state.classId,
        subjectId: originalSession.subjectId,
        teacherId: state.teacherId,
        startsAt: new Date('2026-01-13T08:00:00.000Z'),
        endsAt: new Date('2026-01-13T09:30:00.000Z'),
      },
    });
    const beforeApproval = await request(app)
      .post(`/api/sessions/${scheduledSession.id}/records`)
      .set('Authorization', `Bearer ${state.adminToken}`)
      .send({
        studentId: student.id,
        status: 'PRESENT',
        reason: 'Student enrolled after approval',
      });
    expect(beforeApproval.status).toBe(409);
    expect(beforeApproval.body.error.code).toBe('SESSION_NOT_APPROVED');

    const denied = await request(app)
      .post(`/api/sessions/${state.sessionId}/records`)
      .set('Authorization', `Bearer ${state.teacherToken}`)
      .send({
        studentId: student.id,
        status: 'PRESENT',
        reason: 'Student enrolled after approval',
      });
    expect(denied.status).toBe(403);

    const backfilled = await request(app)
      .post(`/api/sessions/${state.sessionId}/records`)
      .set('Authorization', `Bearer ${state.adminToken}`)
      .send({
        studentId: student.id,
        status: 'LATE',
        reason: 'Teacher register confirmed the late arrival',
      });
    expect(backfilled.status).toBe(201);
    expect(backfilled.body.record.status).toBe('LATE');
    expect(backfilled.body.record.recordedById).toBeTruthy();

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: user.email, password: PASSWORD });
    const history = await request(app)
      .get(`/api/attendance/student/${student.id}`)
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(history.status).toBe(200);
    expect(history.body.records).toHaveLength(1);
    expect(history.body.records[0].status).toBe('LATE');
    expect(history.body.summary.eligibleSessions).toBe(1);

    const audit = await prisma.auditLog.findFirst({
      where: {
        entityType: 'AttendanceRecord',
        entityId: backfilled.body.record.id,
        action: 'ATTENDANCE_BACKFILLED',
      },
    });
    expect(audit?.reason).toBe('Teacher register confirmed the late arrival');

    const notification = await prisma.notification.findFirst({
      where: { userId: user.id, title: 'Attendance recorded' },
    });
    expect(notification?.message).toContain('late');

    const duplicate = await request(app)
      .post(`/api/sessions/${state.sessionId}/records`)
      .set('Authorization', `Bearer ${state.adminToken}`)
      .send({
        studentId: student.id,
        status: 'PRESENT',
        reason: 'Duplicate should not be allowed',
      });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('ALREADY_RECORDED');
  });

  it('prevents a student from being marked twice in the same class on the same date', async () => {
    const original = await prisma.classSession.findUniqueOrThrow({
      where: { id: state.sessionId },
    });
    const secondSession = await prisma.classSession.create({
      data: {
        classId: original.classId,
        subjectId: original.subjectId,
        teacherId: original.teacherId,
        startsAt: new Date('2026-01-12T10:00:00.000Z'),
        endsAt: new Date('2026-01-12T11:30:00.000Z'),
      },
    });
    const roster = await prisma.classEnrollment.findMany({
      where: { classId: original.classId, status: 'ACTIVE' },
      select: { studentId: true },
    });

    const response = await request(app)
      .post('/api/attendance')
      .set('Authorization', `Bearer ${state.teacherToken}`)
      .send({
        sessionId: secondSession.id,
        records: roster.map(({ studentId }) => ({ studentId, status: 'PRESENT' })),
      });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('DAILY_ATTENDANCE_EXISTS');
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

    const student = await prisma.student.findUniqueOrThrow({
      where: { id: state.studentId },
      include: { user: true },
    });
    const notification = await prisma.notification.findFirst({
      where: { userId: student.userId, type: 'ATTENDANCE', title: 'Attendance updated' },
      orderBy: { createdAt: 'desc' },
    });
    expect(notification?.message).toContain('Test Class');
    expect(notification?.message).toContain('2026-01-12');
    expect(notification?.message).toContain('present to late');
  });
});
