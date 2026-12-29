import { Injectable, StreamableFile } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { safeEqual, signUrl } from '../../common/crypto';
import { AppError, Errors } from '../../common/errors';
import { sniff } from '../files/files.service';
import { StorageService } from '../files/storage';
import { avatarUrl } from './avatar';
import { UsersRepository } from './users.repository';

/** Personal pictures belong to the user, not to an organization. */
@Injectable()
export class AvatarService {
  constructor(private readonly repo: UsersRepository, private readonly storage: StorageService) {}

  async set(userId: string, file?: { buffer: Buffer; originalname: string }) {
    const type = file && sniff(file.buffer);
    if (!file || !type || !type.mime.startsWith('image/') || !type.ext.test(file.originalname)) {
      throw Errors.invalid('UNSUPPORTED_FILE', 'Allowed: png, jpg, webp with a matching extension');
    }
    const before = await this.repo.find(userId);
    const key = `${userId}/${randomUUID()}`;
    await this.storage.put(key, file.buffer);
    const user = await this.repo.update(userId, { avatarKey: key, avatarMime: type.mime });
    if (before.avatarKey) await this.storage.remove(before.avatarKey);
    return { avatarUrl: avatarUrl(user) };
  }

  async remove(userId: string) {
    const before = await this.repo.find(userId);
    await this.repo.update(userId, { avatarKey: null, avatarMime: null });
    if (before.avatarKey) await this.storage.remove(before.avatarKey);
    return { avatarUrl: null };
  }

  async download(userId: string, exp: string, sig: string) {
    if (!/^\d+$/.test(exp ?? '') || Number(exp) < Date.now() / 1000 || !safeEqual(sig ?? '', signUrl(`avatar.${userId}.${exp}`))) {
      throw new AppError(403, 'LINK_EXPIRED', 'This download link is invalid or has expired');
    }
    const user = await this.repo.find(userId);
    if (!user.avatarKey) throw Errors.notFound();
    return new StreamableFile(await this.storage.get(user.avatarKey), { type: user.avatarMime!, disposition: 'inline' });
  }
}
