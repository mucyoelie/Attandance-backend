import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { createAcademicYearSchema } from '../validators/schemas';

const router = Router();
router.use(authenticate);

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const years = await prisma.academicYear.findMany({
      include: { _count: { select: { classes: true } } },
      orderBy: { startDate: 'desc' },
    });
    res.json({ data: years });
  }),
);

router.post(
  '/',
  requireRole('ADMIN'),
  validate(createAcademicYearSchema),
  asyncHandler(async (req, res) => {
    const { name, startDate, endDate, isActive } = req.body;
    const year = await prisma.$transaction(async (tx) => {
      if (isActive) {
        await tx.academicYear.updateMany({ data: { isActive: false } });
      }
      return tx.academicYear.create({
        data: {
          name,
          startDate: new Date(startDate),
          endDate: new Date(endDate),
          isActive: Boolean(isActive),
        },
      });
    });
    res.status(201).json({ academicYear: year });
  }),
);

export default router;
