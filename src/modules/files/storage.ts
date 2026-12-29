import { Injectable } from '@nestjs/common';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../../config/env';

/** Keys are generated server-side. Swap this class for S3/R2 when running more than one server. */
@Injectable()
export class StorageService {
  private file(key: string) {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key)) throw new Error('Invalid storage key');
    return path.resolve(env.storageDir, key);
  }
  async put(key: string, data: Buffer) {
    await mkdir(path.dirname(this.file(key)), { recursive: true });
    await writeFile(this.file(key), data, { flag: 'wx', mode: 0o600 });
  }
  get(key: string) {
    return readFile(this.file(key));
  }
  remove(key: string) {
    return rm(this.file(key), { force: true });
  }
}
