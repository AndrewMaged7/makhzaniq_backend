import { TenantContext } from '../../common/context';
import { Errors } from '../../common/errors';
import { Tx } from '../../database/prisma.service';
import { readSettings } from '../organizations/settings';
import { Permission } from '../roles/permissions';

/** Segregation of duties, unless nobody else in the organization could approve. */
export async function assertNotSelfApproval(tx: Tx, t: TenantContext, requesterId: string, permission: Permission) {
  if (requesterId !== t.userId) return;
  const org = await tx.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
  if (!readSettings(org.settings).preventSelfApproval) return;
  const others = await tx.membership.count({
    where: { organizationId: t.organizationId, status: 'ACTIVE', userId: { not: t.userId }, role: { permissions: { some: { permission } } } },
  });
  if (others) throw Errors.forbidden('Someone else must approve your own request');
}
