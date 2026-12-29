import 'multer';
import { Injectable, StreamableFile } from '@nestjs/common';
import { StoredFile } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { RequestMeta, TenantContext } from '../../common/context';
import { safeEqual, sha256, signUrl } from '../../common/crypto';
import { AppError, Errors } from '../../common/errors';
import { assertWarehouseAccess, coversScope } from '../../common/scope';
import { env } from '../../config/env';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { Permission } from '../roles/permissions';
import { StorageService } from './storage';

export const PURPOSES = ['ORG_LOGO', 'PRODUCT_IMAGE', 'SUPPLIER_DOCUMENT', 'PO_ATTACHMENT', 'ADJUSTMENT_EVIDENCE', 'TRANSACTION_ATTACHMENT'] as const;
export type Purpose = (typeof PURPOSES)[number];

const RULES: Record<Purpose, { read: Permission; write: Permission; pdf: boolean }> = {
  ORG_LOGO: { read: 'organization.read', write: 'organization.update', pdf: false },
  PRODUCT_IMAGE: { read: 'product.read', write: 'product.update', pdf: false },
  SUPPLIER_DOCUMENT: { read: 'supplier.read', write: 'supplier.manage', pdf: true },
  PO_ATTACHMENT: { read: 'purchase_order.read', write: 'purchase_order.create', pdf: true },
  ADJUSTMENT_EVIDENCE: { read: 'inventory.read', write: 'inventory.adjust', pdf: true },
  TRANSACTION_ATTACHMENT: { read: 'inventory.read', write: 'inventory.stock_in', pdf: true },
};

const MAX_BYTES = 5 * 1024 * 1024;
const URL_TTL_SECONDS = 300;

/** The content decides the type; the client's file name and MIME header are not trusted. */
export function sniff(b: Buffer): { mime: string; ext: RegExp } | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: /\.png$/i };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: /\.jpe?g$/i };
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return { mime: 'image/webp', ext: /\.webp$/i };
  if (b.subarray(0, 5).toString() === '%PDF-') return { mime: 'application/pdf', ext: /\.pdf$/i };
  return null;
}

@Injectable()
export class FilesService {
  constructor(private readonly db: PrismaService, private readonly storage: StorageService, private readonly audit: AuditService) {}

  /** The record a file is attached to must exist in this tenant and inside the caller's warehouse scope. */
  private async assertEntity(t: TenantContext, purpose: string, entityId: string) {
    const where = { id: entityId, organizationId: t.organizationId };
    const scoped = async (row: { warehouseId: string } | null) => {
      if (!row) throw Errors.notFound();
      assertWarehouseAccess(t, row.warehouseId);
    };
    switch (purpose) {
      case 'ORG_LOGO':
        if (entityId !== t.organizationId) throw Errors.notFound();
        return;
      case 'PRODUCT_IMAGE':
        if (!(await this.db.product.findFirst({ where }))) throw Errors.notFound();
        return;
      case 'SUPPLIER_DOCUMENT':
        if (!(await this.db.supplier.findFirst({ where }))) throw Errors.notFound();
        return;
      case 'PO_ATTACHMENT':
        return scoped(await this.db.purchaseOrder.findFirst({ where }));
      case 'ADJUSTMENT_EVIDENCE':
        return scoped(await this.db.stockAdjustment.findFirst({ where }));
      case 'TRANSACTION_ATTACHMENT':
        return scoped(await this.db.inventoryTransactionLine.findFirst({
          where: { organizationId: t.organizationId, transactionId: entityId, ...(t.warehouseIds ? { warehouseId: { in: t.warehouseIds } } : {}) },
        }));
      default:
        throw Errors.notFound();
    }
  }

  async upload(t: TenantContext, purpose: Purpose, entityId: string, file: Express.Multer.File | undefined, meta: RequestMeta) {
    const rule = RULES[purpose];
    if (!t.permissions.has(rule.write)) throw Errors.forbidden();
    await this.assertEntity(t, purpose, entityId);
    if (!file?.buffer?.length) throw Errors.invalid('FILE_REQUIRED', 'Attach a file in the "file" field');
    if (file.size > MAX_BYTES) throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Files are limited to 5 MB');
    const type = sniff(file.buffer);
    if (!type || (type.mime === 'application/pdf' && !rule.pdf) || !type.ext.test(file.originalname)) {
      throw Errors.invalid('UNSUPPORTED_FILE', `Allowed: png, jpg, webp${rule.pdf ? ', pdf' : ''} with a matching extension`);
    }
    const stored = await this.save(t.organizationId, t.userId, purpose, entityId, file.originalname, type.mime, file.buffer);
    if (purpose === 'ORG_LOGO') await this.db.organization.update({ where: { id: t.organizationId }, data: { logoFileId: stored.id } });
    if (purpose === 'PRODUCT_IMAGE') await this.db.product.update({ where: { id: entityId }, data: { imageFileId: stored.id } });
    await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'file.uploaded', entity: 'file', entityId: stored.id, metadata: { purpose } }, meta);
    return { id: stored.id, name: stored.originalName, mimeType: stored.mimeType, size: stored.size, url: this.signedUrl(stored.id) };
  }

  async save(organizationId: string, userId: string, purpose: string, entityId: string, name: string, mimeType: string, data: Buffer) {
    const storageKey = `${organizationId}/${randomUUID()}`;
    await this.storage.put(storageKey, data);
    const originalName = name.replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(-120);
    return this.db.storedFile.create({ data: { organizationId, uploadedById: userId, purpose, entityId, originalName, mimeType, size: data.length, sha256: sha256(data), storageKey } });
  }

  /** Short-lived bearer URL. Only hand it to a caller whose permission was just checked. */
  signedUrl(fileId: string): string {
    const exp = Math.floor(Date.now() / 1000) + URL_TTL_SECONDS;
    return `${env.publicUrl}/api/v1/files/download/${fileId}?exp=${exp}&sig=${signUrl(`${fileId}.${exp}`)}`;
  }

  private async authorize(t: TenantContext, f: StoredFile) {
    // Report exports belong to the person who generated them.
    if (f.purpose === 'REPORT_EXPORT') {
      if (f.uploadedById !== t.userId || !t.permissions.has('report.export')) throw Errors.notFound();
      const source = await this.db.reportExport.findFirst({ where: { id: f.entityId, organizationId: t.organizationId } });
      if (!source || !coversScope(t, source.params)) throw Errors.notFound();
      return;
    }
    if (!t.permissions.has(RULES[f.purpose as Purpose].read)) throw Errors.forbidden();
    await this.assertEntity(t, f.purpose, f.entityId);
  }

  async link(t: TenantContext, id: string) {
    const f = await this.db.storedFile.findFirst({ where: { id, organizationId: t.organizationId } });
    if (!f) throw Errors.notFound();
    await this.authorize(t, f);
    return { url: this.signedUrl(f.id), expiresInSeconds: URL_TTL_SECONDS, name: f.originalName, mimeType: f.mimeType };
  }

  async listFor(t: TenantContext, purpose: Purpose, entityId: string) {
    if (!t.permissions.has(RULES[purpose].read)) throw Errors.forbidden();
    await this.assertEntity(t, purpose, entityId);
    const rows = await this.db.storedFile.findMany({ where: { organizationId: t.organizationId, purpose, entityId }, orderBy: { createdAt: 'desc' } });
    return rows.map((f) => ({ id: f.id, name: f.originalName, mimeType: f.mimeType, size: f.size, createdAt: f.createdAt, url: this.signedUrl(f.id) }));
  }

  async download(id: string, exp: string, sig: string) {
    if (!/^\d+$/.test(exp ?? '') || Number(exp) < Date.now() / 1000 || !safeEqual(sig ?? '', signUrl(`${id}.${exp}`))) {
      throw new AppError(403, 'LINK_EXPIRED', 'This download link is invalid or has expired');
    }
    const f = await this.db.storedFile.findUnique({ where: { id }, include: { organization: { select: { status: true } } } });
    if (!f || f.organization.status !== 'ACTIVE') throw Errors.notFound();
    const inline = f.mimeType.startsWith('image/');
    return new StreamableFile(await this.storage.get(f.storageKey), {
      type: f.mimeType,
      disposition: `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.originalName)}`,
    });
  }
}
