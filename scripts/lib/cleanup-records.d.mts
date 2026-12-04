export interface CleanupDatabase {
  query(
    text: string,
  ): Promise<{ rowCount: number | null; rows: Array<{ count?: string }> }>;
}
export function cleanupExpiredRecords(database: CleanupDatabase): Promise<{
  expiredHelperRecords: number | null;
  expiredProcessedEvents: number | null;
  expiredWebhookReceipts: number | null;
  expiredWebhookObservations: number | null;
  retainedFinancialInvoices?: string;
}>;
