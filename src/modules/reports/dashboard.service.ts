import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantContext } from '../../common/context';
import { warehouseFilter } from '../../common/scope';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ApprovalsService } from '../inventory/approvals.service';
import { ReportsRepository } from './reports.repository';

@Injectable()
export class DashboardService {
  constructor(
    private readonly db: PrismaService,
    private readonly reports: ReportsRepository,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
  ) {}

  async get(t: TenantContext, days: number) {
    const organizationId = t.organizationId;
    const scope = warehouseFilter(t);
    const org = await this.db.organization.findUniqueOrThrow({ where: { id: organizationId } });
    const since = new Date(Date.now() - days * 86_400_000);
    const inScope = t.warehouseIds ? Prisma.sql`AND l."warehouseId" = ANY(${t.warehouseIds}::uuid[])` : Prisma.empty;
    const [products, warehouses, low, summaries, recent, series, approvals] = await Promise.all([
      this.db.product.count({ where: { organizationId, status: { not: 'ARCHIVED' } } }),
      this.db.warehouse.count({ where: { organizationId, id: scope as any, status: { not: 'ARCHIVED' } } }),
      this.reports.run(this.reports.build('low-stock', organizationId, t.warehouseIds, {}), 0, 10),
      this.reports.run(this.reports.build('warehouses', organizationId, t.warehouseIds, {}), 0, 100),
      this.db.inventoryTransaction.findMany({
        where: { organizationId, inventoryTransactionLines: { some: { warehouseId: scope } } },
        orderBy: { occurredAt: 'desc' }, take: 10, select: { id: true, number: true, type: true, occurredAt: true },
      }),
      this.db.$queryRaw<any[]>`
        SELECT to_char((t."occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE ${org.timezone}, 'YYYY-MM-DD') AS date,
               COALESCE(SUM(l.quantity) FILTER (WHERE l.quantity > 0), 0) AS "in",
               COALESCE(-SUM(l.quantity) FILTER (WHERE l.quantity < 0), 0) AS "out"
        FROM "InventoryTransactionLine" l JOIN "InventoryTransaction" t ON t.id = l."transactionId"
        WHERE l."organizationId" = ${organizationId}::uuid AND t.type <> 'RELOCATION' AND t."occurredAt" >= ${since} ${inScope}
        GROUP BY 1 ORDER BY 1`,
      this.approvals.pending(t),
    ]);
    return {
      currency: org.currency,
      totalProducts: products,
      totalWarehouses: warehouses,
      // Financial figures need report.view.
      totalInventoryValue: t.permissions.has('report.view') ? summaries.totals.value : null,
      lowStockCount: low.total,
      lowStockProducts: low.rows,
      warehouses: t.permissions.has('report.view') ? summaries.rows : summaries.rows.map(({ value, ...r }) => r),
      stockMovement: series,
      recentTransactions: recent,
      pendingApprovals: { count: approvals.length, items: approvals.slice(0, 5) },
      memberCount: t.permissions.has('employee.read') ? await this.db.membership.count({ where: { organizationId, status: 'ACTIVE' } }) : null,
      recentActivities: t.permissions.has('audit.read') ? (await this.audit.list(organizationId, { page: 1, limit: 10 })).items : [],
    };
  }
}
