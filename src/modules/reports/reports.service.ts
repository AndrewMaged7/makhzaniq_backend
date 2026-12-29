import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { RequestMeta, TenantContext } from '../../common/context';
import { Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { PageQuery, skipTake } from '../../common/pagination';
import { assertWarehouseAccess, coversScope } from '../../common/scope';
import { PrismaService } from '../../database/prisma.service';
import { JobsService } from '../../jobs/jobs.service';
import { AuditService } from '../audit/audit.service';
import { FilesService } from '../files/files.service';
import { NotificationsDispatcher } from '../notifications/notifications.service';
import { TenantResolver } from '../organizations/tenant.resolver';
import { toPdf, toXlsx } from './renderers';
import { ExportDto, ReportFilters, ReportQuery, ReportType } from './reports.dto';
import { ReportsRepository } from './reports.repository';

const MAX_EXPORT_ROWS = 20_000;

@Injectable()
export class ReportsService implements OnModuleInit {
  private readonly log = new Logger('Reports');

  constructor(
    private readonly db: PrismaService,
    private readonly repo: ReportsRepository,
    private readonly jobs: JobsService,
    private readonly files: FilesService,
    private readonly audit: AuditService,
    private readonly tenants: TenantResolver,
    private readonly notifications: NotificationsDispatcher,
  ) {}

  onModuleInit() {
    this.jobs.register('report-export', (p: { exportId: string }) => this.generate(p.exportId));
  }

  private query(t: TenantContext, type: ReportType, f: ReportFilters) {
    if (f.warehouseId) assertWarehouseAccess(t, f.warehouseId);
    return this.repo.build(type, t.organizationId, t.warehouseIds, f);
  }

  async view(t: TenantContext, type: ReportType, q: ReportQuery) {
    const { skip, take } = skipTake(q as PageQuery);
    const result = await this.repo.run(this.query(t, type, q), skip, take);
    const org = await this.db.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
    return {
      type, currency: org.currency, timezone: org.timezone, columns: Object.keys(result.rows[0] ?? {}),
      rows: result.rows, totals: result.totals, page: q.page, limit: q.limit, total: result.total,
    };
  }

  async requestExport(t: TenantContext, type: ReportType, dto: ExportDto, meta: RequestMeta) {
    const { format, ...filters } = dto;
    this.query(t, type, filters); // rejects a warehouse outside the caller's scope now, not later
    return this.db.$transaction(async (tx) => {
      const e = await tx.reportExport.create({ data: { organizationId: t.organizationId, userId: t.userId, type, format, params: { ...filters } } });
      await this.jobs.enqueue('report-export', { exportId: e.id }, tx);
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'report.export_requested', entity: 'report_export', entityId: e.id, metadata: { type, format } }, meta, tx);
      return { id: e.id, status: e.status };
    });
  }

  /** Runs in the worker. Membership and permissions are resolved again at execution time. */
  private async generate(exportId: string) {
    const e = await this.db.reportExport.findUnique({ where: { id: exportId } });
    if (!e || e.status !== 'PENDING') return;
    try {
      const t = await this.tenants.resolve(e.userId, e.organizationId);
      if (!t.permissions.has('report.export')) throw Errors.forbidden();
      const type = e.type as ReportType;
      // Recorded before the data is read: downloading later requires access to at least this scope.
      await this.db.reportExport.update({ where: { id: e.id }, data: { params: { ...(e.params as object), scope: t.warehouseIds } } });
      const { rows, total } = await this.repo.run(this.query(t, type, e.params as ReportFilters), 0, MAX_EXPORT_ROWS);
      if (total > MAX_EXPORT_ROWS) throw Errors.invalid('EXPORT_TOO_LARGE', 'Narrow the filters');
      const title = `${type} report`;
      const data = e.format === 'xlsx' ? await toXlsx(title, rows) : await toPdf(title, rows);
      const mime = e.format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf';
      const file = await this.files.save(e.organizationId, e.userId, 'REPORT_EXPORT', e.id, `${type}-${e.createdAt.toISOString().slice(0, 10)}.${e.format}`, mime, data);
      await this.db.reportExport.update({ where: { id: e.id }, data: { status: 'READY', fileId: file.id } });
      await this.notifications.emit({ organizationId: e.organizationId, type: 'REPORT', title: 'Report ready', body: title, eventKey: `export:${e.id}`, resourceType: 'report_export', resourceId: e.id, userIds: [e.userId] });
    } catch (error) {
      this.log.error(`Export ${exportId} failed: ${(error as Error).name}`);
      await this.db.reportExport.update({ where: { id: exportId }, data: { status: 'FAILED', error: (error as { code?: string }).code ?? 'EXPORT_FAILED' } });
    }
  }

  async exports(t: TenantContext, q: PageQuery) {
    const where = { organizationId: t.organizationId, userId: t.userId };
    const [rows, total] = await Promise.all([
      this.db.reportExport.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.db.reportExport.count({ where }),
    ]);
    return new Paged(rows.map((r) => this.exportView(t, r)), { page: q.page, limit: q.limit, total });
  }

  private exportView(t: TenantContext, e: { params: unknown; id: string; type: string; format: string; status: string; error: string | null; fileId: string | null; createdAt: Date }) {
    return { id: e.id, type: e.type, format: e.format, status: e.status, error: e.error, createdAt: e.createdAt, downloadUrl: e.fileId && coversScope(t, e.params) ? this.files.signedUrl(e.fileId) : null };
  }

  async exportStatus(t: TenantContext, id: string) {
    const e = await this.db.reportExport.findFirst({ where: { id, organizationId: t.organizationId, userId: t.userId } });
    if (!e) throw Errors.notFound();
    return this.exportView(t, e);
  }
}
