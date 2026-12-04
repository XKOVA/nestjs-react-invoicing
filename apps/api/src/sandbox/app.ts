import 'reflect-metadata';
import { createHmac, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpCode,
  Module,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  json,
  raw,
  static as serveStatic,
  type Request,
  type Response,
  type NextFunction,
} from 'express';
import helmet from 'helmet';
import pg from 'pg';
import { z } from 'zod';
import { XKOVAApiError } from '@xkova/sdk';
import {
  assertXKOVAMemberRequestOrigin,
  readXKOVAMemberCallbackFlow,
  XKOVAMemberAuthorizationTerminalError,
  serializeClearedXKOVAMemberCookie,
  type XKOVAMemberResources,
} from '@xkova/sdk/member-bff';
import { liveDraftInput, liveId } from '@starter/contracts';
import { OidcPasskeyRequiredError } from '../auth/oidc.js';
import { RecordCipher } from '../persistence/cipher.js';
import { SandboxInvoiceStore } from './invoice-store.js';
import { SandboxFunding } from './funding.js';
import { SandboxInvoices } from './invoices.js';
import { SandboxMemberAuth } from './member-auth.js';
import { SandboxEvents } from './events.js';
import { originalWebhookRequest } from '../webhooks/request.js';
import { createSandboxLifecycle } from './lifecycle.js';
import { SandboxErrors, describeFailure, trackClientAbort } from './errors.js';
import { projectChainReadiness } from './wallet-readiness.js';
import type { SandboxSettings } from './config.js';

const empty = z.object({}).strict();
const walletId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
type MemberWallet = Awaited<
  ReturnType<XKOVAMemberResources['self']['wallets']>
>['data'][number];
/** Apply the same ownership check to list and readiness routes before projecting any wallet fields. */
function ownedWallets(wallets: MemberWallet[], accountHolderId: string) {
  if (wallets.some((wallet) => wallet.account_holder_id !== accountHolderId))
    throw new HttpException('Wallet ownership rejected', 403);
  return wallets.map((wallet) => ({
    id: wallet.id,
    address: wallet.address,
    chainId: String(wallet.chain_id),
    state: wallet.state,
    monitoringStatus: wallet.monitoring_status,
  }));
}
/** Creates a real sandbox BFF with no fixture routes or preview service instance. PostgreSQL must already be migrated. */
export async function createSandboxApp(
  settings: SandboxSettings,
  httpsOptions: { key: Buffer; cert: Buffer } | undefined,
  options: { fetchImpl?: typeof fetch } = {},
) {
  const pool = new pg.Pool({
    connectionString: settings.databaseUrl,
    max: 8,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  const auth = new SandboxMemberAuth(settings, pool, options.fetchImpl);
  const funding = new SandboxFunding(settings, pool, auth, options.fetchImpl);
  const invoices = new SandboxInvoices(
    settings,
    new SandboxInvoiceStore(
      pool,
      new RecordCipher(
        'current',
        new Map([['current', settings.encryptionKey]]),
      ),
    ),
    options.fetchImpl,
  );
  const events = settings.webhookSecret
    ? new SandboxEvents(settings, pool, options.fetchImpl)
    : undefined;
  const lifecycle = createSandboxLifecycle({
    worker: events,
    closePool: () => pool.end(),
  });
  try {
    await events?.initialize();
    await pool.query('SELECT namespace FROM helper_records LIMIT 0');
    await pool.query('SELECT id FROM sandbox_invoices LIMIT 0');
    await auth.initialize();
  } catch {
    await lifecycle.drain();
    throw new Error(
      'Sandbox registration or persistence preflight failed; check the private configuration and migrations',
    );
  }

  @Controller('api')
  class SandboxController {
    @Get('runtime')
    runtime() {
      return {
        mode: 'sandbox',
        evidence: 'sandbox',
        starter: settings.starter,
        providers: settings.providers.map((provider) => provider.id),
        identity: 'member',
        apiOrigin: settings.apiUrl,
        workspaceId: settings.workspaceId,
        requesterRole: 'current-member-only',
        realSigning: 'controlled-member-action',
      };
    }
    @Get('live/session')
    session(@Req() request: Request) {
      empty.parse(request.query);
      return auth.projection(request.headers.cookie);
    }
    @Post('auth/:provider/start')
    async begin(
      @Param('provider') provider: string,
      @Req() request: Request,
      @Res() response: Response,
    ) {
      empty.parse(request.body ?? {});
      const start = await auth.begin(provider, request.headers.cookie);
      response.setHeader('Set-Cookie', start.cookie);
      response.json({ authorizationUrl: start.url });
    }
    @Get('auth/:provider/callback')
    async callback(
      @Param('provider') provider: string,
      @Req() request: Request,
      @Res() response: Response,
    ) {
      const result = await auth.complete(
        provider,
        new URL(request.originalUrl, settings.origin).href,
        request.headers.cookie,
      );
      if (result.cookie)
        response.setHeader(
          'Set-Cookie',
          result.complete ? [result.cookie, result.clearedFlow] : result.cookie,
        );
      response.redirect(
        303,
        result.complete
          ? '/'
          : `/?auth=${result.recoverable ? 'recoverable' : 'failed'}&provider=${encodeURIComponent(provider)}`,
      );
    }
    @Post('auth/:provider/retry')
    async retry(
      @Param('provider') provider: string,
      @Req() request: Request,
      @Res() response: Response,
    ) {
      empty.parse(request.body ?? {});
      const result = await auth.retry(provider, request.headers.cookie);
      if (result.cookie)
        response.setHeader(
          'Set-Cookie',
          result.complete ? [result.cookie, result.clearedFlow] : result.cookie,
        );
      response
        .status(result.complete ? 200 : 503)
        .json({ complete: result.complete });
    }
    @Post('live/session/refresh')
    refresh(@Req() request: Request) {
      empty.parse(request.body ?? {});
      return auth.refresh(request);
    }
    @Post('live/logout')
    async logout(@Req() request: Request, @Res() response: Response) {
      empty.parse(request.body ?? {});
      const cookie = await auth.logout(request);
      response.setHeader('Set-Cookie', [
        cookie,
        ...settings.providers.map((provider) => auth.clearFlow(provider.id)),
      ]);
      response.json({ ok: true });
    }
    @Get('live/profile')
    async profile(@Req() request: Request) {
      empty.parse(request.query);
      const resolved = await auth.require(request);
      const profile = await resolved.resources.self.profile();
      if (profile.id !== resolved.session.accountHolderId)
        throw new HttpException('Member binding rejected', 403);
      return {
        accountHolderId: profile.id,
        state: profile.state,
        requesterRole: 'application-member',
      };
    }
    @Get('live/wallets')
    async wallets(@Req() request: Request) {
      empty.parse(request.query);
      const resolved = await auth.require(request);
      const wallets = await resolved.resources.self.wallets();
      return {
        wallets: ownedWallets(wallets.data, resolved.session.accountHolderId),
      };
    }
    @Get('live/wallets/:id')
    async wallet(@Param('id') id: string, @Req() request: Request) {
      walletId.parse(id);
      const list = await this.wallets(request);
      const wallet = list.wallets.find((wallet) => wallet.id === id);
      if (!wallet) throw new HttpException('Wallet not found', 404);
      return wallet;
    }
    @Get('live/readiness')
    async readiness(@Req() request: Request) {
      empty.parse(request.query);
      const resolved = await auth.require(request);
      const wallet = await resolved.resources.self.walletReadiness();
      const wallets = ownedWallets(
        wallet.wallets,
        resolved.session.accountHolderId,
      );
      return {
        wallet: {
          // Aggregate only: it reads provisioning while any one chain lags. Actions gate on `chains`.
          status: wallet.status,
          wallets,
          chains: projectChainReadiness(
            wallet,
            new Set(wallets.map((owned) => owned.id)),
          ),
        },
        action: await resolved.resources.self.actionReadiness(),
      };
    }
    @Post('live/wallets/provision')
    provision(@Req() request: Request) {
      empty.parse(request.body ?? {});
      return auth.ensureWallet(request);
    }
    @Get('live/balances')
    async balances(@Req() request: Request, @Res() response: Response) {
      empty.parse(request.query);
      const resolved = await auth.require(request);
      try {
        return response.json(await resolved.resources.self.balance());
      } catch (error) {
        if (
          !(error instanceof XKOVAApiError) ||
          error.status !== 503 ||
          error.code !== 'service_unavailable'
        )
          throw error;
        const retryAfter = error.retryAfter;
        if (
          retryAfter &&
          (/^\d{1,10}$/.test(retryAfter) ||
            (Number.isFinite(Date.parse(retryAfter)) &&
              new Date(retryAfter).toUTCString() === retryAfter))
        )
          response.setHeader('Retry-After', retryAfter);
        return response.status(503).json({
          code: 'service_unavailable',
          message:
            'Your wallet balance is not ready yet. Wait before refreshing.',
          requestId: response.getHeader('X-Request-Id'),
        });
      }
    }
    @Get('live/funding')
    async savedFunding(@Req() request: Request) {
      empty.parse(request.query);
      return funding.current(request);
    }
    @Post('live/funding')
    async fund(@Req() request: Request, @Body() body: unknown) {
      const input = z
        .object({
          reference: z.uuid(),
          tokenId: z.uuid(),
          amount: z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,2})?$/),
        })
        .strict()
        .parse(body);
      return funding.fund(request, input);
    }
    @Get('live/assets')
    async assets(@Req() request: Request) {
      empty.parse(request.query);
      return { assets: await invoices.assets(await auth.require(request)) };
    }
    @Get('live/invoices')
    async listInvoices(@Req() request: Request) {
      empty.parse(request.query);
      return { invoices: await invoices.list(await auth.require(request)) };
    }
    @Get('live/invoices/:id')
    async invoice(@Param('id') id: string, @Req() request: Request) {
      liveId.parse(id);
      empty.parse(request.query);
      return invoices.read(await auth.require(request), id);
    }
    @Get('live/invoices/:id/receipt')
    async receipt(@Param('id') id: string, @Req() request: Request) {
      liveId.parse(id);
      empty.parse(request.query);
      const invoice = await invoices.read(await auth.require(request), id);
      if (invoice.payment?.status !== 'confirmed')
        throw new HttpException('This exact payment has not confirmed', 409);
      return invoice;
    }
    @Post('live/invoices')
    async draft(@Req() request: Request, @Body() body: unknown) {
      const key = z.uuid().parse(request.get('Idempotency-Key'));
      return invoices.create(
        await auth.require(request, true),
        liveDraftInput.parse(body),
        key,
      );
    }
    @Post('live/invoices/:id/edit')
    async edit(
      @Param('id') id: string,
      @Req() request: Request,
      @Body() body: unknown,
    ) {
      liveId.parse(id);
      const input = liveDraftInput
        .extend({ revision: z.number().int().positive() })
        .parse(body);
      const { revision, ...draft } = input;
      return invoices.edit(
        await auth.require(request, true),
        id,
        draft,
        revision,
      );
    }
    @Post('live/invoices/:id/issue')
    async issue(
      @Param('id') id: string,
      @Req() request: Request,
      @Body() body: unknown,
    ) {
      liveId.parse(id);
      const { revision } = z
        .object({ revision: z.number().int().positive() })
        .strict()
        .parse(body);
      return invoices.issue(await auth.require(request, true), id, revision);
    }
    @Post('live/invoices/:id/:decision')
    async decide(
      @Param('id') id: string,
      @Param('decision') decision: string,
      @Req() request: Request,
    ) {
      liveId.parse(id);
      empty.parse(request.body ?? {});
      const action = z.enum(['approve', 'decline', 'cancel']).parse(decision);
      return invoices.decide(await auth.require(request, true), id, action);
    }
    @Get('live/invoices/:id/payment/recovery')
    recovery(@Param('id') id: string, @Req() request: Request) {
      liveId.parse(id);
      return auth
        .require(request)
        .then((context) => invoices.recovery(context, id));
    }
    @Post('live/invoices/:id/payment/cancel')
    @HttpCode(200)
    async cancelPayment(@Param('id') id: string, @Req() request: Request) {
      liveId.parse(id);
      empty.parse(request.body ?? {});
      return invoices.cancelPayment(await auth.require(request, true), id);
    }
    @Post('live/invoices/:id/signing/start')
    @HttpCode(200)
    async sign(
      @Param('id') id: string,
      @Req() request: Request,
      @Res() response: Response,
    ) {
      liveId.parse(id);
      empty.parse(request.body ?? {});
      const payment = await invoices.signingPayment(
        await auth.require(request, true),
        id,
      );
      const start = await auth.beginPaymentAction(request, payment);
      response.setHeader('Set-Cookie', start.cookie);
      response.json({ authorizationUrl: start.url });
    }
    @Get('member-actions/:provider/callback')
    async actionCallback(
      @Param('provider') provider: string,
      @Req() request: Request,
      @Res() response: Response,
    ) {
      const callbackUrl = new URL(request.originalUrl, settings.origin).href;
      try {
        const result = await auth.completePaymentAction(
          provider,
          callbackUrl,
          request.headers.cookie,
        );
        response.setHeader('Set-Cookie', result.cookie);
        response.redirect(303, result.url);
      } catch (error) {
        const flow = readXKOVAMemberCallbackFlow({
          callbackUrl,
          cookieHeader: request.headers.cookie ?? null,
          cookiePrefix: `__Host-${settings.starter}-action`,
        });
        if (error instanceof XKOVAMemberAuthorizationTerminalError && flow) {
          response.setHeader(
            'Set-Cookie',
            serializeClearedXKOVAMemberCookie(flow.cookieName),
          );
          response.redirect(
            303,
            `/?action=failed&provider=${encodeURIComponent(provider)}`,
          );
          return;
        }
        if (error instanceof HttpException && error.getStatus() < 500)
          throw error;
        if (!flow)
          throw new HttpException(
            'The original action browser binding is missing',
            400,
          );
        const providerParam = encodeURIComponent(provider);
        if (error instanceof OidcPasskeyRequiredError) {
          response.redirect(
            303,
            `/?action=passkey-required&provider=${providerParam}`,
          );
          return;
        }
        const recoverable = await auth
          .canRecoverPaymentAction(provider, flow.state)
          .catch(() => false);
        response.redirect(
          303,
          recoverable
            ? `/?action=recoverable&provider=${providerParam}&flow=${encodeURIComponent(flow.state)}`
            : `/?action=failed&provider=${providerParam}`,
        );
      }
    }
    @Post('member-actions/:provider/retry')
    @HttpCode(200)
    async retryAction(
      @Param('provider') provider: string,
      @Req() request: Request,
      @Body() body: unknown,
      @Res() response: Response,
    ) {
      const { state } = z
        .object({ state: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
        .strict()
        .parse(body);
      const result = await auth.retryPaymentAction(request, provider, state);
      response.setHeader('Set-Cookie', result.cookie);
      response.json({ authorizationUrl: result.url });
    }
    @Get('live/consents')
    async consents(@Req() request: Request) {
      empty.parse(request.query);
      const resolved = await auth.require(request);
      const result = await resolved.resources.self.consents();
      if (result.account_holder_id !== resolved.session.accountHolderId)
        throw new HttpException('Consent ownership rejected', 403);
      return {
        current: result.consents_current,
        policies: result.current_policies.map((policy) => ({
          type: policy.policy_type,
          version: policy.version,
          url: policy.url,
          required: policy.required,
        })),
        missing: result.missing_consents.map((policy) => ({
          type: policy.policy_type,
          version: policy.version,
        })),
      };
    }
    @Post('live/consents')
    async acceptConsents(@Req() request: Request, @Body() body: unknown) {
      const input = z
        .object({
          accepted: z
            .array(
              z
                .object({
                  type: z.enum(['tos', 'privacy', 'marketing']),
                  version: z.string().min(1).max(100),
                })
                .strict(),
            )
            .min(1)
            .max(3),
        })
        .strict()
        .parse(body);
      const resolved = await auth.require(request, true);
      const current = await this.consents(request);
      if (
        input.accepted.some(
          (policy) =>
            !current.policies.some(
              (existing) =>
                existing.type === policy.type &&
                existing.version === policy.version,
            ),
        )
      )
        throw new HttpException(
          'Policy version changed; review the current documents',
          409,
        );
      await resolved.resources.self.acceptConsents({
        accepted: input.accepted.map((policy) => ({
          policy_type: policy.type,
          version: policy.version,
          source: 'invoicing-starter',
        })),
      });
      return this.consents(request);
    }
    @Get('live/activity')
    async activity(@Req() request: Request) {
      const { cursor } = z
        .object({ cursor: z.string().min(1).max(2048).optional() })
        .strict()
        .parse(request.query);
      const resolved = await auth.require(request);
      return resolved.resources.self.transactions({
        limit: 20,
        ...(cursor ? { cursor } : {}),
      });
    }
  }
  @Module({
    controllers: [SandboxController],
    providers: [{ provide: 'sandbox-lifecycle', useValue: lifecycle }],
  })
  class SandboxModule {}
  let app: NestExpressApplication;
  try {
    app = await NestFactory.create<NestExpressApplication>(SandboxModule, {
      logger: false,
      bodyParser: false,
      httpsOptions,
    });
  } catch {
    await lifecycle.drain();
    throw new Error('Sandbox HTTP initialization failed');
  }
  app.disable('x-powered-by');
  app.use(
    helmet({
      referrerPolicy: { policy: 'no-referrer' },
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
  app.use(
    '/api/webhooks/xkova',
    raw({ type: 'application/json', limit: '64kb', inflate: false }),
    async (request: Request, response: Response) => {
      response.setHeader('Cache-Control', 'no-store');
      if (
        !events ||
        request.method !== 'POST' ||
        request.path !== '/' ||
        Object.keys(request.query).length
      ) {
        response.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      try {
        const original = originalWebhookRequest(request);
        await events.receive(
          original.bytes,
          original.signature,
          original.headers,
        );
        response.status(202).json({ accepted: true });
      } catch {
        response.status(400).json({
          code: 'WEBHOOK_REJECTED',
          message: 'Webhook signature, scope or event rejected',
        });
      }
    },
  );
  app.use((request: Request, response: Response, next: () => void) => {
    response.setHeader('X-Request-Id', randomUUID());
    trackClientAbort(request, response);
    if (request.path.startsWith('/api'))
      response.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      try {
        assertXKOVAMemberRequestOrigin(request.get('Origin') ?? null, [
          settings.origin,
        ]);
      } catch {
        response.status(403).json({
          code: 'ORIGIN_REJECTED',
          message: 'Use the configured application origin',
          requestId: response.getHeader('X-Request-Id'),
        });
        return;
      }
    }
    next();
  });
  app.use(async (request: Request, response: Response, next: () => void) => {
    if (!request.path.startsWith('/api')) {
      next();
      return;
    }
    const login = /^\/api\/auth\/[^/]+\/(start|retry)$/.test(request.path);
    const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    const window = Math.floor(Date.now() / 60000);
    const scope = createHmac('sha256', settings.csrfSecret)
      .update(
        JSON.stringify([
          request.ip,
          login ? 'login' : mutation ? 'mutation' : 'read',
          window,
        ]),
      )
      .digest('hex');
    try {
      const result = await pool.query(
        'INSERT INTO sandbox_request_limits(scope,count,expires_at) VALUES($1,1,$2) ON CONFLICT(scope) DO UPDATE SET count=sandbox_request_limits.count+1 RETURNING count',
        [scope, new Date((window + 2) * 60000)],
      );
      if (result.rows[0].count > (login ? 20 : mutation ? 60 : 240)) {
        response.setHeader('Retry-After', '60');
        response.status(429).json({
          code: 'RATE_LIMIT',
          message: 'Wait a minute before retrying the existing state',
          requestId: response.getHeader('X-Request-Id'),
        });
        return;
      }
      next();
    } catch (error) {
      process.stderr.write(
        `${JSON.stringify({ event: 'request_failed', method: request.method, route: request.path, status: 503, failure: 'local', stage: 'request_limit', ...describeFailure(error), requestId: response.getHeader('X-Request-Id') })}\n`,
      );
      response.status(503).json({
        code: 'LIMIT_UNAVAILABLE',
        message:
          'Request protection is unavailable; retry the existing state later',
        requestId: response.getHeader('X-Request-Id'),
      });
    }
  });
  app.use(json({ limit: '16kb' }));
  app.use(
    (
      error: unknown,
      _request: Request,
      response: Response,
      next: NextFunction,
    ) => {
      if (!error) {
        next();
        return;
      }
      const status = (error as { status?: number }).status === 413 ? 413 : 400;
      response.status(status).json({
        code: `HTTP_${status}`,
        message:
          status === 413 ? 'Request body too large' : 'Invalid JSON body',
        requestId: response.getHeader('X-Request-Id'),
      });
    },
  );
  app.useGlobalFilters(
    new SandboxErrors(undefined, (cookie) => auth.endSession(cookie)),
  );
  const server = app.getHttpAdapter().getInstance();
  server.get('/health/live', (_request: Request, response: Response) =>
    response.json({ status: 'ok', mode: 'sandbox' }),
  );
  server.get('/health/ready', async (_request: Request, response: Response) => {
    try {
      await pool.query('SELECT 1');
      response.json({
        status: 'ok',
        mode: 'sandbox',
        persistence: 'postgresql',
      });
    } catch {
      response.status(503).json({ status: 'unavailable', mode: 'sandbox' });
    }
  });
  const webRoot = resolve('apps/web/dist');
  server.get('/index.html', (_request: Request, response: Response) =>
    response.redirect(303, '/'),
  );
  app.use(serveStatic(webRoot, { index: false }));
  server.get('/', (_request: Request, response: Response) =>
    response.sendFile(resolve(webRoot, 'sandbox.html')),
  );
  app.close = lifecycle.wrapClose(app.close.bind(app));
  app.enableShutdownHooks();
  await lifecycle.initialize(
    () => app.init(),
    () => app.close(),
  );
  return app;
}
