import bcrypt from 'bcryptjs';
import { prisma } from '../src/lib/prisma';

const PASSWORD = 'Password123!';
const BASE = 'https://attendease.test';

function at(dayOffset: number, hour = 8, minute = 0): Date {
  const now = new Date();
  const date = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + dayOffset, hour, minute, 0, 0),
  );
  return date;
}

async function main() {
  console.log('Clearing existing data...');
  await prisma.revokedToken.deleteMany();
  await prisma.passwordResetToken.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.attendanceRecord.deleteMany();
  await prisma.classSession.deleteMany();
  await prisma.teacherAssignment.deleteMany();
  await prisma.classEnrollment.deleteMany();
  await prisma.class.deleteMany();
  await prisma.subject.deleteMany();
  await prisma.academicYear.deleteMany();
  await prisma.student.deleteMany();
  await prisma.teacher.deleteMany();
  await prisma.user.deleteMany();
  await prisma.settings.deleteMany();

  const passwordHash = await bcrypt.hash(PASSWORD, 10);

  await prisma.settings.create({
    data: {
      id: 'institution',
      institutionName: 'AttendEase Academy',
      threshold: 75,
      lateCountsPresent: true,
      excludeExcused: true,
      timezone: 'UTC',
    },
  });

  const adminUser = await prisma.user.create({
    data: {
      email: 'admin@attendease.test',
      fullName: 'Grace Administrator',
      role: 'ADMIN',
      passwordHash,
    },
  });

  const teacherSeeds = [
    { fullName: 'Eric Niyonsaba', email: 'teacher@attendease.test', staffNumber: 'TCH-001', phone: '+250 788 100 001' },
    { fullName: 'Sarah Mutesi', email: 'sarah@attendease.test', staffNumber: 'TCH-002', phone: '+250 788 100 002' },
  ];
  const teachers = [];
  for (const seed of teacherSeeds) {
    const user = await prisma.user.create({
      data: {
        email: seed.email,
        fullName: seed.fullName,
        role: 'TEACHER',
        passwordHash,
      },
    });
    teachers.push(
      await prisma.teacher.create({
        data: {
          userId: user.id,
          staffNumber: seed.staffNumber,
          fullName: seed.fullName,
          email: seed.email,
          phone: seed.phone,
        },
      }),
    );
  }

  const studentSeeds = [
    { fullName: 'Alice Uwase', email: 'student@attendease.test', phone: '+250 788 000 001' },
    { fullName: 'Bob Mugisha', email: 'bob@attendease.test', phone: '+250 788 000 002' },
    { fullName: 'Chidi Okonkwo', email: 'chidi@attendease.test', phone: '+250 788 000 003' },
    { fullName: 'Diane Keza', email: 'diane@attendease.test', phone: '+250 788 000 004' },
    { fullName: 'Emmanuel Habimana', email: 'emmanuel@attendease.test', phone: '+250 788 000 005' },
    { fullName: 'Fatima Nkusi', email: 'fatima@attendease.test', phone: '+250 788 000 006' },
  ];
  const students = [];
  for (const [index, seed] of studentSeeds.entries()) {
    const user = await prisma.user.create({
      data: {
        email: seed.email,
        fullName: seed.fullName,
        role: 'STUDENT',
        passwordHash,
      },
    });
    students.push(
      await prisma.student.create({
        data: {
          userId: user.id,
          studentNumber: `STU-${String(index + 1).padStart(3, '0')}`,
          fullName: seed.fullName,
          email: seed.email,
          phone: seed.phone,
          enrollmentDate: new Date('2025-09-01T00:00:00.000Z'),
        },
      }),
    );
  }

  const academicYear = await prisma.academicYear.create({
    data: {
      name: '2025/2026',
      startDate: new Date('2025-09-01T00:00:00.000Z'),
      endDate: new Date('2026-06-30T00:00:00.000Z'),
      isActive: true,
    },
  });

  const subjects = await Promise.all(
    [
      { code: 'CS101', name: 'Introduction to Programming', description: 'Algorithms and structured programming.' },
      { code: 'MATH201', name: 'Linear Algebra', description: 'Vectors, matrices and linear systems.' },
      { code: 'ENG110', name: 'Communication Skills', description: 'Academic and professional writing.' },
    ].map((subject) => prisma.subject.create({ data: subject })),
  );

  const csClass = await prisma.class.create({
    data: { name: 'Computer Science Year 2', academicYearId: academicYear.id },
  });
  const itClass = await prisma.class.create({
    data: { name: 'Information Technology Year 1', academicYearId: academicYear.id },
  });

  const csStudents = students.slice(0, 4);
  const itStudents = students.slice(4);

  for (const student of [...csStudents, ...itStudents]) {
    await prisma.classEnrollment.create({
      data: {
        studentId: student.id,
        classId: csStudents.includes(student) ? csClass.id : itClass.id,
        startDate: new Date('2025-09-01T00:00:00.000Z'),
      },
    });
  }

  const [eric, sarah] = teachers;
  const [cs101, math201, eng110] = subjects;

  await prisma.teacherAssignment.createMany({
    data: [
      { teacherId: eric.id, classId: csClass.id, subjectId: cs101.id },
      { teacherId: eric.id, classId: csClass.id, subjectId: math201.id },
      { teacherId: sarah.id, classId: itClass.id, subjectId: eng110.id },
      { teacherId: sarah.id, classId: itClass.id, subjectId: cs101.id },
    ],
  });

  const csSessionDays = [-21, -19, -17, -15, -13, -11, -9, -7, -5, -3, -1];
  const itSessionDays = [-10, -8, -6, -4, -2];

  let recordedSessions = 0;

  const createSessionWithAttendance = async (options: {
    classId: string;
    subjectId: string;
    teacher: { id: string; fullName: string; userId: string };
    startsAt: Date;
    classStudents: { id: string; userId: string; fullName: string }[];
    sessionIndex: number;
    demoStudentId?: string;
    strugglingStudentId?: string;
  }) => {
    const session = await prisma.classSession.create({
      data: {
        classId: options.classId,
        subjectId: options.subjectId,
        teacherId: options.teacher.id,
        startsAt: options.startsAt,
        endsAt: new Date(options.startsAt.getTime() + 90 * 60 * 1000),
        status: 'SUBMITTED',
        submittedAt: options.startsAt,
      },
      include: { class: true, subject: true },
    });

    const records = options.classStudents.map((student, index) => {
      const n = options.sessionIndex + index;
      let status = 'PRESENT';
      if (options.demoStudentId === student.id) {
        // The demo student has healthy attendance: one absence, one late, one excused.
        if (options.sessionIndex === 3) status = 'ABSENT';
        else if (options.sessionIndex === 7) status = 'LATE';
        else if (options.sessionIndex === 10) status = 'EXCUSED';
      } else if (options.strugglingStudentId === student.id) {
        // A student whose attendance is below the threshold, for the reports demo.
        if (options.sessionIndex % 3 === 0) status = 'ABSENT';
      } else if (n % 7 === 0) {
        status = 'ABSENT';
      } else if (n % 11 === 0) {
        status = 'LATE';
      } else if (n % 13 === 0) {
        status = 'EXCUSED';
      }
      return {
        sessionId: session.id,
        studentId: student.id,
        status,
        recordedById: options.teacher.userId,
        remarks: status === 'EXCUSED' ? 'Approved absence (medical).' : null,
      };
    });

    await prisma.attendanceRecord.createMany({ data: records });
    await prisma.notification.createMany({
      data: options.classStudents.slice(0, 2).map((student) => ({
        userId: student.userId,
        type: 'ATTENDANCE' as const,
        title: 'Attendance recorded',
        message: `Your attendance for ${session.subject.name} on ${session.startsAt
          .toISOString()
          .slice(0, 10)} has been recorded.`,
        createdAt: options.startsAt,
      })),
    });
    await prisma.auditLog.create({
      data: {
        actorUserId: options.teacher.userId,
        action: 'ATTENDANCE_SUBMITTED',
        entityType: 'ClassSession',
        entityId: session.id,
        metadata: JSON.stringify({ classId: options.classId, subjectId: options.subjectId, records: records.length }),
        createdAt: options.startsAt,
      },
    });
    recordedSessions += 1;
  };

  for (const [index, day] of csSessionDays.entries()) {
    await createSessionWithAttendance({
      classId: csClass.id,
      subjectId: index % 2 === 0 ? cs101.id : math201.id,
      teacher: eric,
      startsAt: at(day, 8),
      classStudents: csStudents,
      sessionIndex: index,
      demoStudentId: csStudents[0].id,
      strugglingStudentId: csStudents[3].id,
    });
  }

  for (const [index, day] of itSessionDays.entries()) {
    await createSessionWithAttendance({
      classId: itClass.id,
      subjectId: index % 2 === 0 ? eng110.id : cs101.id,
      teacher: sarah,
      startsAt: at(day, 10),
      classStudents: itStudents,
      sessionIndex: index,
      strugglingStudentId: itStudents[0].id,
    });
  }

  // Sessions that still need attendance, one of them earlier today.
  const pendingCs = await prisma.classSession.create({
    data: {
      classId: csClass.id,
      subjectId: cs101.id,
      teacherId: eric.id,
      startsAt: at(0, 8),
      endsAt: at(0, 9, 30),
      status: 'SCHEDULED',
    },
  });
  const pendingIt = await prisma.classSession.create({
    data: {
      classId: itClass.id,
      subjectId: eng110.id,
      teacherId: sarah.id,
      startsAt: at(1, 10),
      endsAt: at(1, 11, 30),
      status: 'SCHEDULED',
    },
  });

  await prisma.notification.create({
    data: {
      userId: adminUser.id,
      type: 'INFO',
      title: 'Welcome to AttendEase',
      message: 'Sample data is ready. Review class reports to spot students below the 75% threshold.',
    },
  });
  await prisma.notification.create({
    data: {
      userId: students[4].userId,
      type: 'ALERT',
      title: 'Attendance below threshold',
      message: 'Your attendance is below the required 75%. Please speak with your class teacher.',
    },
  });

  console.log('Seed complete.');
  console.log(`  Admin:   admin@attendease.test / ${PASSWORD}`);
  console.log(`  Teacher: teacher@attendease.test / ${PASSWORD}`);
  console.log(`  Student: student@attendease.test / ${PASSWORD}`);
  console.log(
    `  ${students.length} students, ${teachers.length} teachers, 2 classes, ${recordedSessions} recorded sessions, 2 pending sessions (${pendingCs.id}, ${pendingIt.id})`,
  );
  console.log(`  Base URL used for sample emails: ${BASE}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
