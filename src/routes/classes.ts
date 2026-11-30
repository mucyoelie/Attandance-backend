import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { assertClassAccess, teacherClassIds } from '../services/access';
import { recordAudit } from '../services/audit';
import { paged, pagination } from '../utils/pagination';
import {
  assignTeacherSchema,
  createClassSchema,
  enrollStudentsSchema,
  listQuerySchema,
  updateClassSchema,
} from '../validators/schemas';

const router = Router();
router.use(authenticate);

router.get(
  '/',
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as { search?: string; page?: number; limit?: number };
    const { page, limit, skip } = pagination(query);
    const where: Record<string, unknown> = {};
    if (query.search) where.name = { contains: query.search };

    if (req.user!.role === 'TEACHER' && req.user!.teacherId) {
      where.id = { in: await teacherClassIds(req.user!.teacherId) };
    } else if (req.user!.role === 'STUDENT' && req.user!.studentId) {
      where.enrollments = { some: { studentId: req.user!.studentId } };
    }

    const [classes, total] = await Promise.all([
      prisma.class.findMany({
        where,
        include: {
          academicYear: true,
          _count: { select: { enrollments: true, sessions: true } },
        },
        orderBy: { name: 'asc' },
        skip,
        take: limit,
      }),
      prisma.class.count({ where }),
    ]);

    res.json(
      paged(
        classes.map((item) => ({
          ...item,
          studentCount: item._count.enrollments,
          sessionCount: item._count.sessions,
        })),
        total,
        page,
        limit,
      ),
    );
  }),
);

router.post(
  '/',
  requireRole('ADMIN'),
  validate(createClassSchema),
  asyncHandler(async (req, res) => {
    const { name, academicYearId } = req.body;
    const year = await prisma.academicYear.findUnique({ where: { id: academicYearId } });
    if (!year) throw new AppError(404, 'Academic year not found.', 'NOT_FOUND');

    const created = await prisma.class.create({
      data: { name, academicYearId },
      include: { academicYear: true },
    });
    await recordAudit({
      actorUserId: req.user!.id,
      action: 'CLASS_CREATED',
      entityType: 'Class',
      entityId: created.id,
      metadata: { name },
    });
    res.status(201).json({ class: created });
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    await assertClassAccess(req.user!, req.params.id);
    const classRecord = await prisma.class.findUnique({
      where: { id: req.params.id },
      include: {
        academicYear: true,
        enrollments: {
          include: { student: true },
          orderBy: { createdAt: 'asc' },
        },
        teacherAssignments: {
          include: { teacher: true, subject: true },
        },
        sessions: { orderBy: { startsAt: 'desc' }, take: 10, include: { subject: true } },
      },
    });
    if (!classRecord) throw new AppError(404, 'Class not found.', 'NOT_FOUND');

    res.json({
      class: {
        ...classRecord,
        enrollments: classRecord.enrollments.map((enrollment) => ({
          id: enrollment.id,
          status: enrollment.status,
          startDate: enrollment.startDate,
          endDate: enrollment.endDate,
          student: {
            id: enrollment.student.id,
            studentNumber: enrollment.student.studentNumber,
            fullName: enrollment.student.fullName,
            email: enrollment.student.email,
            phone: enrollment.student.phone,
            status: enrollment.student.status,
          },
        })),
        teacherAssignments: classRecord.teacherAssignments.map((assignment) => ({
          id: assignment.id,
          teacher: {
            id: assignment.teacher.id,
            fullName: assignment.teacher.fullName,
            staffNumber: assignment.teacher.staffNumber,
          },
          subject: assignment.subject,
        })),
      },
    });
  }),
);

router.patch(
  '/:id',
  requireRole('ADMIN'),
  validate(updateClassSchema),
  asyncHandler(async (req, res) => {
    const updated = await prisma.class.update({ where: { id: req.params.id }, data: req.body });
    await recordAudit({
      actorUserId: req.user!.id,
      action: 'CLASS_UPDATED',
      entityType: 'Class',
      entityId: updated.id,
      metadata: req.body,
    });
    res.json({ class: updated });
  }),
);

router.post(
  '/:id/enrollments',
  requireRole('ADMIN'),
  validate(enrollStudentsSchema),
  asyncHandler(async (req, res) => {
    const { studentIds, startDate } = req.body;
    const classId = req.params.id;

    const classRecord = await prisma.class.findUnique({ where: { id: classId } });
    if (!classRecord) throw new AppError(404, 'Class not found.', 'NOT_FOUND');

    const students = await prisma.student.findMany({ where: { id: { in: studentIds } } });
    if (students.length !== studentIds.length) {
      throw new AppError(404, 'One or more students were not found.', 'NOT_FOUND');
    }

    const enrolled = await prisma.$transaction(
      students.map((student) =>
        prisma.classEnrollment.upsert({
          where: { studentId_classId: { studentId: student.id, classId } },
          create: {
            studentId: student.id,
            classId,
            startDate: startDate ? new Date(startDate) : new Date(),
          },
          update: { status: 'ACTIVE', endDate: null },
        }),
      ),
    );

    await recordAudit({
      actorUserId: req.user!.id,
      action: 'STUDENTS_ENROLLED',
      entityType: 'Class',
      entityId: classId,
      metadata: { studentIds },
    });

    res.status(201).json({ enrolled: enrolled.length });
  }),
);

router.delete(
  '/:id/enrollments/:studentId',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const { id: classId, studentId } = req.params;
    const enrollment = await prisma.classEnrollment.findUnique({
      where: { studentId_classId: { studentId, classId } },
    });
    if (!enrollment) throw new AppError(404, 'Enrollment not found.', 'NOT_FOUND');

    await prisma.classEnrollment.update({
      where: { id: enrollment.id },
      data: { status: 'TRANSFERRED', endDate: new Date() },
    });
    await recordAudit({
      actorUserId: req.user!.id,
      action: 'STUDENT_UNENROLLED',
      entityType: 'Class',
      entityId: classId,
      metadata: { studentId },
    });
    res.json({ message: 'Student removed from the class. Historical records were kept.' });
  }),
);

router.post(
  '/:id/teachers',
  requireRole('ADMIN'),
  validate(assignTeacherSchema),
  asyncHandler(async (req, res) => {
    const classId = req.params.id;
    const { teacherId, subjectId } = req.body;

    const [classRecord, teacher, subject] = await Promise.all([
      prisma.class.findUnique({ where: { id: classId } }),
      prisma.teacher.findUnique({ where: { id: teacherId } }),
      prisma.subject.findUnique({ where: { id: subjectId } }),
    ]);
    if (!classRecord || !teacher || !subject) {
      throw new AppError(404, 'Class, teacher or subject not found.', 'NOT_FOUND');
    }

    const assignment = await prisma.teacherAssignment.upsert({
      where: {
        teacherId_classId_subjectId: { teacherId, classId, subjectId },
      },
      create: { teacherId, classId, subjectId },
      update: {},
      include: { teacher: true, subject: true },
    });

    await recordAudit({
      actorUserId: req.user!.id,
      action: 'TEACHER_ASSIGNED',
      entityType: 'Class',
      entityId: classId,
      metadata: { teacherId, subjectId },
    });

    res.status(201).json({ assignment });
  }),
);

router.delete(
  '/:id/teachers/:assignmentId',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const assignment = await prisma.teacherAssignment.findFirst({
      where: { id: req.params.assignmentId, classId: req.params.id },
    });
    if (!assignment) throw new AppError(404, 'Assignment not found.', 'NOT_FOUND');

    await prisma.teacherAssignment.delete({ where: { id: assignment.id } });
    await recordAudit({
      actorUserId: req.user!.id,
      action: 'TEACHER_UNASSIGNED',
      entityType: 'Class',
      entityId: req.params.id,
      metadata: { teacherId: assignment.teacherId, subjectId: assignment.subjectId },
    });
    res.json({ message: 'Teacher assignment removed.' });
  }),
);

export default router;
