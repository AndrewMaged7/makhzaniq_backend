import { Injectable } from '@nestjs/common';
import { Invitation } from '@prisma/client';
import { AuthUser, RequestMeta, TenantContext } from '../../common/context';
import { randomToken, sha256 } from '../../common/crypto';
import { AppError, Errors } from '../../common/errors';
import { Paged } from '../../common/http';
import { RateLimiter } from '../../common/rate-limit';
import { env } from '../../config/env';
import { lockOrganization, PrismaService, Tx } from '../../database/prisma.service';
import { JobsService } from '../../jobs/jobs.service';
import { AuditService } from '../audit/audit.service';
import { assertCanManageRole, assertWarehouseSubset } from '../roles/authority';
import { RolesRepository } from '../roles/roles.repository';
import { InvitationQuery, InviteDto } from './members.dto';
import { MembersRepository } from './members.repository';
import { WarehouseAssignments } from './members.service';

const TTL_DAYS = 7;
const invalid = () => new AppError(422, 'INVITATION_INVALID', 'This invitation is invalid or has expired');
const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, '$1***$2');

type MemberLimit = (organizationId: string, tx: Tx) => Promise<void>;
type AcceptedHook = (invitation: Invitation, memberName: string, tx: Tx) => Promise<void>;

@Injectable()
export class InvitationsService {
  /** Replaced by the billing module with the plan limit check. */
  memberLimit: MemberLimit = async () => {};
  onAccepted: AcceptedHook = async () => {};

  constructor(
    private readonly db: PrismaService,
    private readonly repo: MembersRepository,
    private readonly roles: RolesRepository,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
    private readonly limiter: RateLimiter,
    private readonly warehouses: WarehouseAssignments,
  ) {}

  private view(i: Invitation & { role?: { name: string } }) {
    const status = i.status === 'PENDING' && i.expiresAt < new Date() ? 'EXPIRED' : i.status;
    return { id: i.id, email: i.email, roleId: i.roleId, role: i.role?.name, warehouseIds: i.warehouseIds, status, expiresAt: i.expiresAt, createdAt: i.createdAt, acceptedAt: i.acceptedAt };
  }

  private async deliver(email: string, orgName: string, token: string, message: string | null, tx: Tx) {
    // The token sits in the URL fragment so it never reaches web server logs.
    const link = `${env.webUrl}/join#token=${token}`;
    await this.jobs.mail(
      { to: email, subject: `Invitation to join ${orgName}`, text: `You were invited to join ${orgName}.\n${message ?? ''}\nAccept: ${link}\nInvitation code: ${token}\nExpires in ${TTL_DAYS} days.` },
      tx,
    );
  }

  private async grantable(t: TenantContext, roleId: string, warehouseIds: string[], tx: Tx) {
    const role = await this.roles.find(t.organizationId, roleId, tx);
    if (!role) throw Errors.invalid('INVALID_ROLE', 'Unknown role');
    assertCanManageRole(t, role);
    assertWarehouseSubset(t, warehouseIds);
    await this.warehouses.validate(t.organizationId, warehouseIds, tx);
  }

  async invite(t: TenantContext, dto: InviteDto, meta: RequestMeta) {
    await this.limiter.hit(`invite:${t.organizationId}`, 100, 3600);
    await this.limiter.hit(`invite:${t.organizationId}:${dto.email}`, 5, 3600);
    const warehouseIds = dto.warehouseIds ?? [];
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      await this.grantable(t, dto.roleId, warehouseIds, tx);
      const member = await tx.membership.findFirst({ where: { organizationId: t.organizationId, user: { email: dto.email }, status: { not: 'REMOVED' } } });
      if (member) throw Errors.conflict('ALREADY_MEMBER', 'This person is already a member');
      for (const old of await tx.invitation.findMany({ where: { organizationId: t.organizationId, email: dto.email, status: 'PENDING' } })) {
        assertWarehouseSubset(t, old.warehouseIds);
      }
      await tx.invitation.updateMany({ where: { organizationId: t.organizationId, email: dto.email, status: 'PENDING' }, data: { status: 'REVOKED' } });
      await this.memberLimit(t.organizationId, tx);
      const token = randomToken();
      const inv = await tx.invitation.create({
        data: {
          organizationId: t.organizationId, email: dto.email, roleId: dto.roleId, warehouseIds, message: dto.message,
          tokenHash: sha256(token), invitedById: t.userId, expiresAt: new Date(Date.now() + TTL_DAYS * 86_400_000),
        },
      });
      const org = await tx.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
      await this.deliver(dto.email, org.name, token, dto.message ?? null, tx);
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'invitation.created', entity: 'invitation', entityId: inv.id, metadata: { roleId: dto.roleId } }, meta, tx);
      return { id: inv.id, status: inv.status, expiresAt: inv.expiresAt, email: maskEmail(inv.email) };
    });
  }

  async list(t: TenantContext, q: InvitationQuery) {
    const [rows, total] = await this.repo.invitations({ organizationId: t.organizationId, status: q.status }, q);
    return new Paged(rows.map((r) => this.view(r)), { page: q.page, limit: q.limit, total });
  }

  private async pending(t: TenantContext, id: string, tx: Tx) {
    const inv = await tx.invitation.findFirst({ where: { id, organizationId: t.organizationId } });
    if (!inv) throw Errors.notFound();
    if (inv.status !== 'PENDING') throw Errors.conflict('INVITATION_NOT_PENDING', 'Only pending invitations can be changed');
    return inv;
  }

  async resend(t: TenantContext, id: string, meta: RequestMeta) {
    await this.limiter.hit(`invite-resend:${id}`, 3, 3600);
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      const inv = await this.pending(t, id, tx);
      await this.grantable(t, inv.roleId, inv.warehouseIds, tx);
      const token = randomToken();
      const expiresAt = new Date(Date.now() + TTL_DAYS * 86_400_000);
      await tx.invitation.update({ where: { id }, data: { tokenHash: sha256(token), expiresAt } });
      const org = await tx.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
      await this.deliver(inv.email, org.name, token, inv.message, tx);
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'invitation.resent', entity: 'invitation', entityId: id }, meta, tx);
      return { id, expiresAt };
    });
  }

  async cancel(t: TenantContext, id: string, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      const inv = await this.pending(t, id, tx);
      const role = await this.roles.find(t.organizationId, inv.roleId, tx);
      assertCanManageRole(t, role!);
      assertWarehouseSubset(t, inv.warehouseIds);
      await tx.invitation.update({ where: { id }, data: { status: 'CANCELLED' } });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'invitation.cancelled', entity: 'invitation', entityId: id }, meta, tx);
      return { id, status: 'CANCELLED' };
    });
  }

  private async usable(token: string, tx: Tx = this.db) {
    const inv = await this.repo.invitationByHash(sha256(token), tx);
    if (!inv || inv.status !== 'PENDING' || inv.expiresAt < new Date() || inv.organization.status !== 'ACTIVE') throw invalid();
    return inv;
  }

  async preview(token: string) {
    const inv = await this.usable(token);
    return { organizationName: inv.organization.name, role: inv.role.name, email: maskEmail(inv.email), expiresAt: inv.expiresAt };
  }

  async accept(user: AuthUser, token: string, meta: RequestMeta) {
    const found = await this.usable(token);
    if (found.email !== user.email) throw new AppError(403, 'INVITATION_EMAIL_MISMATCH', 'Sign in with the invited email address');
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, found.organizationId);
      const inv = await this.usable(token, tx); // re-read under the lock: single use
      await this.warehouses.validate(inv.organizationId, inv.warehouseIds, tx);
      const existing = await tx.membership.findUnique({ where: { organizationId_userId: { organizationId: inv.organizationId, userId: user.userId } } });
      if (existing && existing.status !== 'REMOVED') throw Errors.conflict('ALREADY_MEMBER', 'You are already a member');
      await tx.invitation.update({ where: { id: inv.id }, data: { status: 'ACCEPTED', acceptedAt: new Date() } });
      await this.memberLimit(inv.organizationId, tx);
      const membership = existing
        ? await tx.membership.update({ where: { id: existing.id }, data: { status: 'ACTIVE', roleId: inv.roleId, joinedAt: new Date() } })
        : await tx.membership.create({ data: { organizationId: inv.organizationId, userId: user.userId, roleId: inv.roleId } });
      await this.warehouses.set(inv.organizationId, membership.id, inv.warehouseIds, tx);
      const me = await tx.user.findUniqueOrThrow({ where: { id: user.userId } });
      await this.onAccepted(inv, me.name, tx);
      await this.audit.log({ organizationId: inv.organizationId, actorUserId: user.userId, action: 'invitation.accepted', entity: 'membership', entityId: membership.id }, meta, tx);
      return { organizationId: inv.organizationId, organizationName: inv.organization.name, role: inv.role.name, membershipId: membership.id };
    });
  }
}
