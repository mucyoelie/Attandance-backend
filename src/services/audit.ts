import { prisma } from '../lib/prisma';

interface AuditInput {
  actorUserId: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordAudit(input: AuditInput) {
  await prisma.auditLog.create({
    data: {
      actorUserId: input.actorUserId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      reason: input.reason ?? null,
      metadata: input.metadata ? JSON.stringify(input.metadata) : null,
    },
  });
}

export async function notify(input: {
  userId: string;
  type?: 'ATTENDANCE' | 'ALERT' | 'INFO';
  title: string;
  message: string;
}) {
  await prisma.notification.create({
    data: {
      userId: input.userId,
      type: input.type ?? 'INFO',
      title: input.title,
      message: input.message,
    },
  });
}
