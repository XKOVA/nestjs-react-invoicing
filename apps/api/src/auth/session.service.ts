import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
  createXKOVAMemberCsrfToken,
  readXKOVAMemberCookie,
  serializeXKOVAMemberSessionCookie,
  serializeClearedXKOVAMemberCookie,
  verifyXKOVAMemberCsrfToken,
} from '@xkova/sdk/member-bff';
import { actorProfiles, type Actor, type Session } from '@starter/contracts';
import type { Request } from 'express';

const cookieName = '__Host-invoicing-preview';
type Record = { actor: Actor; expiresAt: number };
/** Preview-only opaque sessions; never accepted as XKOVA or provider credentials. Restart revokes all. */
export class SessionService {
  private records = new Map<string, Record>();
  private csrfSecret = randomBytes(32);
  constructor(private readonly now: () => number = Date.now) {}

  /** Rotates the browser reference when selecting a synthetic fixture member. */
  login(actor: Actor, priorCookie?: string) {
    this.logout(priorCookie);
    this.cleanup();
    const reference = randomBytes(32).toString('base64url');
    this.records.set(reference, { actor, expiresAt: this.now() + 3_600_000 });
    return serializeXKOVAMemberSessionCookie({
      cookieName,
      reference,
      maxAgeSeconds: 3600,
    });
  }
  /** Returns a public projection and a session-bound CSRF token, never a bearer reference. */
  projection(cookie?: string): Session {
    const result = this.resolve(cookie);
    if (!result) return { signedIn: false };
    return {
      signedIn: true,
      actor: result.record.actor,
      displayName: actorProfiles[result.record.actor].label,
      role: actorProfiles[result.record.actor].role,
      mode: 'preview',
      expiresAt: new Date(result.record.expiresAt).toISOString(),
      csrf: createXKOVAMemberCsrfToken({
        sessionReference: result.reference,
        secret: this.csrfSecret,
        now: this.now(),
      }),
    };
  }
  /** Resolves authority solely from the opaque cookie and enforces CSRF on mutations. */
  actor(request: Request): Actor {
    const result = this.resolve(request.headers.cookie);
    if (!result)
      throw new UnauthorizedException('Select a preview member to continue');
    if (
      !['GET', 'HEAD'].includes(request.method) &&
      !verifyXKOVAMemberCsrfToken({
        token: request.get('X-CSRF-Token') ?? '',
        sessionReference: result.reference,
        secret: this.csrfSecret,
        now: this.now(),
      })
    )
      throw new ForbiddenException(
        'Refresh your session before retrying this action',
      );
    return result.record.actor;
  }
  /** Deletes the exact fixture session. Other browsers remain independent. */
  logout(cookie?: string): string {
    const reference = readXKOVAMemberCookie(cookie ?? null, cookieName);
    if (reference) this.records.delete(reference);
    return serializeClearedXKOVAMemberCookie(cookieName);
  }
  private resolve(cookie?: string) {
    this.cleanup();
    const reference = readXKOVAMemberCookie(cookie ?? null, cookieName);
    const record = reference ? this.records.get(reference) : undefined;
    return reference && record ? { reference, record } : null;
  }
  private cleanup() {
    for (const [key, record] of this.records)
      if (record.expiresAt <= this.now()) this.records.delete(key);
  }
}
