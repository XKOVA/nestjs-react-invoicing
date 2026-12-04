import { BadRequestException, ConflictException } from '@nestjs/common';
/** Process-local fixture attempt log; live writes must use durable operation records before RPC. */
export class PreviewAttempts {
  private attempts = new Map<string, { fingerprint: string; result: string }>();
  /** Reuses exact logical work; altered input cannot consume a previously used key. */
  run(
    actor: string,
    key: string,
    fingerprint: string,
    work: () => string,
  ): string {
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(key))
      throw new BadRequestException('A valid Idempotency-Key is required');
    const scope = actor + ':' + key,
      prior = this.attempts.get(scope);
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw new ConflictException('Idempotency key used for different input');
      return prior.result;
    }
    const result = work();
    this.attempts.set(scope, { fingerprint, result });
    return result;
  }
}
