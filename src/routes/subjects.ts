import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { createSubjectSchema } from '../validators/schemas';

const router = Router();
router.use(authenticate);

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const subjects = await prisma.subject.findMany({ orderBy: { name: 'asc' } });
    res.json({ data: subjects });
  }),
);

router.post(
  '/',
  requireRole('ADMIN'),
  validate(createSubjectSchema),
  asyncHandler(async (req, res) => {
    const { code, name, description } = req.body;
    const subject = await prisma.subject.create({
      data: { code: code.toUpperCase(), name, description: description ?? null },
    });
    res.status(201).json({ subject });
  }),
);

export default router;
