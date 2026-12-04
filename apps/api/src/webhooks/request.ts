import type { Request } from 'express';

/** Exact bounded wire bytes and the original relevant header names/values. Never log this value. */
export interface OriginalWebhookRequest {
  bytes: Buffer;
  signature: string;
  headers: readonly (readonly [string, string])[];
}

/**
 * Called after Express raw({inflate:false}); compressed/ambiguous requests fail.
 * Captures signature and Content-Type only, excluding cookies and authorization.
 */
export function originalWebhookRequest(
  request: Request,
): OriginalWebhookRequest {
  if (
    !Buffer.isBuffer(request.body) ||
    request.body.length > 64 * 1024 ||
    request.headers['content-encoding']
  )
    throw new Error('Bounded uncompressed raw webhook required');
  const headers: [string, string][] = [];
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    const name = request.rawHeaders[i]!,
      value = request.rawHeaders[i + 1]!;
    if (
      ['xkova-webhook-signature', 'content-type'].includes(name.toLowerCase())
    )
      headers.push([name, value]);
  }
  const signatures = headers.filter(
    ([name]) => name.toLowerCase() === 'xkova-webhook-signature',
  );
  const types = headers.filter(
    ([name]) => name.toLowerCase() === 'content-type',
  );
  if (
    signatures.length !== 1 ||
    signatures[0]![1].length > 4096 ||
    types.length !== 1 ||
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(types[0]![1])
  )
    throw new Error('Unambiguous original webhook headers required');
  const text = request.body.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(request.body))
    throw new Error('UTF-8 webhook bytes required');
  return { bytes: request.body, signature: signatures[0]![1], headers };
}
