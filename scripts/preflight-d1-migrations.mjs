/**
 * BunkBy D1 / SQLite Migration Preflight Verification Helper
 *
 * Inspects a local SQLite database file (default: bunkby.db) in READ-ONLY mode
 * for migrations 0006, 0007, 0008, and 0009 (columns, indexes, legacy schemas,
 * and schema differences) and prints safe read-only Wrangler D1 verification
 * commands for production before running `wrangler d1 migrations apply`.
 *
 * Usage:
 *   node scripts/preflight-d1-migrations.mjs [path-to-sqlite-db]
 */

import Database from "better-sqlite3";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const MIGRATION_SPECS = {
  "0006_property_view_events_source": {
    table: "property_view_events",
    requiredColumns: ["id", "listing_id", "visitor_id", "event_type", "source", "created_at"],
    addedColumns: ["source"],
    requiredIndexes: ["idx_pve_listing_event_source"],
  },
  "0006_listing_reports_source": {
    table: "listing_reports",
    requiredColumns: ["id", "listing_id", "reason", "source", "status", "created_at"],
    addedColumns: ["source"],
    requiredIndexes: ["idx_listing_reports_source_created"],
  },
  "0007_whatsapp_contacts": {
    table: "whatsapp_contacts",
    requiredColumns: [
      "phone_number",
      "profile_name",
      "first_seen_at",
      "last_seen_at",
      "last_interaction_type",
      "interaction_count",
      "source",
      "landlord_id",
      "marketing_consent",
      "marketing_consent_status",
      "marketing_consent_updated_at",
      "marketing_consent_source",
      "wa_session_cipher",
      "recent_dispatched_ids",
      "created_at",
      "updated_at",
    ],
    legacyColumns: ["marketing_consent_at", "last_dispatched_listings"],
    requiredIndexes: [
      "idx_whatsapp_contacts_last_seen",
      "idx_whatsapp_contacts_landlord",
      "idx_whatsapp_contacts_consent",
    ],
  },
  "0008_landlord_sessions": {
    table: "landlord_sessions",
    requiredColumns: [
      "id",
      "landlord_id",
      "session_token_hash",
      "session_type",
      "whatsapp_phone",
      "created_at",
      "last_activity_at",
      "expires_at",
      "revoked_at",
    ],
    requiredIndexes: [
      "idx_landlord_sessions_landlord_active",
      "idx_landlord_sessions_expires",
      "idx_landlord_sessions_wa_phone",
    ],
  },
  "0009_whatsapp_outbound_dispatches": {
    table: "whatsapp_outbound_dispatches",
    requiredColumns: [
      "id",
      "meta_message_id",
      "recipient_phone",
      "visitor_id",
      "listing_id",
      "item_type",
      "delivery_status",
      "accepted_at",
      "delivered_at",
      "read_at",
      "failed_at",
      "error_detail",
      "impression_recorded",
      "created_at",
      "updated_at",
    ],
    requiredIndexes: [
      "idx_wa_dispatches_listing_status_created",
      "idx_wa_dispatches_recipient_created",
    ],
  },
};

function getTableColumns(db, table) {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all();
    return rows.map((r) => r.name);
  } catch {
    return [];
  }
}

function tableExists(db, table) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);
  return Boolean(row);
}

function getTableIndexes(db, table) {
  try {
    return db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ?"
      )
      .all(table);
  } catch {
    return [];
  }
}

function evaluateColumnMigration(db, spec) {
  const exists = tableExists(db, spec.table);
  if (!exists) {
    return {
      status: "PREREQUISITE_TABLE_MISSING",
      tableExists: false,
      missingColumns: [...spec.requiredColumns],
      missingIndexes: [...spec.requiredIndexes],
      schemaDifferences: [],
    };
  }

  const cols = getTableColumns(db, spec.table);
  const indexes = getTableIndexes(db, spec.table);
  const indexNames = indexes.map((idx) => idx.name);

  const missingAdded = spec.addedColumns.filter((c) => !cols.includes(c));
  const missingRequired = spec.requiredColumns.filter((c) => !cols.includes(c));
  const missingIndexes = spec.requiredIndexes.filter((i) => !indexNames.includes(i));

  const schemaDifferences = [];
  if (spec.table === "listing_reports") {
    const idxRow = indexes.find((i) => i.name === "idx_listing_reports_source_created");
    if (idxRow && idxRow.sql) {
      const compact = String(idxRow.sql).toLowerCase().replace(/\s+/g, " ");
      if (!compact.includes("(source, status, created_at")) {
        schemaDifferences.push(
          "idx_listing_reports_source_created exists with non-0006 definition (missing `status` column in index; migration 0006 expects (source, status, created_at DESC))"
        );
      }
    }
  }

  let status = "ALREADY_PRESENT";
  if (missingAdded.length === spec.addedColumns.length && missingIndexes.length === spec.requiredIndexes.length) {
    status = "READY_TO_APPLY";
  } else if (missingRequired.length > 0 || missingIndexes.length > 0) {
    status = "PARTIAL_SCHEMA";
  }

  return {
    status,
    tableExists: true,
    missingColumns: missingRequired,
    missingIndexes,
    schemaDifferences,
  };
}

function evaluateTableMigration(db, spec) {
  const exists = tableExists(db, spec.table);
  if (!exists) {
    return {
      status: "READY_TO_APPLY",
      tableExists: false,
      missingColumns: [...spec.requiredColumns],
      missingIndexes: [...spec.requiredIndexes],
      legacyColumnsPresent: [],
      schemaDifferences: [],
    };
  }

  const cols = getTableColumns(db, spec.table);
  const indexes = getTableIndexes(db, spec.table);
  const indexNames = indexes.map((idx) => idx.name);

  const missingColumns = spec.requiredColumns.filter((c) => !cols.includes(c));
  const missingIndexes = spec.requiredIndexes.filter((i) => !indexNames.includes(i));
  const legacyColumnsPresent = (spec.legacyColumns || []).filter((c) => cols.includes(c));
  const schemaDifferences = [];

  if (legacyColumnsPresent.length > 0 && missingColumns.length > 0) {
    schemaDifferences.push(
      `Legacy columns present (${legacyColumnsPresent.join(", ")}) alongside missing 0007 columns`
    );
  } else if (legacyColumnsPresent.length > 0) {
    schemaDifferences.push(
      `Legacy columns still present alongside upgraded columns (${legacyColumnsPresent.join(", ")})`
    );
  }

  let status = "ALREADY_PRESENT";
  if (missingColumns.length > 0 || missingIndexes.length > 0) {
    status =
      legacyColumnsPresent.length > 0 && missingColumns.length > 0
        ? "LEGACY_SCHEMA_NEEDS_UPGRADE"
        : "PARTIAL_SCHEMA";
  }

  return {
    status,
    tableExists: true,
    missingColumns,
    missingIndexes,
    legacyColumnsPresent,
    schemaDifferences,
  };
}

export function inspectSqliteMigrationPreflight(db, targetDbLabel = "sqlite") {
  const pveCols = getTableColumns(db, "property_view_events");
  const reportCols = getTableColumns(db, "listing_reports");
  const landlordCols = getTableColumns(db, "landlords");
  const hasDiagnosticEvents = tableExists(db, "whatsapp_diagnostic_events");
  const diagCols = getTableColumns(db, "whatsapp_diagnostic_events");
  const diagIndexes = getTableIndexes(db, "whatsapp_diagnostic_events").map((i) => i.name);

  const m0006Pve = evaluateColumnMigration(db, MIGRATION_SPECS["0006_property_view_events_source"]);
  const m0006Reports = evaluateColumnMigration(db, MIGRATION_SPECS["0006_listing_reports_source"]);
  const m0007Contacts = evaluateTableMigration(db, MIGRATION_SPECS["0007_whatsapp_contacts"]);
  const m0008Sessions = evaluateTableMigration(db, MIGRATION_SPECS["0008_landlord_sessions"]);
  const m0009Dispatches = evaluateTableMigration(db, MIGRATION_SPECS["0009_whatsapp_outbound_dispatches"]);

  const diagMissingCols = !hasDiagnosticEvents
    ? ["message_id"]
    : diagCols.includes("message_id")
    ? []
    : ["message_id"];
  const diagMissingIdx = !hasDiagnosticEvents
    ? ["idx_wa_diag_message_id"]
    : diagIndexes.includes("idx_wa_diag_message_id")
    ? []
    : ["idx_wa_diag_message_id"];
  const diagStatus = !hasDiagnosticEvents
    ? "TABLE_ABSENT"
    : diagMissingCols.length === 0 && diagMissingIdx.length === 0
    ? "ALREADY_PRESENT"
    : diagMissingCols.length > 0
    ? "NEEDS_ADD_COLUMN"
    : "PARTIAL_SCHEMA";

  const migrations = {
    "0006_property_view_events_source": m0006Pve.status,
    "0006_listing_reports_source": m0006Reports.status,
    "0007_whatsapp_contacts": m0007Contacts.status,
    "0008_landlord_sessions": m0008Sessions.status,
    "0009_whatsapp_outbound_dispatches": m0009Dispatches.status,
    whatsapp_diagnostic_message_id: diagStatus,
  };

  const details = {
    "0006_property_view_events_source": m0006Pve,
    "0006_listing_reports_source": m0006Reports,
    "0007_whatsapp_contacts": m0007Contacts,
    "0008_landlord_sessions": m0008Sessions,
    "0009_whatsapp_outbound_dispatches": m0009Dispatches,
    whatsapp_diagnostic_message_id: {
      status: diagStatus,
      tableExists: hasDiagnosticEvents,
      missingColumns: diagMissingCols,
      missingIndexes: diagMissingIdx,
      schemaDifferences: [],
    },
  };

  const missingSummary = Object.entries(details)
    .filter(([, d]) => d.missingColumns.length > 0 || d.missingIndexes.length > 0 || d.schemaDifferences.length > 0)
    .map(([key, d]) => ({
      migration: key,
      status: d.status,
      missingColumns: d.missingColumns,
      missingIndexes: d.missingIndexes,
      schemaDifferences: d.schemaDifferences,
    }));

  return {
    database: targetDbLabel,
    prerequisites: {
      landlords: landlordCols.length > 0,
      property_view_events: pveCols.length > 0,
      listing_reports: reportCols.length > 0,
    },
    migrations,
    details,
    missingSummary,
  };
}

export const PRODUCTION_D1_PREFLIGHT_COMMANDS = `
Production Cloudflare D1 preflight checklist (read-only inspection before 'wrangler d1 migrations apply'):
  1. Check all tables and applied D1 migrations:
     npx wrangler d1 execute <DB_NAME> --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"
     npx wrangler d1 migrations list <DB_NAME> --remote

  2. Verify Migration 0006 (source columns & indexes):
     npx wrangler d1 execute <DB_NAME> --remote --command "PRAGMA table_info(property_view_events);"
     npx wrangler d1 execute <DB_NAME> --remote --command "PRAGMA table_info(listing_reports);"
     npx wrangler d1 execute <DB_NAME> --remote --command "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name IN ('property_view_events', 'listing_reports') ORDER BY tbl_name, name;"

  3. Verify Migration 0007 (whatsapp_contacts columns, legacy fields & indexes):
     npx wrangler d1 execute <DB_NAME> --remote --command "PRAGMA table_info(whatsapp_contacts);"
     npx wrangler d1 execute <DB_NAME> --remote --command "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='whatsapp_contacts' ORDER BY name;"

  4. Verify Migration 0008 (landlord_sessions columns & indexes):
     npx wrangler d1 execute <DB_NAME> --remote --command "PRAGMA table_info(landlord_sessions);"
     npx wrangler d1 execute <DB_NAME> --remote --command "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='landlord_sessions' ORDER BY name;"

  5. Verify Migration 0009 (whatsapp_outbound_dispatches columns & indexes):
     npx wrangler d1 execute <DB_NAME> --remote --command "PRAGMA table_info(whatsapp_outbound_dispatches);"
     npx wrangler d1 execute <DB_NAME> --remote --command "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='whatsapp_outbound_dispatches' ORDER BY name;"

  6. Apply only after verifying missing columns/tables/indexes above:
     npx wrangler d1 migrations apply <DB_NAME> --remote
`;

const isMainModule =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  const targetDb = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.resolve(process.cwd(), "bunkby.db");

  try {
    const db = new Database(targetDb, { readonly: true });
    const report = inspectSqliteMigrationPreflight(db, targetDb);
    console.log(JSON.stringify(report, null, 2));
    if (report.missingSummary.length > 0) {
      console.log("\nExact missing columns / indexes / schema differences detected:");
      for (const item of report.missingSummary) {
        console.log(`- ${item.migration} [${item.status}]`);
        if (item.missingColumns.length > 0) {
          console.log(`    Missing columns: ${item.missingColumns.join(", ")}`);
        }
        if (item.missingIndexes.length > 0) {
          console.log(`    Missing indexes: ${item.missingIndexes.join(", ")}`);
        }
        for (const diff of item.schemaDifferences) {
          console.log(`    Schema difference: ${diff}`);
        }
      }
    }
    db.close();
  } catch (err) {
    console.error("Local preflight could not open database:", err.message);
    process.exitCode = 1;
  }

  console.log(PRODUCTION_D1_PREFLIGHT_COMMANDS);
}
