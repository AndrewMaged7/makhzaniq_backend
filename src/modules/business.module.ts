import { Module } from '@nestjs/common';
import { WarehousesController } from './warehouses/warehouses.controller';
import { WarehousesRepository } from './warehouses/warehouses.repository';
import { WarehousesService } from './warehouses/warehouses.service';
import { CategoriesController } from './categories/categories.controller';
import { CategoriesRepository } from './categories/categories.repository';
import { CategoriesService } from './categories/categories.service';
import { SuppliersController } from './suppliers/suppliers.controller';
import { SuppliersRepository } from './suppliers/suppliers.repository';
import { SuppliersService } from './suppliers/suppliers.service';
import { FilesController } from './files/files.controller';
import { ProductsController } from './products/products.controller';
import { ProductsRepository } from './products/products.repository';
import { ProductsService } from './products/products.service';
import { AdjustmentsService } from './inventory/adjustments.service';
import { ApprovalsService } from './inventory/approvals.service';
import { CountsService } from './inventory/counts.service';
import { InventoryController } from './inventory/inventory.controller';
import { TransactionsController } from './inventory/inventory.controller';
import { AdjustmentsController } from './inventory/inventory.controller';
import { TransfersController } from './inventory/inventory.controller';
import { CountsController } from './inventory/inventory.controller';
import { InventoryRepository } from './inventory/inventory.repository';
import { InventoryService } from './inventory/inventory.service';
import { LedgerService } from './inventory/ledger.service';
import { TransfersService } from './inventory/transfers.service';
import { PurchasingController } from './purchasing/purchasing.controller';
import { PurchasingRepository } from './purchasing/purchasing.repository';
import { PurchasingService } from './purchasing/purchasing.service';
import { NotificationsController, PushTokenController } from './notifications/notifications.controller';
import { DashboardService } from './reports/dashboard.service';
import { DashboardController } from './reports/reports.controller';
import { ReportsController } from './reports/reports.controller';
import { ReportsRepository } from './reports/reports.repository';
import { ReportsService } from './reports/reports.service';
import { BillingController } from './billing/billing.controller';
import { WebhooksController } from './billing/billing.controller';
import { BillingService } from './billing/billing.service';
import { PaymobClient } from './billing/paymob.client';
import { PaymobWebhookService } from './billing/webhook.service';
import { PlatformController } from './platform/platform.controller';
import { SupportAccessController } from './platform/platform.controller';
import { PlatformService } from './platform/platform.service';
import { SupportAccessService } from './platform/support-access.service';
import { HealthController } from './health/health.controller';

/** Phases 3 to 9. Identity (global) and Core (global) provide authentication, tenancy and shared services. */
@Module({
  controllers: [WarehousesController, CategoriesController, SuppliersController, FilesController, ProductsController, InventoryController, TransactionsController, AdjustmentsController, TransfersController, CountsController, PurchasingController, NotificationsController, PushTokenController, DashboardController, ReportsController, BillingController, WebhooksController, PlatformController, SupportAccessController, HealthController],
  providers: [WarehousesRepository, WarehousesService, CategoriesRepository, CategoriesService, SuppliersRepository, SuppliersService, ProductsRepository, ProductsService, AdjustmentsService, ApprovalsService, CountsService, InventoryRepository, InventoryService, LedgerService, TransfersService, PurchasingRepository, PurchasingService, DashboardService, ReportsRepository, ReportsService, BillingService, PaymobClient, PaymobWebhookService, PlatformService, SupportAccessService],
})
export class BusinessModule {}
