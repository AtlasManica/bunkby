-- ====================================================================
-- BunkBy Production Cloudflare D1 Migration 0007
-- Add Private WhatsApp Contacts CRM Table
-- Additive-only migration. Stores contact capture, interaction counts,
-- optional landlord linkage, opt-in consent state, and sealed session ref.
-- ====================================================================

CREATE TABLE IF NOT EXISTS whatsapp_contacts (
  phone_number TEXT PRIMARY KEY,
  profile_name TEXT,
  first_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_interaction_type TEXT,
  interaction_count INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'whatsapp',
  landlord_id INTEGER REFERENCES landlords(id) ON DELETE SET NULL,
  marketing_consent INTEGER NOT NULL DEFAULT 0,
  marketing_consent_status TEXT NOT NULL DEFAULT 'not_asked'
    CHECK (marketing_consent_status IN ('not_asked', 'opted_in', 'opted_out')),
  marketing_consent_updated_at DATETIME,
  marketing_consent_source TEXT,
  wa_session_cipher TEXT,
  recent_dispatched_ids TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_contacts_last_seen
  ON whatsapp_contacts(last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_whatsapp_contacts_landlord
  ON whatsapp_contacts(landlord_id);

CREATE INDEX IF NOT EXISTS idx_whatsapp_contacts_consent
  ON whatsapp_contacts(marketing_consent_status);
