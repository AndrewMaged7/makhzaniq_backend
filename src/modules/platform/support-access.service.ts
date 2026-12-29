import { Injectable } from '@nestjs/common';
import { RequestMeta, TenantContext } from '../../common/context';
import { AppError, Errors } from '../../common/errors';
import { skipTake } from '../../common/pagination';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ReportQuery, ReportType } from '../reports/reports.dto';
import { ReportsRepository } from '../reports/reports.repository';
import { SupportGrantDto } from './platform.dto';

/**
 * Cross-tenant support access exists only while an owner's grant is active. It is read-only
 * (reports), and every read is written to the organization's own activity log.
 */
@Injectable()
export class SupportAccessService {
  constructor(private readonly db: PrismaService, private readonly reports: ReportsRepository, private readonly audit: AuditService) {}

  private ownerOnly(t: TenantContext) {
    if (t.roleKey !== 'owner') throw Errors.forbidden('Only an owner can manage support access');
  }

  list(t: TenantContext) {
    this.ownerOnly(t);
    return this.db.supportAccessGrant.findMany({ where: { organizationId: t.organizationId }, orderBy: { createdAt: 'desc' }, take: 50 });
  }

  async grant(t: TenantContext, dto: SupportGrantDto, meta: RequestMeta) {
    this.ownerOnly(t);
    return this.db.$transaction(async (tx) => {
      const g = await tx.supportAccessGrant.create({
        data: { organizationId: t.organizationId, grantedById: t.userId, reason: dto.reason, expiresAt: new Date(Date.now() + dto.hours * 3_600_000) },
      });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'support.access_granted', entity: 'support_grant', entityId: g.id, metadata: { hours: dto.hours, reason: dto.reason } }, meta, tx);
      return g;
    });
  }

  async revoke(t: TenantContext, id: string, meta: RequestMeta) {
    this.ownerOnly(t);
    const { count } = await this.db.supportAccessGrant.updateMany({ where: { id, organizationId: t.organizationId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!count) throw Errors.notFound();
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'support.access_revoked', entity: 'support_grant', entityId: id }, meta);
    return { id, revoked: true };
  }

  async report(adminId: string, organizationId: string, type: ReportType, q: ReportQuery, meta: RequestMeta) {
    const grant = await this.db.supportAccessGrant.findFirst({ where: { organizationId, revokedAt: null, expiresAt: { gt: new Date() } } });
    if (!grant) throw new AppError(403, 'SUPPORT_ACCESS_REQUIRED', 'The organization owner has not granted support access');
    await this.audit.log({ organizationId, actorUserId: adminId, action: 'support.report_viewed', entity: 'support_grant', entityId: grant.id, metadata: { type } }, meta);
    const { skip, take } = skipTake(q);
    const result = await this.reports.run(this.reports.build(type, organizationId, null, q), skip, take);
    return { type, rows: result.rows, totals: result.totals, total: result.total, page: q.page, limit: q.limit, grantExpiresAt: grant.expiresAt };
  }
}
