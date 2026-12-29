import { Tx } from '../database/prisma.service';

/** Gap-free per-organization document numbers; the row lock makes it safe under concurrency. */
export async function nextNumber(tx: Tx, organizationId: string, key: string): Promise<string> {
  const row = await tx.counter.upsert({
    where: { organizationId_key: { organizationId, key } },
    create: { organizationId, key, value: 1 },
    update: { value: { increment: 1 } },
  });
  return `${key}-${String(row.value).padStart(6, '0')}`;
}
