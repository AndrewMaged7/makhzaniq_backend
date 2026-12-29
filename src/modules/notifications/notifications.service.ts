import { Injectable, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Tx } from '../../database/prisma.service';
import { PrismaService } from '../../database/prisma.service';
import { PushService } from '../../integrations/push.service';
import { JobsService } from '../../jobs/jobs.service';
import { Permission } from '../roles/permissions';

export const NOTIFICATION_TYPES = ['LOW_STOCK', 'PURCHASE_ORDER', 'STOCK_TRANSFER', 'EMPLOYEE', 'APPROVAL_REQUEST', 'SUBSCRIPTION', 'PAYMENT_FAILED', 'SECURITY', 'REPORT'] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
/** These cannot be switched off. */
export const MANDATORY: NotificationType[] = ['SECURITY', 'PAYMENT_FAILED'];
const EMAIL_BY_DEFAULT: NotificationType[] = ['PAYMENT_FAILED', 'SUBSCRIPTION', 'SECURITY'];

type PushJob = { deviceId: string; title: string; body: string; data: Record<string, string> };

/** Only devices whose sign-in is still valid. */
const liveSession = () => ({ revokedAt: null, expiresAt: { gt: new Date() } });

export interface Event {
  organizationId: string;
  type: NotificationType;
  title: string;
  body: string;
  /** Stable id of the domain event; prevents duplicates. */
  eventKey: string;
  resourceType?: string;
  resourceId?: string;
  userIds?: string[];
  /** Or: everyone holding this permission (and, when given, access to one of these warehouses). */
  permission?: Permission;
  warehouseIds?: string[];
  excludeUserId?: string;
}

@Injectable()
export class NotificationsDispatcher implements OnModuleInit {
  constructor(private readonly db: PrismaService, private readonly jobs: JobsService, private readonly push: PushService) {}

  onModuleInit() {
    this.jobs.register('notify', (e: Event) => this.deliver(e));
    this.jobs.register('push', (p: PushJob) => this.sendPush(p));
  }

  emit(event: Event, tx?: Tx) {
    return this.jobs.enqueue('notify', event, tx);
  }

  /** Recipients are resolved from current memberships of the event's own organization only. */
  private async deliver(e: Event) {
    const members = await this.db.membership.findMany({
      where: {
        organizationId: e.organizationId,
        status: 'ACTIVE',
        userId: e.userIds ? { in: e.userIds } : undefined,
        ...(e.permission
          ? {
              role: { permissions: { some: { permission: e.permission } } },
              ...(e.warehouseIds ? { OR: [{ role: { allWarehouses: true } }, { membershipWarehouses: { some: { warehouseId: { in: e.warehouseIds } } } }] } : {}),
            }
          : {}),
      },
      select: { userId: true, user: { select: { email: true } } },
    });
    if (!e.userIds && !e.permission) return;
    const prefs = await this.db.notificationPreference.findMany({ where: { organizationId: e.organizationId, type: e.type } });
    for (const m of members) {
      if (m.userId === e.excludeUserId) continue;
      const p = prefs.find((x) => x.userId === m.userId);
      const mandatory = MANDATORY.includes(e.type);
      if (!mandatory && p && !p.inApp && !p.email && !p.push) continue;
      const id = randomUUID();
      const created = await this.db.notification.createMany({
        skipDuplicates: true,
        data: [{
          id, organizationId: e.organizationId, userId: m.userId, type: e.type, title: e.title, body: e.body,
          resourceType: e.resourceType, resourceId: e.resourceId, eventKey: e.eventKey,
          readAt: !mandatory && p && !p.inApp ? new Date() : null,
        }],
      });
      if (created.count && (p ? p.email : EMAIL_BY_DEFAULT.includes(e.type))) {
        await this.jobs.mail({ to: m.user.email, subject: e.title, text: e.body });
      }
      if (created.count && this.push.enabled && (mandatory || (p?.push ?? true))) {
        const devices = await this.db.deviceToken.findMany({ where: { userId: m.userId, session: liveSession() }, select: { id: true } });
        const data = { notificationId: id, organizationId: e.organizationId, type: e.type, ...(e.resourceType ? { resourceType: e.resourceType } : {}), ...(e.resourceId ? { resourceId: e.resourceId } : {}) };
        // One job per device, so a retry never repeats a push that already arrived.
        for (const d of devices) await this.jobs.enqueue('push', { deviceId: d.id, title: e.title, body: e.body, data } satisfies PushJob);
      }
    }
  }

  /** The session is checked again here: the user may have signed out while the job was waiting. */
  private async sendPush(p: PushJob) {
    if (!this.push.enabled) return;
    const device = await this.db.deviceToken.findFirst({ where: { id: p.deviceId, session: liveSession() } });
    if (!device) return;
    const result = await this.push.send({ token: device.token, title: p.title, body: p.body, data: p.data });
    if (result === 'gone') await this.db.deviceToken.deleteMany({ where: { id: device.id, token: device.token } });
  }
}
