-- ====================================================================
-- BunkBy Production Cloudflare D1 Migration 0006
-- Add Source Attribution Columns to Analytics Events & Listing Reports
-- Additive-only migration. Preserves all existing historical rows as 'website'.
-- ====================================================================

ALTER TABLE property_view_events
  ADD COLUMN source TEXT NOT NULL DEFAULT 'website';

CREATE INDEX IF NOT EXISTS idx_pve_listing_event_source
  ON property_view_events(listing_id, event_type, source, created_at);

ALTER TABLE listing_reports
  ADD COLUMN source TEXT NOT NULL DEFAULT 'website';

CREATE INDEX IF NOT EXISTS idx_listing_reports_source_created
  ON listing_reports(source, status, created_at DESC);
