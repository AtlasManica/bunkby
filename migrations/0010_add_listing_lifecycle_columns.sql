-- ====================================================================
-- BunkBy Production Cloudflare D1 Migration 0010
-- Add 30-day listing lifecycle, pause/resume, expiry reminder, and
-- renewal history columns to `listings`.
-- Safe, additive-only migration. Preserves all existing listing records,
-- moderation history, analytics, and WhatsApp data.
-- ====================================================================

ALTER TABLE listings ADD COLUMN published_at TEXT;
ALTER TABLE listings ADD COLUMN remaining_active_ms INTEGER;
ALTER TABLE listings ADD COLUMN paused_at TEXT;
ALTER TABLE listings ADD COLUMN last_reactivated_at TEXT;
ALTER TABLE listings ADD COLUMN last_renewed_at TEXT;
ALTER TABLE listings ADD COLUMN renewal_count INTEGER DEFAULT 0;
ALTER TABLE listings ADD COLUMN renewal_history TEXT;
ALTER TABLE listings ADD COLUMN reminder_25_sent_at TEXT;
ALTER TABLE listings ADD COLUMN reminder_28_sent_at TEXT;
ALTER TABLE listings ADD COLUMN expired_at TEXT;

CREATE INDEX IF NOT EXISTS idx_listings_status_expiry
  ON listings(verification_status, expiry_date);
