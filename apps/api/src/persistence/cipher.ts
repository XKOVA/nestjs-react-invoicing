import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';

const envelopeSchema = z
  .object({
    keyId: z.string(),
    iv: z.string(),
    tag: z.string(),
    ciphertext: z.string(),
  })
  .strict();
/** Authenticated encryption envelope. Keys are external to PostgreSQL; key IDs support overlap during rotation. */
export class RecordCipher {
  constructor(
    private readonly activeKeyId: string,
    private readonly keys: ReadonlyMap<string, Buffer>,
  ) {
    if (
      !keys.has(activeKeyId) ||
      [...keys.values()].some((key) => key.length !== 32)
    )
      throw new Error('AES-256 keys must contain exactly 32 bytes');
  }
  /** Binds encrypted values to their exact store namespace and reference to prevent record swapping. */
  encrypt(value: unknown, binding: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv(
      'aes-256-gcm',
      this.keys.get(this.activeKeyId)!,
      iv,
    );
    cipher.setAAD(Buffer.from(binding));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(value), 'utf8'),
      cipher.final(),
    ]);
    return {
      keyId: this.activeKeyId,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
  }
  /** Authentication, missing-key or parsing failures are terminal; no plaintext fallback is allowed. */
  decrypt<T>(input: unknown, binding: string): T {
    const value = envelopeSchema.parse(input);
    const key = this.keys.get(value.keyId);
    if (!key) throw new Error('Record encryption key unavailable');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(value.iv, 'base64'),
    );
    decipher.setAAD(Buffer.from(binding));
    decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
    return JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(value.ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8'),
    ) as T;
  }
}
