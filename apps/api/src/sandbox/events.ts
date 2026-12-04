import { z } from 'zod';
import { XKOVAClient } from '@xkova/sdk';
import {
  verifyWebhookSignature,
  type WebhookEventType,
} from '@xkova/sdk/webhook';
import type { Pool } from 'pg';
import { RecordCipher } from '../persistence/cipher.js';
import { WebhookObservations } from '../webhooks/observations.js';
import { WebhookInbox } from '../webhooks/inbox.js';
import type { OriginalWebhookRequest } from '../webhooks/request.js';
import type { SandboxSettings } from './config.js';

export const paymentEventTypes = [
  'payment.created',
  'payment.blocked',
  'payment.cancelled',
  'payment.confirmed',
  'payment.failed',
] as const satisfies readonly WebhookEventType[];
const hint = z.object({
  id: z.string().min(1).max(200),
  type: z.enum(paymentEventTypes),
  version: z.string().min(1),
  created_at: z.iso.datetime(),
  environment: z.literal('sandbox').optional(),
  resource_type: z.literal('payment'),
  resource_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  actor: z.object({ type: z.string() }),
  data: z.record(z.string(), z.unknown()),
});
type Observation = {
  expiresAt: number;
  paymentId: string;
  status: string;
  transactionHash: string | null;
};

/** Signed payment hints trigger public SDK reads; no event status, balance or authority is applied. */
export class SandboxEvents {
  private readonly client: XKOVAClient;
  private readonly inbox: WebhookInbox;
  private readonly observations: WebhookObservations<Observation>;
  private current: Promise<void> | undefined;
  constructor(
    private readonly settings: SandboxSettings,
    private readonly pool: Pool,
    fetchImpl?: typeof fetch,
  ) {
    if (
      !settings.webhookSecret ||
      !settings.webhookObserverApiKey?.startsWith('xkv_test_') ||
      settings.providers.some(
        (p) => p.apiKey === settings.webhookObserverApiKey,
      )
    )
      throw new Error('Separate sandbox read-only webhook observer required');
    const cipher = new RecordCipher(
      'current',
      new Map([['current', settings.encryptionKey]]),
    );
    this.inbox = new WebhookInbox(
      pool,
      cipher,
      `${settings.starter}:${settings.workspaceId}`,
      settings.webhookSecret,
    );
    this.observations = new WebhookObservations<Observation>(
      pool,
      `${settings.starter}:payment-observations`,
      cipher,
    );
    this.client = XKOVAClient.forTenant({
      baseUrl: settings.apiUrl,
      apiKey: settings.webhookObserverApiKey,
      timeoutMs: 5000,
      fetchImpl,
    });
  }
  /** Reject missing migrations, wrong workspace/tenant or production before starting a listener. */
  async initialize(): Promise<void> {
    await this.pool.query('SELECT scope FROM webhook_inbox LIMIT 0');
    await this.pool.query('SELECT scope FROM webhook_receipts LIMIT 0');
    await this.pool.query('SELECT scope FROM webhook_observations LIMIT 0');
    const workspace = await this.client.workspaces.retrieve(
      this.settings.workspaceId,
    );
    if (
      workspace.id !== this.settings.workspaceId ||
      workspace.tenant_id !== this.settings.webhookTenantId ||
      workspace.type !== 'sandbox'
    )
      throw new Error('Webhook observer workspace binding rejected');
  }
  private parse(text: string) {
    const event = hint.parse(JSON.parse(text));
    if (
      event.data.workspace_id !== this.settings.workspaceId ||
      event.data.payment_id !== event.resource_id
    )
      throw new Error('Webhook workspace rejected');
    return event;
  }
  /** Authenticate exact raw bytes before parsing, then commit encrypted original attempts before 202. */
  async receive(
    raw: Buffer,
    signature: string,
    headers: OriginalWebhookRequest['headers'],
  ): Promise<void> {
    if (
      !Buffer.isBuffer(raw) ||
      raw.length > 64 * 1024 ||
      !Buffer.from(raw.toString('utf8'), 'utf8').equals(raw)
    )
      throw new Error('Bounded original UTF-8 bytes required');
    const text = raw.toString('utf8');
    if (
      !verifyWebhookSignature({
        rawBody: text,
        header: signature,
        secret: this.settings.webhookSecret!,
      }).valid
    )
      throw new Error('Webhook signature rejected');
    const event = this.parse(text);
    await this.inbox.receive(raw, signature, event.id, headers);
  }
  /** Share overlapping ticks; only one durable hint is reconciled per bounded tick. */
  tick(): Promise<void> {
    if (this.current) return this.current;
    this.current = this.process().finally(() => {
      this.current = undefined;
    });
    return this.current;
  }
  /** Drain owned work before pool shutdown. */
  async close(): Promise<void> {
    await this.current;
  }
  private async process(): Promise<void> {
    await this.inbox.processOne(async (raw) => {
      const event = this.parse(raw);
      // The resource lock spans read and write, preventing stale read completion from winning.
      await this.observations.reconcile(event.resource_id, async () => {
        const payment = await this.client.payments.retrieve(event.resource_id);
        if (payment.id !== event.resource_id)
          throw new Error('Authoritative payment binding rejected');
        const value = {
          expiresAt: Date.now() + 7 * 86400000,
          paymentId: payment.id,
          status: payment.status,
          transactionHash: payment.tx_ref,
        };
        return value;
      });
    });
  }
}
