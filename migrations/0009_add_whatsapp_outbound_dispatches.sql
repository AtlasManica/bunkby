-- ====================================================================
-- BunkBy Production Cloudflare D1 Migration 0009
-- Add WhatsApp Outbound Dispatches Table for Delivery-Receipt Analytics
-- Additive-only migration. Tracks Meta Graph API accepted dispatches as
-- 'pending' and records property_view_events ('whatsapp') ONLY when a
-- verified Meta delivery status webhook ('delivered') confirms delivery.
--
-- Retention Policy (enforced via bounded cleanup in shared/analytics.ts):
-- - Pending/sent dispatches (`impression_recorded = 0`): retained 14 days
--   so delayed Meta delivery callbacks can still be matched.
-- - Completed/terminal dispatches ('delivered', 'read', 'failed'):
--   retained 30 days for recent reporting, then pruned in bounded batches
--   (removing recipient_phone PII). Historical delivered impressions remain
--   permanently in `property_view_events`.
-- ====================================================================

CREATE TABLE IF NOT EXISTS whatsapp_outbound_dispatches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  meta_message_id TEXT UNIQUE,
  recipient_phone TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  listing_id INTEGER NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'listing_card',
  delivery_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending', 'sent', 'delivered', 'read', 'failed')),
  accepted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  delivered_at DATETIME,
  read_at DATETIME,
  failed_at DATETIME,
  error_detail TEXT,
  impression_recorded INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_wa_dispatches_listing_status_created
  ON whatsapp_outbound_dispatches(listing_id, delivery_status, created_at);

CREATE INDEX IF NOT EXISTS idx_wa_dispatches_recipient_created
  ON whatsapp_outbound_dispatches(recipient_phone, created_at);
