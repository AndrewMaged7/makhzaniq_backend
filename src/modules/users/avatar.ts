import { signUrl } from '../../common/crypto';
import { env } from '../../config/env';

export const AVATAR_TTL_SECONDS = 300;

export function avatarUrl(u: { id: string; avatarKey: string | null }): string | null {
  if (!u.avatarKey) return null;
  const exp = Math.floor(Date.now() / 1000) + AVATAR_TTL_SECONDS;
  return `${env.publicUrl}/api/v1/avatars/${u.id}?exp=${exp}&sig=${signUrl(`avatar.${u.id}.${exp}`)}`;
}
