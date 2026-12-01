-- ====================================================================
-- BunkBy Production Cloudflare D1 Migration 0008
-- Add Persistent Landlord Sessions Table (Web + WhatsApp)
-- Additive-only migration. Stores SHA-256 session token hashes only
-- (never raw tokens or PINs), enforcing 30d max lifetime & 14d inactivity.
-- ====================================================================

CREATE TABLE IF NOT EXISTS landlord_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  landlord_id INTEGER NOT NULL REFERENCES landlords(id) ON DELETE CASCADE,
  session_token_hash TEXT NOT NULL UNIQUE,
  session_type TEXT NOT NULL CHECK (session_type IN ('web', 'whatsapp')),
  whatsapp_phone TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_activity_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  revoked_at DATETIME
);

CREATE INDEX IF NOT EXISTS idx_landlord_sessions_landlord_active
  ON landlord_sessions(landlord_id, session_type, revoked_at, expires_at);

CREATE INDEX IF NOT EXISTS idx_landlord_sessions_expires
  ON landlord_sessions(expires_at);

CREATE INDEX IF NOT EXISTS idx_landlord_sessions_wa_phone
  ON landlord_sessions(whatsapp_phone, session_type, revoked_at);
