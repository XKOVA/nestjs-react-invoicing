import 'reflect-metadata';
import {
  Catch,
  HttpException,
  Module,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import {
  json,
  static as serveStatic,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { ZodError } from 'zod';
import { assertXKOVAMemberRequestOrigin } from '@xkova/sdk/member-bff';
import { PreviewController } from './preview/preview.controller.js';
import { InvoiceService } from './invoices/invoicing.service.js';
import { SessionService } from './auth/session.service.js';

/** Keeps unexpected exception details and credentials out of browser responses. */
@Catch()
class SafeErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const status =
      error instanceof ZodError
        ? 400
        : error instanceof HttpException
          ? error.getStatus()
          : 500;
    response.status(status).json({
      code: `HTTP_${status}`,
      message:
        error instanceof ZodError
          ? 'Invalid request fields'
          : error instanceof HttpException
            ? error.message
            : 'Request could not be completed',
      requestId: response.getHeader('X-Request-Id') ?? randomUUID(),
    });
  }
}

/** Creates a fixture-only Nest app. No upstream client is instantiated. */
export async function createApp(options: {
  origin: string;
  httpsOptions?: { key: Buffer; cert: Buffer };
  now?: () => number;
  webRoot?: string;
}) {
  @Module({
    controllers: [PreviewController],
    providers: [
      { provide: InvoiceService, useValue: new InvoiceService(options.now) },
      { provide: SessionService, useValue: new SessionService(options.now) },
    ],
  })
  class PreviewModule {}
  const app = await NestFactory.create<NestExpressApplication>(PreviewModule, {
    logger: false,
    bodyParser: false,
    httpsOptions: options.httpsOptions,
  });
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          connectSrc: ["'self'"],
          frameSrc: ["'none'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );
  const rates = new Map<string, { count: number; expires: number }>();
  app.use((req: Request, res: Response, next: () => void) => {
    res.setHeader('X-Request-Id', randomUUID());
    if (req.path.startsWith('/api')) res.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      try {
        assertXKOVAMemberRequestOrigin(req.get('Origin') ?? null, [
          options.origin,
        ]);
      } catch {
        res.status(403).json({
          code: 'ORIGIN_REJECTED',
          message: 'Use the configured application origin',
          requestId: res.getHeader('X-Request-Id'),
        });
        return;
      }
      const now = Date.now();
      for (const [key, rate] of rates)
        if (rate.expires <= now) rates.delete(key);
      const scope = `${req.ip}:${req.path === '/api/preview/login' ? 'login' : 'mutation'}`;
      const rate = rates.get(scope) ?? { count: 0, expires: now + 60_000 };
      rate.count++;
      rates.set(scope, rate);
      if (
        rate.count > (req.path === '/api/preview/login' ? 20 : 100) ||
        rates.size > 10_000
      ) {
        res.setHeader('Retry-After', '60');
        res.status(429).json({
          code: 'RATE_LIMIT',
          message: 'Wait a minute before retrying',
          requestId: res.getHeader('X-Request-Id'),
        });
        return;
      }
    }
    next();
  });
  app.use(json({ limit: '16kb' }));
  app.use(
    (error: unknown, _req: Request, res: Response, next: NextFunction) => {
      if (!error) {
        next();
        return;
      }
      const status = (error as { status?: number }).status === 413 ? 413 : 400;
      res.status(status).json({
        code: `HTTP_${status}`,
        message:
          status === 413 ? 'Request body too large' : 'Invalid JSON body',
        requestId: res.getHeader('X-Request-Id'),
      });
    },
  );
  app.useGlobalFilters(new SafeErrors());
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('invoicing preview application API')
      .setDescription(
        'Synthetic preview only. No live SSO, wallet signing or settlement.',
      )
      .setVersion('0.1.0-preview.1')
      .build(),
  );
  const server = app.getHttpAdapter().getInstance();
  server.get('/api/openapi.json', (_req: Request, res: Response) =>
    res.json(document),
  );
  server.get('/health/live', (_req: Request, res: Response) =>
    res.json({ status: 'ok', mode: 'preview' }),
  );
  server.get('/health/ready', (_req: Request, res: Response) =>
    res.json({
      status: 'ok',
      mode: 'preview',
      persistence: 'ephemeral fixtures',
    }),
  );
  const webRoot = options.webRoot ?? resolve('apps/web/dist');
  app.use(serveStatic(webRoot, { index: false }));
  server.get('/', (_req: Request, res: Response) =>
    res.sendFile(resolve(webRoot, 'index.html')),
  );
  app.enableShutdownHooks();
  await app.init();
  return app;
}
