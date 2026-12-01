import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import jwt, { SignOptions } from 'jsonwebtoken';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { recordAudit } from '../services/audit';
import { nextStaffNumber, nextStudentNumber } from '../utils/ids';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from '../validators/schemas';

const router = Router();

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

router.get(
  '/registration-options',
  asyncHandler(async (_req, res) => {
    const years = await prisma.academicYear.findMany({
      where: { classes: { some: { status: 'ACTIVE' } } },
      select: {
        id: true,
        name: true,
        isActive: true,
        classes: {
          where: { status: 'ACTIVE' },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        },
      },
      orderBy: [{ isActive: 'desc' }, { startDate: 'desc' }],
    });
    res.json({ data: years });
  }),
);

const publicUser = (user: {
  id: string;
  email: string;
  fullName: string;
  role: string;
  status: string;
  student?: { id: string; studentNumber: string } | null;
  teacher?: { id: string; staffNumber: string } | null;
}) => ({
  id: user.id,
  email: user.email,
  fullName: user.fullName,
  role: user.role,
  status: user.status,
  studentId: user.student?.id ?? null,
  studentNumber: user.student?.studentNumber ?? null,
  teacherId: user.teacher?.id ?? null,
  staffNumber: user.teacher?.staffNumber ?? null,
});

router.post(
  '/login',
  validate(loginSchema),
  asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    const user = await prisma.user.findUnique({
      where: { email },
      include: {
        student: { select: { id: true, studentNumber: true } },
        teacher: { select: { id: true, staffNumber: true } },
      },
    });

    const invalid = new AppError(401, 'Incorrect email or password.', 'INVALID_CREDENTIALS');
    if (!user) throw invalid;
    const matches = await bcrypt.compare(password, user.passwordHash);
    if (!matches) throw invalid;
    if (user.status !== 'ACTIVE') {
      throw new AppError(403, 'This account has been deactivated.', 'ACCOUNT_INACTIVE');
    }

    const tokenId = crypto.randomUUID();
    const token = jwt.sign({ sub: user.id, role: user.role, jti: tokenId }, env.jwtSecret, {
      expiresIn: env.jwtExpiresIn as SignOptions['expiresIn'],
    });

    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

    res.json({ token, user: publicUser(user) });
  }),
);

router.post(
  '/register',
  validate(registerSchema),
  asyncHandler(async (req, res) => {
    const { fullName, email, password, role, academicYearId, classId } = req.body;
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) throw new AppError(409, 'A user with that email already exists.', 'DUPLICATE');

    const accountNumber = role === 'STUDENT' ? await nextStudentNumber() : await nextStaffNumber();
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.$transaction(async (tx) => {
      if (role === 'STUDENT') {
        if (!academicYearId || !classId) {
          throw new AppError(422, 'Academic year and class are required.', 'INVALID_ENROLLMENT');
        }
        const classRecord = await tx.class.findFirst({
          where: { id: classId, academicYearId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (!classRecord) {
          throw new AppError(
            422,
            'Choose an active class in the selected academic year.',
            'INVALID_ENROLLMENT',
          );
        }
      }

      const createdUser = await tx.user.create({
        data: { email, fullName, role, passwordHash },
      });
      if (role === 'STUDENT') {
        const student = await tx.student.create({
          data: {
            userId: createdUser.id,
            studentNumber: accountNumber,
            fullName,
            email,
            enrollmentDate: new Date(),
          },
        });
        await tx.classEnrollment.create({
          data: { studentId: student.id, classId, startDate: new Date() },
        });
        return { ...createdUser, student, teacher: null };
      }

      const teacher = await tx.teacher.create({
        data: {
          userId: createdUser.id,
          staffNumber: accountNumber,
          fullName,
          email,
        },
      });
      return { ...createdUser, student: null, teacher };
    });

    const tokenId = crypto.randomUUID();
    const token = jwt.sign({ sub: user.id, role: user.role, jti: tokenId }, env.jwtSecret, {
      expiresIn: env.jwtExpiresIn as SignOptions['expiresIn'],
    });

    res.status(201).json({ token, user: publicUser(user) });
  }),
);

router.post(
  '/logout',
  authenticate,
  asyncHandler(async (req, res) => {
    const token = (req.headers.authorization ?? '').split(' ')[1];
    const decoded = token ? jwt.decode(token) : null;
    if (req.tokenId && decoded && typeof decoded === 'object' && decoded.exp) {
      await prisma.revokedToken.upsert({
        where: { jti: req.tokenId },
        create: { jti: req.tokenId, expiresAt: new Date(decoded.exp * 1000) },
        update: {},
      });
    }
    res.json({ message: 'Signed out.' });
  }),
);

router.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: {
        student: true,
        teacher: true,
      },
    });
    if (!user) throw new AppError(404, 'User not found.', 'NOT_FOUND');
    const settings = await prisma.settings.findUnique({ where: { id: 'institution' } });
    res.json({
      user: {
        ...publicUser(user),
        phone: user.student?.phone ?? user.teacher?.phone ?? null,
        enrollmentDate: user.student?.enrollmentDate ?? null,
      },
      settings,
    });
  }),
);

router.post(
  '/forgot-password',
  validate(forgotPasswordSchema),
  asyncHandler(async (req, res) => {
    const { email } = req.body;
    const user = await prisma.user.findUnique({ where: { email } });
    const generic = {
      message: 'If that email is registered, a password reset link has been created.',
    };

    if (!user) {
      res.json(generic);
      return;
    }

    const token = crypto.randomBytes(32).toString('hex');
    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    await recordAudit({
      actorUserId: user.id,
      action: 'PASSWORD_RESET_REQUESTED',
      entityType: 'User',
      entityId: user.id,
    });

    // Email delivery is outside the MVP; in development the token is returned so
    // the reset flow can be completed end to end.
    res.json(env.exposeResetToken ? { ...generic, resetToken: token } : generic);
  }),
);

router.post(
  '/reset-password',
  validate(resetPasswordSchema),
  asyncHandler(async (req, res) => {
    const { token, password } = req.body;
    const record = await prisma.passwordResetToken.findUnique({
      where: { tokenHash: hashToken(token) },
    });

    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new AppError(400, 'This reset link is invalid or has expired.', 'INVALID_RESET_TOKEN');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    await prisma.$transaction([
      prisma.user.update({ where: { id: record.userId }, data: { passwordHash } }),
      prisma.passwordResetToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      }),
    ]);

    await recordAudit({
      actorUserId: record.userId,
      action: 'PASSWORD_RESET',
      entityType: 'User',
      entityId: record.userId,
    });

    res.json({ message: 'Password updated. You can now sign in.' });
  }),
);

router.post(
  '/change-password',
  authenticate,
  requireRole('ADMIN', 'TEACHER', 'STUDENT'),
  validate(changePasswordSchema),
  asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = req.body;
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user) throw new AppError(404, 'User not found.', 'NOT_FOUND');

    const matches = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!matches) throw new AppError(400, 'Current password is incorrect.', 'INVALID_PASSWORD');

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await bcrypt.hash(newPassword, 10) },
    });
    await recordAudit({
      actorUserId: user.id,
      action: 'PASSWORD_CHANGED',
      entityType: 'User',
      entityId: user.id,
    });

    res.json({ message: 'Password changed.' });
  }),
);

export default router;
