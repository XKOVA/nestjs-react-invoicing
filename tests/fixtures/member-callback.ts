import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import type { StoredXKOVAMemberSession } from '@xkova/sdk/member-bff';
import { HelperStore } from '../../apps/api/src/persistence/helper-store.js';
import { RecordCipher } from '../../apps/api/src/persistence/cipher.js';

/** Reads only the original observed callback's encrypted records; never selects the latest session. */
export async function readCommittedMemberCallback(
  pool: Pool,
  settings: { starter: string; origin: string; encryptionKey: Buffer },
  provider: string,
  callbackUrl: string,
) {
  const state = new URL(callbackUrl, settings.origin).searchParams.get('state');
  if (!state) throw new Error('The original callback state is required');
  const cipher = new RecordCipher(
    'current',
    new Map([['current', settings.encryptionKey]]),
  );
  const callbacks = new HelperStore<{
    expiresAt: number;
    transactionKey: string;
    callbackUrl: string;
    enrollment?: {
      accountHolderId: string;
      applicationId: string;
      applicationConfigVersion: number;
      providerNamespace: string;
      subjectHash: string;
      assurance: { nonceBound: boolean };
    };
  }>(pool, `${settings.starter}:callback-recovery`, cipher);
  const callback = await callbacks.get(
    `${provider}:${createHash('sha256').update(state).digest('hex')}`,
  );
  if (
    !callback ||
    callback.callbackUrl !== new URL(callbackUrl, settings.origin).href
  )
    throw new Error('The original callback checkpoint is missing');
  const transactions = new HelperStore<{
    expiresAt: number;
    status: string;
    sessionReference: string;
  }>(pool, `${settings.starter}:${provider}:authorization`, cipher);
  const transaction = await transactions.get(callback.transactionKey);
  if (!transaction || transaction.status !== 'completed')
    throw new Error('The original callback is not committed');
  const sessions = new HelperStore<
    StoredXKOVAMemberSession<{ provider: string; subjectHash?: string }>
  >(pool, `${settings.starter}:sandbox:sessions`, cipher);
  const session = await sessions.get(transaction.sessionReference);
  if (!session) throw new Error('The original committed session is missing');
  return {
    callback,
    transaction,
    session,
    reference: transaction.sessionReference,
  };
}

/** Test-only transport fault: discard a callback response after its real handler commits. */
export function dropCompletedCallbackResponse(
  expectedUrl: string,
  onDrop: (status: number) => void,
) {
  return (incoming: IncomingMessage, response: ServerResponse) => {
    if (incoming.url !== expectedUrl)
      throw new Error('Only the original callback may be dropped');
    response.end = (() => {
      onDrop(response.statusCode);
      response.destroy();
      return response;
    }) as typeof response.end;
  };
}
