import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { SessionService } from '../auth/session.service.js';
type BodySchema = Extract<
  Parameters<typeof ApiBody>[0],
  { schema: unknown }
>['schema'];
import {
  loginSchema,
  draftSchema,
  editSchema,
  authorizeSchema,
} from '@starter/contracts';
import { InvoiceService } from '../invoices/invoicing.service.js';
/** Preview-only API; every domain call rechecks server session authority. */
@ApiTags('Synthetic preview')
@Controller('api')
export class PreviewController {
  constructor(
    @Inject(InvoiceService) private readonly domain: InvoiceService,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}

  /** Safe projection; confidential cookies never enter JSON. */
  @Get('auth/session') session(@Req() req: Request) {
    return this.sessions.projection(req.headers.cookie);
  }
  /** Explicitly selects a fixture identity, never a live staff/member session. */
  @Post('preview/login')
  @ApiBody({
    schema: z.toJSONSchema(loginSchema, {
      target: 'openapi-3.0',
    }) as BodySchema,
  })
  login(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader(
      'Set-Cookie',
      this.sessions.login(loginSchema.parse(body).actor, req.headers.cookie),
    );
    return { ok: true };
  }
  /** Revokes only the current fixture session after CSRF validation. */
  @Post('auth/logout') logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.sessions.actor(req);
    res.setHeader('Set-Cookie', this.sessions.logout(req.headers.cookie));
    return { ok: true };
  }
  /** Scope-filtered snapshot; IDs and roles are resolved server-side. */
  @Get('snapshot') snapshot(@Req() req: Request) {
    return this.domain.snapshot(this.sessions.actor(req));
  }
  /** Validates input and simulates one permitted domain transition; grants no real authority. */
  @Post('business/invoices')
  @ApiBody({
    schema: z.toJSONSchema(draftSchema, {
      target: 'openapi-3.0',
    }) as BodySchema,
  })
  create(
    @Req() req: Request,
    @Body() body: unknown,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    this.domain.create(this.sessions.actor(req), draftSchema.parse(body), key);
    return { ok: true };
  }
  /** Validates input and simulates one permitted domain transition; grants no real authority. */
  @Post('business/invoices/:id/edit')
  @ApiBody({
    schema: z.toJSONSchema(editSchema, { target: 'openapi-3.0' }) as BodySchema,
  })
  edit(
    @Req() req: Request,
    @Body() body: unknown,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    this.domain.edit(
      this.sessions.actor(req),
      z.uuid().parse(id),
      editSchema.parse(body),
    );
    return { ok: true };
  }
  /** Validates input and simulates one permitted domain transition; grants no real authority. */
  @Post('business/invoices/:id/issue')
  issue(
    @Req() req: Request,
    @Body() body: unknown,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    z.object({}).strict().parse(body);
    this.domain.issue(this.sessions.actor(req), z.uuid().parse(id), key);
    return { ok: true };
  }
  /** Validates input and simulates one permitted domain transition; grants no real authority. */
  @Post('member/invoices/:id/approve')
  approve(
    @Req() req: Request,
    @Body() body: unknown,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    z.object({}).strict().parse(body);
    this.domain.approve(this.sessions.actor(req), z.uuid().parse(id), key);
    return { ok: true };
  }
  /** Validates input and simulates one permitted domain transition; grants no real authority. */
  @Post('member/invoices/:id/decline')
  decline(
    @Req() req: Request,
    @Body() body: unknown,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    z.object({}).strict().parse(body);
    this.domain.decline(this.sessions.actor(req), z.uuid().parse(id));
    return { ok: true };
  }
  /** Validates input and simulates one permitted domain transition; grants no real authority. */
  @Post('business/invoices/:id/cancel')
  cancel(
    @Req() req: Request,
    @Body() body: unknown,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    z.object({}).strict().parse(body);
    this.domain.cancel(this.sessions.actor(req), z.uuid().parse(id));
    return { ok: true };
  }
  /** Validates input and simulates one permitted domain transition; grants no real authority. */
  @Post('preview/invoices/:id/authorize')
  @ApiBody({
    schema: z.toJSONSchema(authorizeSchema, {
      target: 'openapi-3.0',
    }) as BodySchema,
  })
  authorize(
    @Req() req: Request,
    @Body() body: unknown,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    this.domain.authorize(
      this.sessions.actor(req),
      z.uuid().parse(id),
      authorizeSchema.parse(body),
      key,
    );
    return { ok: true };
  }
  /** Validates input and simulates one permitted domain transition; grants no real authority. */
  @Post('member/funding')
  @ApiBody({
    schema: z.toJSONSchema(z.object({ amount: z.string() }).strict(), {
      target: 'openapi-3.0',
    }) as BodySchema,
  })
  fund(
    @Req() req: Request,
    @Body() body: unknown,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    this.domain.fund(
      this.sessions.actor(req),
      z.object({ amount: z.string() }).strict().parse(body).amount,
      key,
    );
    return { ok: true };
  }
  /** Reads only authorized fixture resources. */
  @Get('invoices/:id')
  detail(
    @Req() req: Request,
    @Body() body: unknown,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    return this.domain.detail(this.sessions.actor(req), z.uuid().parse(id));
  }
  /** Reads only authorized fixture resources. */
  @Get('invoices/:id/receipt')
  receipt(
    @Req() req: Request,
    @Body() body: unknown,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    return this.domain.receipt(this.sessions.actor(req), z.uuid().parse(id));
  }
}
