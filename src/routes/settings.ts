import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, requireRole } from '../middleware/auth';
import { asyncHandler } from '../middleware/error';
import { validate } from '../middleware/validate';
import { recordAudit } from '../services/audit';
import { getSettings } from '../services/attendance';
import { updateSettingsSchema } from '../validators/schemas';

const router = Router();
router.use(authenticate);

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json({ settings: await getSettings() });
  }),
);

router.patch(
  '/',
  requireRole('ADMIN'),
  validate(updateSettingsSchema),
  asyncHandler(async (req, res) => {
    await getSettings();
    const settings = await prisma.settings.update({
      where: { id: 'institution' },
      data: req.body,
    });
    await recordAudit({
      actorUserId: req.user!.id,
      action: 'SETTINGS_UPDATED',
      entityType: 'Settings',
      entityId: settings.id,
      metadata: req.body,
    });
    res.json({ settings });
  }),
);

export default router;
