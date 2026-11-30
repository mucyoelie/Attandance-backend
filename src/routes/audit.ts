import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { asyncHandler } from '../middleware/error';
import { paged, pagination } from '../utils/pagination';

const router = Router();
router.use(authenticate, requireRole('ADMIN'));

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = req.query as { page?: string; limit?: string; entityType?: string };
    const { page, limit, skip } = pagination({
      page: query.page ? Number(query.page) : undefined,
      limit: query.limit ? Number(query.limit) : undefined,
    });
    const where = query.entityType ? { entityType: query.entityType } : {};

    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        include: { actor: { select: { id: true, fullName: true, role: true } } },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.auditLog.count({ where }),
    ]);

    res.json(
      paged(
        logs.map((log) => ({
          ...log,
          metadata: log.metadata ? JSON.parse(log.metadata) : null,
        })),
        total,
        page,
        limit,
      ),
    );
  }),
);

export default router;
