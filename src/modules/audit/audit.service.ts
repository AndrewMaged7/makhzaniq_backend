import { endOfRange } from '../../common/dates';
import { Global, Injectable, Module } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RequestMeta } from '../../common/context';
import { Paged } from '../../common/http';
import { PageQuery, skipTake } from '../../common/pagination';
import { PrismaService, Tx } from '../../database/prisma.service';

export interface AuditEntry {
  organizationId?: string | null;
  actorUserId?: string | null;
  action: string;
  entity: string;
  entityId?: string;
  metadata?: Prisma.InputJsonValue;
}

export interface AuditFilter extends PageQuery {
  actorUserId?: string;
  action?: string;
  entity?: string;
  from?: string;
  to?: string;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: PrismaService) {}

  /** Pass the surrounding transaction so the audit row commits or rolls back with the change. */
  async log(entry: AuditEntry, meta: RequestMeta = {}, tx: Tx = this.db) {
    await tx.auditLog.create({ data: { ...entry, ip: meta.ip, requestId: meta.requestId } });
  }

  async list(organizationId: string | null | undefined, q: AuditFilter) {
    const where: Prisma.AuditLogWhereInput = {
      ...(organizationId === undefined ? {} : { organizationId }),
      actorUserId: q.actorUserId,
      action: q.action,
      entity: q.entity,
      createdAt: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? endOfRange(q.to) : undefined },
    };
    const [items, total] = await Promise.all([
      this.db.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...skipTake(q) }),
      this.db.auditLog.count({ where }),
    ]);
    return new Paged(items, { page: q.page, limit: q.limit, total });
  }
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
