import { Global, Module } from '@nestjs/common';
import { BillingLimits } from './billing/limits.service';
import { FilesService } from './files/files.service';
import { StorageService } from './files/storage';
import { NotificationsDispatcher } from './notifications/notifications.service';

/** Services that both identity and business modules depend on. They depend only on infrastructure. */
@Global()
@Module({
  providers: [BillingLimits, NotificationsDispatcher, StorageService, FilesService],
  exports: [BillingLimits, NotificationsDispatcher, StorageService, FilesService],
})
export class CoreModule {}
