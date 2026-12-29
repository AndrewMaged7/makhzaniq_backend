import { BillingInterval } from '@prisma/client';
import { IsIn, IsISO8601, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export class CheckoutDto {
  @IsString() @MaxLength(30) planCode: string;
  @IsIn(['MONTHLY', 'YEARLY']) interval: BillingInterval;
  @IsOptional() @Matches(/^\+?[0-9]{8,15}$/) phone?: string;
}

export class InvoiceQuery extends PageQuery {
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @IsIn(['PENDING', 'PAID', 'FAILED', 'REFUNDED', 'VOID']) status?: 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED' | 'VOID';
}

export class WebhookQuery {
  @IsOptional() @IsString() @MaxLength(200) hmac?: string;
}
