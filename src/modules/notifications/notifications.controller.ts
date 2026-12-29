import { AllowLapsed } from '../../common/decorators';
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth, AuthUser, Tenant, TenantContext } from '../../common/context';
import { Can, UserRoute } from '../../common/decorators';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { skipTake, UuidPipe } from '../../common/pagination';
import { PrismaService } from '../../database/prisma.service';
import { Permission } from '../roles/permissions';
import { NotificationQuery, PreferenceDto, PushTokenDto } from './notifications.dto';
import { MANDATORY, NOTIFICATION_TYPES } from './notifications.service';

const OPEN_PERMISSION: Record<string, Permission> = {
  product: 'product.read', stock_transfer: 'inventory.read', stock_adjustment: 'inventory.read', stock_count: 'inventory.count',
  purchase_order: 'purchase_order.read', membership: 'employee.read', subscription: 'subscription.read', report_export: 'report.export',
};

/** Every query is bound to both the organization and the signed-in recipient. */
@ApiTags('Notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly db: PrismaService) {}

  private mine(t: TenantContext) {
    return { organizationId: t.organizationId, userId: t.userId };
  }

  @Can() @Get()
  async list(@Tenant() t: TenantContext, @Query() q: NotificationQuery) {
    const where = { ...this.mine(t), ...(q.state ? { readAt: q.state === 'unread' ? null : { not: null } } : {}) };
    const [rows, total] = await Promise.all([
      this.db.notification.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }),
      this.db.notification.count({ where }),
    ]);
    return new Paged(rows.map(({ eventKey, userId, organizationId, ...n }) => n), { page: q.page, limit: q.limit, total });
  }

  @Can() @Get('unread-count')
  async unread(@Tenant() t: TenantContext) {
    return { count: await this.db.notification.count({ where: { ...this.mine(t), readAt: null } }) };
  }

  @Can() @Get('preferences')
  async preferences(@Tenant() t: TenantContext) {
    const rows = await this.db.notificationPreference.findMany({ where: this.mine(t) });
    return NOTIFICATION_TYPES.map((type) => {
      const p = rows.find((r) => r.type === type);
      return { type, inApp: p?.inApp ?? true, email: p?.email ?? ['PAYMENT_FAILED', 'SUBSCRIPTION', 'SECURITY'].includes(type), push: p?.push ?? true, mandatory: MANDATORY.includes(type) };
    });
  }

  @AllowLapsed() @Can() @Put('preferences')
  async setPreference(@Tenant() t: TenantContext, @Body() dto: PreferenceDto) {
    if (MANDATORY.includes(dto.type) && !(dto.inApp && dto.email)) throw Errors.invalid('MANDATORY_NOTIFICATION', 'Security and payment alerts cannot be disabled');
    const key = { organizationId: t.organizationId, userId: t.userId, type: dto.type };
    await this.db.notificationPreference.upsert({ where: { organizationId_userId_type: key }, create: { ...key, inApp: dto.inApp, email: dto.email, push: dto.push }, update: { inApp: dto.inApp, email: dto.email, push: dto.push } });
    return dto;
  }

  @AllowLapsed() @Can() @Post('read-all') @HttpCode(200)
  async readAll(@Tenant() t: TenantContext) {
    const done = await this.db.notification.updateMany({ where: { ...this.mine(t), readAt: null }, data: { readAt: new Date() } });
    return { updated: done.count };
  }

  @Can() @Get(':id')
  async get(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string) {
    const n = await this.db.notification.findFirst({ where: { id, ...this.mine(t) } });
    if (!n) throw Errors.notFound();
    const { eventKey, userId, organizationId, ...rest } = n;
    const needed = n.resourceType ? OPEN_PERMISSION[n.resourceType] : undefined;
    return { ...rest, canOpen: !!needed && t.permissions.has(needed) };
  }

  @AllowLapsed() @Can() @Post(':id/read') @HttpCode(200)
  async read(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string) {
    const done = await this.db.notification.updateMany({ where: { id, ...this.mine(t) }, data: { readAt: new Date() } });
    if (!done.count) throw Errors.notFound();
    return { id, read: true };
  }
}

/** The phone's Firebase token. Tied to the current sign-in, so logging out stops the pushes. */
@ApiTags('Notifications')
@Controller('devices/push-token')
export class PushTokenController {
  constructor(private readonly db: PrismaService) {}

  @UserRoute() @Put()
  async register(@Auth() u: AuthUser, @Body() dto: PushTokenDto) {
    const data = { userId: u.userId, sessionId: u.sessionId, token: dto.token, platform: dto.platform };
    // The same phone signing in again moves the token to the new session.
    await this.db.$transaction([
      this.db.deviceToken.deleteMany({ where: { OR: [{ token: dto.token }, { sessionId: u.sessionId }] } }),
      this.db.deviceToken.create({ data }),
    ]);
    return { registered: true };
  }

  @UserRoute() @Delete()
  async remove(@Auth() u: AuthUser) {
    await this.db.deviceToken.deleteMany({ where: { sessionId: u.sessionId } });
    return { registered: false };
  }
}
