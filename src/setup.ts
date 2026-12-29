import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { env } from './config/env';

/** HTTP hardening shared by the server and the tests, so tests exercise the real pipeline. */
export function configureApp(app: NestExpressApplication) {
  app.use((req: any, res: any, next: () => void) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(helmet());
  if (env.trustProxy) app.set('trust proxy', env.trustProxy);
  app.disable('x-powered-by');
  app.useBodyParser('json', { limit: '256kb' });
  app.enableCors({
    origin: env.corsOrigins.length ? env.corsOrigins : false,
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Organization-Id', 'Idempotency-Key'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  });
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();
}

export function openApiDocument(app: NestExpressApplication) {
  const config = new DocumentBuilder()
    .setTitle('Warehouse Management System API')
    .setDescription('Success: {success,message,data,meta}. Error: {success:false,message,error:{code,details},meta}. See docs/API.md for error codes.')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  return SwaggerModule.createDocument(app, config);
}

export function mountSwagger(app: NestExpressApplication) {
  if (env.swagger) SwaggerModule.setup('api/docs', app, openApiDocument(app));
}
