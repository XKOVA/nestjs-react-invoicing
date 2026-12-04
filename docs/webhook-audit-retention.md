# Original Webhook Audit Material

The inbox stores the original verified signature header in the same authenticated encrypted envelope as the original raw body. Each accepted delivery also has an independently retained encrypted receipt; see [original webhook receipts](webhook-original-receipts.md). Events trigger authoritative reads rather than granting authority. Never return or log either field. Keep the encryption key and signing secret separate from public source and evidence.

Older records without a header remain readable by the existing worker but cannot establish an independent original-signature audit. Do not reconstruct or re-sign them. Qualify deployment retention and access controls and genuine optional live delivery evidence before claiming platform compatibility. The delivery API provides parsed payloads and metadata, not original bytes or headers.
