import { AllowLapsed } from '../../common/decorators';
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can, Public, RateLimit } from '../../common/decorators';
import { Idempotent } from '../../common/idempotency';
import { UuidPipe } from '../../common/pagination';
import { CheckoutDto, InvoiceQuery, WebhookQuery } from './billing.dto';
import { BillingService } from './billing.service';
import { PaymobWebhookService } from './webhook.service';

@ApiTags('Subscriptions')
@Controller('subscriptions')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Can() @Get('plans')
  plans() {
    return this.billing.plans();
  }

  @Can('subscription.read') @Get('current')
  current(@Tenant() t: TenantContext) {
    return this.billing.current(t);
  }

  @AllowLapsed() @Can('subscription.manage') @Idempotent() @RateLimit(20, 3600) @Post('checkout')
  checkout(@Tenant() t: TenantContext, @Body() dto: CheckoutDto, @Meta() m: RequestMeta) {
    return this.billing.checkout(t, dto, m);
  }

  @AllowLapsed() @Can('subscription.manage') @Post('cancel') @HttpCode(200)
  cancel(@Tenant() t: TenantContext, @Meta() m: RequestMeta) {
    return this.billing.setCancel(t, true, m);
  }

  @AllowLapsed() @Can('subscription.manage') @Post('resume') @HttpCode(200)
  resume(@Tenant() t: TenantContext, @Meta() m: RequestMeta) {
    return this.billing.setCancel(t, false, m);
  }

  @Can('subscription.read') @Get('invoices')
  invoices(@Tenant() t: TenantContext, @Query() q: InvoiceQuery) {
    return this.billing.invoices(t, q);
  }

  @Can('subscription.read') @Get('invoices/:id')
  invoice(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string) {
    return this.billing.invoice(t, id);
  }

  @Can('subscription.read') @Get('invoices/:id/pdf')
  invoicePdf(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string) {
    return this.billing.invoicePdf(t, id);
  }

  @AllowLapsed() @Can('subscription.manage') @Get('payment-methods')
  methods(@Tenant() t: TenantContext) {
    return this.billing.paymentMethods(t);
  }

  @AllowLapsed() @Can('subscription.manage') @Patch('payment-methods/:id/default')
  setDefault(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string) {
    return this.billing.setDefaultMethod(t, id);
  }

  @AllowLapsed() @Can('subscription.manage') @Delete('payment-methods/:id')
  remove(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Meta() m: RequestMeta) {
    return this.billing.removeMethod(t, id, m);
  }
}

@ApiTags('Webhooks')
@Controller('billing/webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: PaymobWebhookService) {}

  /** Authenticated by the HMAC signature. The raw object is validated there, not by a DTO. */
  @Public() @Post('paymob') @HttpCode(200)
  paymob(@Body() body: Record<string, unknown>, @Query() q: WebhookQuery) {
    return this.webhooks.handle(body, q.hmac);
  }
}
