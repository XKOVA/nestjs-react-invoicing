import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import supertest from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { createApp } from '../../apps/api/src/app.js';
const origin = 'https://localhost:3444';
let app: INestApplication, cookie: string, csrf: string;
async function login(actor: string) {
  const r = await supertest(app.getHttpServer())
    .post('/api/preview/login')
    .set('Origin', origin)
    .send({ actor })
    .expect(201);
  const c = (r.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
  const s = await supertest(app.getHttpServer())
    .get('/api/auth/session')
    .set('Cookie', c);
  return {
    cookie: c,
    csrf: s.body.csrf,
    header: (r.headers['set-cookie'] as unknown as string[])[0]!,
  };
}
beforeAll(async () => {
  app = await createApp({ origin });
  await app.listen(0, '127.0.0.1');
  ({ cookie, csrf } = await login('merchant'));
});
afterAll(() => app.close());
describe('HTTP authority and preview isolation', () => {
  it('uses a unique host-only cookie, safe projection and strict response headers', async () => {
    const r = await login('merchant');
    expect(r.header).toContain('__Host-invoicing-preview');
    for (const text of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/'])
      expect(r.header).toContain(text);
    expect(r.header).not.toContain('Domain=');
    const s = await supertest(app.getHttpServer())
      .get('/api/auth/session')
      .set('Cookie', cookie)
      .expect(200);
    expect(s.body).not.toHaveProperty('refreshToken');
    expect(s.headers['cache-control']).toBe('no-store');
    expect(s.headers['content-security-policy']).toContain(
      "connect-src 'self'",
    );
    expect(
      (
        await supertest(app.getHttpServer())
          .get('/api/auth/session')
          .set('Cookie', '__Host-sps-preview=' + 'a'.repeat(43))
      ).body.signedIn,
    ).toBe(false);
  });
  it('rejects unauthenticated reads, cross-origin/missing-CSRF mutations and forged role claims', async () => {
    await supertest(app.getHttpServer()).get('/api/snapshot').expect(401);
    await supertest(app.getHttpServer())
      .post('/api/business/invoices')
      .set('Origin', 'https://evil.example')
      .set('Cookie', cookie)
      .send({})
      .expect(403);
    await supertest(app.getHttpServer())
      .post('/api/business/invoices')
      .set('Origin', origin)
      .set('Cookie', cookie)
      .send({})
      .expect(403);
    await supertest(app.getHttpServer())
      .post('/api/preview/login')
      .set('Origin', origin)
      .send({ actor: 'merchant', role: 'admin' })
      .expect(400);
  });
  it('bounds bodies and returns errors without echoing synthetic secret markers', async () => {
    const r = await supertest(app.getHttpServer())
      .post('/api/business/invoices')
      .set('Origin', origin)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ unexpected: 'SPS_SECRET_SENTINEL'.repeat(2000) }))
      .expect(413);
    expect(JSON.stringify(r.body)).not.toContain('SPS_SECRET_SENTINEL');
  });
  it('enforces scope through actual HTTP resource IDs and deduplicates submission', async () => {
    const send = () =>
      supertest(app.getHttpServer())
        .post('/api/business/invoices')
        .set('Origin', origin)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .set('Idempotency-Key', 'http-operation-attempt')
        .send({
          reference: 'INV-HTTP',
          description: 'HTTP test',
          payer: 'alice',
          lines: [{ description: 'Line', quantity: '1', total: '25' }],
        });
    await send().expect(201);
    await send().expect(201);
    const state = (
      await supertest(app.getHttpServer())
        .get('/api/snapshot')
        .set('Cookie', cookie)
    ).body;
    expect(state.invoices).toHaveLength(1);
    const other = await login('bob');
    await supertest(app.getHttpServer())
      .get('/api/invoices/' + state.invoices[0].id)
      .set('Cookie', other.cookie)
      .expect(404);
  });
  it('requires no upstream traffic and revokes the exact session on logout', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('No upstreams'));
    try {
      await supertest(app.getHttpServer())
        .get('/api/snapshot')
        .set('Cookie', cookie)
        .expect(200);
      await supertest(app.getHttpServer())
        .post('/api/auth/logout')
        .set('Origin', origin)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .send({})
        .expect(201);
      await supertest(app.getHttpServer())
        .get('/api/snapshot')
        .set('Cookie', cookie)
        .expect(401);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
});
