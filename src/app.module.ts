import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { AccessGuard } from './common/access.guard';
import { CanonicalIdPipe, EnvelopeInterceptor, ErrorFilter, validationPipe } from './common/http';
import { RateLimitGuard, RateLimitModule } from './common/rate-limit';
import { DatabaseModule } from './database/prisma.service';
import { JobsModule } from './jobs/jobs.service';
import { AuditModule } from './modules/audit/audit.service';
import { BusinessModule } from './modules/business.module';
import { CoreModule } from './modules/core.module';
import { IdentityModule } from './modules/identity.module';

@Module({
  imports: [DatabaseModule, RateLimitModule, JobsModule, AuditModule, CoreModule, IdentityModule, BusinessModule],
  providers: [
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: AccessGuard },
    { provide: APP_INTERCEPTOR, useClass: EnvelopeInterceptor },
    { provide: APP_FILTER, useClass: ErrorFilter },
    { provide: APP_PIPE, useClass: CanonicalIdPipe },
    { provide: APP_PIPE, useFactory: validationPipe },
  ],
})
export class AppModule {}
