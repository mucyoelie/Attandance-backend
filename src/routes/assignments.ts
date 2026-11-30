import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { asyncHandler } from '../middleware/error';

const router = Router();
router.use(authenticate, requireRole('ADMIN', 'TEACHER'));

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const assignments = await prisma.teacherAssignment.findMany({
      where:
        req.user!.role === 'TEACHER' && req.user!.teacherId
          ? { teacherId: req.user!.teacherId }
          : {},
      include: {
        class: { select: { id: true, name: true } },
        subject: { select: { id: true, code: true, name: true } },
        teacher: { select: { id: true, fullName: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ data: assignments });
  }),
);

export default router;
