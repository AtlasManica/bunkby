/**
 * Shared BunkBy Authentication, Cross-Runtime PIN Hashing, and Persistent Session Helpers.
 * Compatible with Cloudflare D1 (Workers / Web Crypto) and Node.js SQLite (better-sqlite3).
 */

export interface SharedDbAdapter {
  first<T = any>(sql: string, params?: any[]): Promise<T | null>;
  all<T = any>(sql: string, params?: any[]): Promise<T[]>;
  run(sql: string, params?: any[]): Promise<{ changes?: number; lastRowId?: number } | void>;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const SESSION_MAX_LIFETIME_DAYS = 30;
export const SESSION_INACTIVITY_TIMEOUT_DAYS = 14;
export const SESSION_MAX_LIFETIME_MS = SESSION_MAX_LIFETIME_DAYS * 24 * 60 * 60 * 1000;
export const SESSION_INACTIVITY_TIMEOUT_MS = SESSION_INACTIVITY_TIMEOUT_DAYS * 24 * 60 * 60 * 1000;

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function formatUtcSqlite(utcMs: number): string {
  const d = new Date(utcMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

export function parseUtcTimestampMs(raw: string | null | undefined): number {
  if (!raw) return NaN;
  const s = String(raw).trim();
  if (!s) return NaN;
  if (s.includes("T")) return Date.parse(s);
  return Date.parse(`${s.replace(" ", "T")}Z`);
}

/**
 * Generates candidate numeric landlord IDs for Zimbabwean and international phone formats
 * so accounts registered as `0773043376` (stored as 773043376) and WhatsApp E.164
 * `263773043376` resolve consistently.
 */
export function getLandlordPhoneIdCandidates(rawPhone: string): number[] {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (!digits) return [];

  const candidates: number[] = [];
  const pushUnique = (val: number) => {
    if (Number.isSafeInteger(val) && val >= 1000000 && !candidates.includes(val)) {
      candidates.push(val);
    }
  };

  pushUnique(Number(digits));

  if (digits.startsWith("263") && digits.length === 12) {
    pushUnique(Number(digits.slice(3)));
  } else if (digits.startsWith("0") && digits.length === 10 && digits[1] === "7") {
    pushUnique(Number(digits.slice(1)));
    pushUnique(Number(`263${digits.slice(1)}`));
  } else if (digits.length === 9 && digits.startsWith("7")) {
    pushUnique(Number(`263${digits}`));
  }

  return candidates;
}

export function normalizeCanonicalWhatsAppPhone(rawPhone: string): string {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0") && digits.length === 10 && digits[1] === "7") {
    return `263${digits.slice(1)}`;
  }
  if (digits.length === 9 && digits.startsWith("7")) {
    return `263${digits}`;
  }
  return digits;
}

export async function findLandlordByPhone(
  db: SharedDbAdapter,
  rawPhone: string
): Promise<any | null> {
  const candidates = getLandlordPhoneIdCandidates(rawPhone);
  for (const id of candidates) {
    const row = await db.first<any>("SELECT * FROM landlords WHERE id = ?", [id]);
    if (row) return row;
  }
  return null;
}

// =========================================================================
// Cross-Runtime PIN Hashing (PBKDF2 standard + Legacy RFC 7914 scrypt verify)
// =========================================================================

export async function hashPinPbkdf2(
  pin: string,
  existingSaltHex?: string
): Promise<string> {
  const clean = String(pin).trim();
  const saltBytes = existingSaltHex
    ? hexToBytes(existingSaltHex)
    : crypto.getRandomValues(new Uint8Array(16));
  const saltHex = existingSaltHex || bytesToHex(saltBytes);

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(clean),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: saltBytes as unknown as BufferSource,
      iterations: 100000,
      hash: "SHA-256",
    },
    keyMaterial,
    256
  );

  return `pbkdf2:${saltHex}:${bytesToHex(new Uint8Array(derived))}`;
}

function salsa20_8Xor(b: Uint32Array, bOffset: number): void {
  let x0 = b[bOffset + 0],
    x1 = b[bOffset + 1],
    x2 = b[bOffset + 2],
    x3 = b[bOffset + 3],
    x4 = b[bOffset + 4],
    x5 = b[bOffset + 5],
    x6 = b[bOffset + 6],
    x7 = b[bOffset + 7],
    x8 = b[bOffset + 8],
    x9 = b[bOffset + 9],
    x10 = b[bOffset + 10],
    x11 = b[bOffset + 11],
    x12 = b[bOffset + 12],
    x13 = b[bOffset + 13],
    x14 = b[bOffset + 14],
    x15 = b[bOffset + 15];

  const z0 = x0,
    z1 = x1,
    z2 = x2,
    z3 = x3,
    z4 = x4,
    z5 = x5,
    z6 = x6,
    z7 = x7,
    z8 = x8,
    z9 = x9,
    z10 = x10,
    z11 = x11,
    z12 = x12,
    z13 = x13,
    z14 = x14,
    z15 = x15;

  for (let i = 0; i < 4; i++) {
    let t = (x0 + x12) | 0;
    x4 ^= (t << 7) | (t >>> 25);
    t = (x4 + x0) | 0;
    x8 ^= (t << 9) | (t >>> 23);
    t = (x8 + x4) | 0;
    x12 ^= (t << 13) | (t >>> 19);
    t = (x12 + x8) | 0;
    x0 ^= (t << 18) | (t >>> 14);

    t = (x5 + x1) | 0;
    x9 ^= (t << 7) | (t >>> 25);
    t = (x9 + x5) | 0;
    x13 ^= (t << 9) | (t >>> 23);
    t = (x13 + x9) | 0;
    x1 ^= (t << 13) | (t >>> 19);
    t = (x1 + x13) | 0;
    x5 ^= (t << 18) | (t >>> 14);

    t = (x10 + x6) | 0;
    x14 ^= (t << 7) | (t >>> 25);
    t = (x14 + x10) | 0;
    x2 ^= (t << 9) | (t >>> 23);
    t = (x2 + x14) | 0;
    x6 ^= (t << 13) | (t >>> 19);
    t = (x6 + x2) | 0;
    x10 ^= (t << 18) | (t >>> 14);

    t = (x15 + x11) | 0;
    x3 ^= (t << 7) | (t >>> 25);
    t = (x3 + x15) | 0;
    x7 ^= (t << 9) | (t >>> 23);
    t = (x7 + x3) | 0;
    x11 ^= (t << 13) | (t >>> 19);
    t = (x11 + x7) | 0;
    x15 ^= (t << 18) | (t >>> 14);

    t = (x0 + x3) | 0;
    x1 ^= (t << 7) | (t >>> 25);
    t = (x1 + x0) | 0;
    x2 ^= (t << 9) | (t >>> 23);
    t = (x2 + x1) | 0;
    x3 ^= (t << 13) | (t >>> 19);
    t = (x3 + x2) | 0;
    x0 ^= (t << 18) | (t >>> 14);

    t = (x5 + x4) | 0;
    x6 ^= (t << 7) | (t >>> 25);
    t = (x6 + x5) | 0;
    x7 ^= (t << 9) | (t >>> 23);
    t = (x7 + x6) | 0;
    x4 ^= (t << 13) | (t >>> 19);
    t = (x4 + x7) | 0;
    x5 ^= (t << 18) | (t >>> 14);

    t = (x10 + x9) | 0;
    x11 ^= (t << 7) | (t >>> 25);
    t = (x11 + x10) | 0;
    x8 ^= (t << 9) | (t >>> 23);
    t = (x8 + x11) | 0;
    x9 ^= (t << 13) | (t >>> 19);
    t = (x9 + x8) | 0;
    x10 ^= (t << 18) | (t >>> 14);

    t = (x15 + x14) | 0;
    x12 ^= (t << 7) | (t >>> 25);
    t = (x12 + x15) | 0;
    x13 ^= (t << 9) | (t >>> 23);
    t = (x13 + x12) | 0;
    x14 ^= (t << 13) | (t >>> 19);
    t = (x14 + x13) | 0;
    x15 ^= (t << 18) | (t >>> 14);
  }

  b[bOffset + 0] = (x0 + z0) >>> 0;
  b[bOffset + 1] = (x1 + z1) >>> 0;
  b[bOffset + 2] = (x2 + z2) >>> 0;
  b[bOffset + 3] = (x3 + z3) >>> 0;
  b[bOffset + 4] = (x4 + z4) >>> 0;
  b[bOffset + 5] = (x5 + z5) >>> 0;
  b[bOffset + 6] = (x6 + z6) >>> 0;
  b[bOffset + 7] = (x7 + z7) >>> 0;
  b[bOffset + 8] = (x8 + z8) >>> 0;
  b[bOffset + 9] = (x9 + z9) >>> 0;
  b[bOffset + 10] = (x10 + z10) >>> 0;
  b[bOffset + 11] = (x11 + z11) >>> 0;
  b[bOffset + 12] = (x12 + z12) >>> 0;
  b[bOffset + 13] = (x13 + z13) >>> 0;
  b[bOffset + 14] = (x14 + z14) >>> 0;
  b[bOffset + 15] = (x15 + z15) >>> 0;
}

function scryptBlockMix(b: Uint32Array, y: Uint32Array, r: number): void {
  const x = new Uint32Array(16);
  const blockWords = 32 * r;
  for (let i = 0; i < 16; i++) {
    x[i] = b[blockWords - 16 + i];
  }
  const half = 16 * r;
  for (let i = 0; i < 2 * r; i++) {
    const srcOff = i * 16;
    for (let j = 0; j < 16; j++) {
      x[j] ^= b[srcOff + j];
    }
    salsa20_8Xor(x, 0);
    const dstOff = (i & 1) === 0 ? (i >>> 1) * 16 : half + (i >>> 1) * 16;
    for (let j = 0; j < 16; j++) {
      y[dstOff + j] = x[j];
    }
  }
}

/**
 * Pure WebCrypto + TypedArray RFC 7914 Scrypt verifier matching Node's legacy:
 * crypto.scryptSync(cleanPin, "bunkby_pin_salt_v1", 32) (N=16384, r=8, p=1, dkLen=32)
 */
export async function verifyLegacyScryptPin(
  candidatePin: string,
  storedHash: string
): Promise<boolean> {
  if (!storedHash.startsWith("scrypt:")) return false;
  const expectedHex = storedHash.slice("scrypt:".length).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expectedHex)) return false;

  const N = 16384;
  const r = 8;
  const blockWords = 32 * r; // 256 uint32 words = 1024 bytes
  const cleanPin = String(candidatePin).trim();
  const saltBytes = textEncoder.encode("bunkby_pin_salt_v1");

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(cleanPin),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const bBytes = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: saltBytes as unknown as BufferSource,
        iterations: 1,
        hash: "SHA-256",
      },
      keyMaterial,
      1024 * 8
    )
  );

  const bView = new DataView(bBytes.buffer, bBytes.byteOffset, bBytes.byteLength);
  const X = new Uint32Array(blockWords);
  for (let i = 0; i < blockWords; i++) {
    X[i] = bView.getUint32(i * 4, true);
  }

  const V = new Uint32Array(N * blockWords);
  const Y = new Uint32Array(blockWords);

  for (let i = 0; i < N; i++) {
    V.set(X, i * blockWords);
    scryptBlockMix(X, Y, r);
    X.set(Y);
  }

  const integerifyOffset = (2 * r - 1) * 16;
  const nMask = N - 1;
  for (let i = 0; i < N; i++) {
    const j = X[integerifyOffset] & nMask;
    const vOff = j * blockWords;
    for (let k = 0; k < blockWords; k++) {
      X[k] ^= V[vOff + k];
    }
    scryptBlockMix(X, Y, r);
    X.set(Y);
  }

  const bOut = new Uint8Array(1024);
  const outView = new DataView(bOut.buffer);
  for (let i = 0; i < blockWords; i++) {
    outView.setUint32(i * 4, X[i], true);
  }

  const dk = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: bOut as unknown as BufferSource,
        iterations: 1,
        hash: "SHA-256",
      },
      keyMaterial,
      256
    )
  );

  return constantTimeEqual(bytesToHex(dk), expectedHex);
}

export async function verifyPinCrossRuntime(
  candidatePin: string,
  storedHashOrPin: string | null | undefined
): Promise<boolean> {
  if (!storedHashOrPin) return false;
  const cleanCandidate = String(candidatePin).trim();
  const stored = String(storedHashOrPin).trim();
  if (!cleanCandidate || !stored) return false;

  if (stored.startsWith("pbkdf2:")) {
    const parts = stored.split(":");
    if (parts.length !== 3) return false;
    const candidateHash = await hashPinPbkdf2(cleanCandidate, parts[1]);
    return constantTimeEqual(candidateHash, stored);
  }

  if (stored.startsWith("scrypt:")) {
    return verifyLegacyScryptPin(cleanCandidate, stored);
  }

  return constantTimeEqual(cleanCandidate, stored);
}

export function needsPinHashUpgrade(storedHashOrPin: string | null | undefined): boolean {
  if (!storedHashOrPin) return false;
  const trimmed = String(storedHashOrPin).trim();
  return trimmed.length > 0 && !trimmed.startsWith("pbkdf2:");
}

// =========================================================================
// Persistent Landlord Sessions (`landlord_sessions`) + WhatsApp Sealing
// =========================================================================

export type LandlordSessionType = "web" | "whatsapp";

export interface AuthenticatedLandlordSession {
  sessionId: number;
  id: number;
  name: string;
  verificationStatus: string;
  isAdmin: boolean;
  sessionType: LandlordSessionType;
  whatsappPhone: string | null;
}

export async function ensureLandlordSessionsTable(db: SharedDbAdapter): Promise<void> {
  try {
    await db.run(`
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
      )
    `);
    await db.run(
      `CREATE INDEX IF NOT EXISTS idx_landlord_sessions_landlord_active
       ON landlord_sessions(landlord_id, session_type, revoked_at, expires_at)`
    );
    await db.run(
      `CREATE INDEX IF NOT EXISTS idx_landlord_sessions_expires
       ON landlord_sessions(expires_at)`
    );
    await db.run(
      `CREATE INDEX IF NOT EXISTS idx_landlord_sessions_wa_phone
       ON landlord_sessions(whatsapp_phone, session_type, revoked_at)`
    );
  } catch (_) {}
}

export function generateOpaqueSessionToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function hashSessionToken(rawToken: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(`bunkby_session_v1:${String(rawToken).trim()}`)
  );
  return bytesToHex(new Uint8Array(digest));
}

export async function createLandlordSession(
  db: SharedDbAdapter,
  params: {
    landlordId: number;
    sessionType: LandlordSessionType;
    whatsappPhone?: string | null;
    nowMs?: number;
  }
): Promise<{
  rawToken: string;
  tokenHash: string;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string;
}> {
  await ensureLandlordSessionsTable(db);
  const nowMs = typeof params.nowMs === "number" ? params.nowMs : Date.now();
  const createdAt = formatUtcSqlite(nowMs);
  const lastActivityAt = createdAt;
  const expiresAt = formatUtcSqlite(nowMs + SESSION_MAX_LIFETIME_MS);
  const rawToken = generateOpaqueSessionToken();
  const tokenHash = await hashSessionToken(rawToken);
  const canonicalWaPhone = params.whatsappPhone
    ? normalizeCanonicalWhatsAppPhone(params.whatsappPhone)
    : null;

  await db.run(
    `INSERT INTO landlord_sessions (
       landlord_id, session_token_hash, session_type, whatsapp_phone,
       created_at, last_activity_at, expires_at, revoked_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    [
      params.landlordId,
      tokenHash,
      params.sessionType,
      canonicalWaPhone,
      createdAt,
      lastActivityAt,
      expiresAt,
    ]
  );

  return { rawToken, tokenHash, createdAt, lastActivityAt, expiresAt };
}

export async function validateLandlordSessionByToken(
  db: SharedDbAdapter,
  rawToken: string,
  options?: {
    expectedType?: LandlordSessionType;
    touch?: boolean;
    nowMs?: number;
  }
): Promise<AuthenticatedLandlordSession | null> {
  const cleanToken = String(rawToken || "").trim();
  if (cleanToken.length < 8) return null;

  await ensureLandlordSessionsTable(db);
  const tokenHash = await hashSessionToken(cleanToken);
  const row = await db.first<any>(
    `SELECT
       s.id AS session_id,
       s.landlord_id,
       s.session_type,
       s.whatsapp_phone,
       s.created_at,
       s.last_activity_at,
       s.expires_at,
       s.revoked_at,
       l.full_name,
       l.verification_status
     FROM landlord_sessions s
     JOIN landlords l ON l.id = s.landlord_id
     WHERE s.session_token_hash = ?
     LIMIT 1`,
    [tokenHash]
  );

  if (!row) return null;
  if (row.revoked_at) return null;
  if (options?.expectedType && row.session_type !== options.expectedType) {
    return null;
  }

  const nowMs = typeof options?.nowMs === "number" ? options.nowMs : Date.now();
  const expiresMs = parseUtcTimestampMs(row.expires_at);
  const lastActivityMs = parseUtcTimestampMs(row.last_activity_at || row.created_at);

  if (
    Number.isNaN(expiresMs) ||
    nowMs >= expiresMs ||
    Number.isNaN(lastActivityMs) ||
    nowMs - lastActivityMs >= SESSION_INACTIVITY_TIMEOUT_MS
  ) {
    try {
      await db.run(
        "UPDATE landlord_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
        [formatUtcSqlite(nowMs), row.session_id]
      );
    } catch (_) {}
    return null;
  }

  if (options?.touch !== false) {
    try {
      await db.run(
        "UPDATE landlord_sessions SET last_activity_at = ? WHERE id = ?",
        [formatUtcSqlite(nowMs), row.session_id]
      );
    } catch (_) {}
  }

  const verificationStatus = String(row.verification_status || "pending")
    .toLowerCase()
    .trim();

  return {
    sessionId: Number(row.session_id),
    id: Number(row.landlord_id),
    name: String(row.full_name || ""),
    verificationStatus: String(row.verification_status || "pending"),
    isAdmin: verificationStatus === "admin",
    sessionType: row.session_type as LandlordSessionType,
    whatsappPhone: row.whatsapp_phone ? String(row.whatsapp_phone) : null,
  };
}

export async function revokeLandlordSessionByToken(
  db: SharedDbAdapter,
  rawToken: string,
  nowMs = Date.now()
): Promise<void> {
  const clean = String(rawToken || "").trim();
  if (!clean) return;
  await ensureLandlordSessionsTable(db);
  const tokenHash = await hashSessionToken(clean);
  await db.run(
    "UPDATE landlord_sessions SET revoked_at = ? WHERE session_token_hash = ? AND revoked_at IS NULL",
    [formatUtcSqlite(nowMs), tokenHash]
  );
}

export async function revokeAllLandlordSessions(
  db: SharedDbAdapter,
  landlordId: number,
  options?: {
    sessionType?: LandlordSessionType;
    whatsappPhone?: string | null;
    nowMs?: number;
  }
): Promise<void> {
  await ensureLandlordSessionsTable(db);
  const nowUtc = formatUtcSqlite(
    typeof options?.nowMs === "number" ? options.nowMs : Date.now()
  );

  if (options?.sessionType && options?.whatsappPhone) {
    const canonicalPhone = normalizeCanonicalWhatsAppPhone(options.whatsappPhone);
    await db.run(
      `UPDATE landlord_sessions
       SET revoked_at = ?
       WHERE landlord_id = ? AND session_type = ? AND whatsapp_phone = ? AND revoked_at IS NULL`,
      [nowUtc, landlordId, options.sessionType, canonicalPhone]
    );
  } else if (options?.sessionType) {
    await db.run(
      `UPDATE landlord_sessions
       SET revoked_at = ?
       WHERE landlord_id = ? AND session_type = ? AND revoked_at IS NULL`,
      [nowUtc, landlordId, options.sessionType]
    );
  } else {
    await db.run(
      `UPDATE landlord_sessions
       SET revoked_at = ?
       WHERE landlord_id = ? AND revoked_at IS NULL`,
      [nowUtc, landlordId]
    );
    // Clear any legacy auth_token column safely
    try {
      await db.run("UPDATE landlords SET auth_token = NULL WHERE id = ?", [
        landlordId,
      ]);
    } catch (_) {}
  }

  if (!options?.sessionType || options.sessionType === "whatsapp") {
    try {
      if (options?.whatsappPhone) {
        const canonicalPhone = normalizeCanonicalWhatsAppPhone(options.whatsappPhone);
        await db.run(
          "UPDATE whatsapp_contacts SET wa_session_cipher = NULL, updated_at = ? WHERE phone_number = ?",
          [nowUtc, canonicalPhone]
        );
      } else {
        await db.run(
          "UPDATE whatsapp_contacts SET wa_session_cipher = NULL, updated_at = ? WHERE landlord_id = ?",
          [nowUtc, landlordId]
        );
      }
    } catch (_) {}
  }
}

// =========================================================================
// AES-256-GCM Sealing for WhatsApp Persistent Session References
// =========================================================================

async function deriveWaSessionAesKey(
  secretMaterial: string
): Promise<CryptoKey> {
  const keyDigest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(`bunkby_wa_session_aes_v1:${secretMaterial}`)
  );
  return crypto.subtle.importKey(
    "raw",
    keyDigest,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function sealWhatsAppSessionToken(
  rawToken: string,
  secretMaterial: string
): Promise<string> {
  const key = await deriveWaSessionAesKey(secretMaterial);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      textEncoder.encode(rawToken)
    )
  );
  return `v1:${bytesToHex(iv)}:${bytesToHex(ciphertext)}`;
}

export async function unsealWhatsAppSessionToken(
  sealed: string,
  secretMaterial: string
): Promise<string | null> {
  if (!sealed || !sealed.startsWith("v1:")) return null;
  const parts = sealed.split(":");
  if (parts.length !== 3) return null;
  try {
    const iv = hexToBytes(parts[1]);
    const ciphertext = hexToBytes(parts[2]);
    if (iv.length !== 12 || ciphertext.length === 0) return null;
    const key = await deriveWaSessionAesKey(secretMaterial);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as unknown as BufferSource },
      key,
      ciphertext as unknown as BufferSource
    );
    return textDecoder.decode(plaintext);
  } catch {
    return null;
  }
}

let ephemeralLocalWaSessionSecret: string | null = null;
export function resolveSessionSealingSecret(envSecrets: {
  sessionSealingSecret?: string;
  reportHashSecret?: string;
  whatsappAppSecret?: string;
  isProduction?: boolean;
}): string {
  const explicit =
    (envSecrets.sessionSealingSecret || "").trim() ||
    (envSecrets.reportHashSecret || "").trim() ||
    (envSecrets.whatsappAppSecret || "").trim();
  if (explicit) return explicit;
  if (envSecrets.isProduction) {
    throw new Error(
      "Missing server session sealing secret (SESSION_SEALING_SECRET, REPORT_HASH_SECRET, or WHATSAPP_APP_SECRET) in production."
    );
  }
  if (!ephemeralLocalWaSessionSecret) {
    // Non-production dev fallback (deterministic within test suites if process env uses fixed secret)
    ephemeralLocalWaSessionSecret = "bunkby_dev_local_session_seal_secret";
  }
  return ephemeralLocalWaSessionSecret;
}

export interface SessionSealingKeyConfig {
  primarySecret: string;
  fallbackSecrets: string[];
}

export function resolveSessionSealingConfig(envSecrets: {
  sessionSealingSecret?: string;
  previousSealingSecrets?: string | string[];
  reportHashSecret?: string;
  whatsappAppSecret?: string;
  metaAppSecret?: string;
  legacyWhatsappAccessToken?: string;
  isProduction?: boolean;
}): SessionSealingKeyConfig {
  const effectiveAppSecret =
    (envSecrets.whatsappAppSecret || "").trim() ||
    (envSecrets.metaAppSecret || "").trim();
  const primarySecret = resolveSessionSealingSecret({
    sessionSealingSecret: envSecrets.sessionSealingSecret,
    reportHashSecret: envSecrets.reportHashSecret,
    whatsappAppSecret: effectiveAppSecret,
    isProduction: envSecrets.isProduction,
  });

  const previousList = Array.isArray(envSecrets.previousSealingSecrets)
    ? envSecrets.previousSealingSecrets
    : String(envSecrets.previousSealingSecrets || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

  // Fallback keys are strictly decryption-only (used only to unseal & migrate existing sessions
  // onto primarySecret). WHATSAPP_ACCESS_TOKEN is NEVER returned as primarySecret.
  const candidates = [
    ...previousList,
    (envSecrets.reportHashSecret || "").trim(),
    (envSecrets.whatsappAppSecret || "").trim(),
    (envSecrets.metaAppSecret || "").trim(),
    (envSecrets.legacyWhatsappAccessToken || "").trim(),
  ];

  const fallbackSecrets: string[] = [];
  for (const cand of candidates) {
    if (!cand || cand === primarySecret || fallbackSecrets.includes(cand)) {
      continue;
    }
    fallbackSecrets.push(cand);
  }

  return { primarySecret, fallbackSecrets };
}

export type WhatsAppSessionDiagnosticStatus =
  | "unsealed_primary"
  | "resealed_from_fallback"
  | "unseal_failed_key_unavailable"
  | "session_expired_or_revoked";

export interface WhatsAppSessionDiagnostic {
  status: WhatsAppSessionDiagnosticStatus;
  phoneMasked: string;
  message: string;
}

function maskPhoneForAuthLog(canonicalPhone: string): string {
  if (!canonicalPhone) return "unknown";
  if (canonicalPhone.length <= 6) return "***";
  return `${canonicalPhone.slice(0, 4)}***${canonicalPhone.slice(-3)}`;
}

export async function establishWhatsAppLandlordSession(
  db: SharedDbAdapter,
  params: {
    landlordId: number;
    rawPhone: string;
    sealingSecret: string;
    nowMs?: number;
  }
): Promise<{
  session: AuthenticatedLandlordSession;
  expiresAt: string;
}> {
  const canonicalPhone = normalizeCanonicalWhatsAppPhone(params.rawPhone);
  const nowMs = typeof params.nowMs === "number" ? params.nowMs : Date.now();
  const nowUtc = formatUtcSqlite(nowMs);

  // Keep cleanly scoped: revoke prior WhatsApp session for this landlord & phone before creating new
  await revokeAllLandlordSessions(db, params.landlordId, {
    sessionType: "whatsapp",
    whatsappPhone: canonicalPhone,
    nowMs,
  });

  const created = await createLandlordSession(db, {
    landlordId: params.landlordId,
    sessionType: "whatsapp",
    whatsappPhone: canonicalPhone,
    nowMs,
  });

  const sealed = await sealWhatsAppSessionToken(
    created.rawToken,
    params.sealingSecret
  );

  // Upsert / update whatsapp_contacts with sealed session handle + landlord_id
  await db.run(
    `INSERT INTO whatsapp_contacts (
       phone_number, first_seen_at, last_seen_at, last_interaction_type,
       interaction_count, source, landlord_id, wa_session_cipher, created_at, updated_at
     ) VALUES (?, ?, ?, 'landlord_auth', 1, 'whatsapp', ?, ?, ?, ?)
     ON CONFLICT(phone_number) DO UPDATE SET
       landlord_id = excluded.landlord_id,
       wa_session_cipher = excluded.wa_session_cipher,
       updated_at = excluded.updated_at`,
    [canonicalPhone, nowUtc, nowUtc, params.landlordId, sealed, nowUtc, nowUtc]
  );

  const landlord = await db.first<any>(
    "SELECT id, full_name, verification_status FROM landlords WHERE id = ?",
    [params.landlordId]
  );
  const row = await db.first<any>(
    "SELECT id FROM landlord_sessions WHERE session_token_hash = ?",
    [created.tokenHash]
  );
  const verificationStatus = String(landlord?.verification_status || "pending")
    .toLowerCase()
    .trim();

  return {
    session: {
      sessionId: Number(row?.id || 0),
      id: params.landlordId,
      name: String(landlord?.full_name || "Landlord"),
      verificationStatus: String(landlord?.verification_status || "pending"),
      isAdmin: verificationStatus === "admin",
      sessionType: "whatsapp",
      whatsappPhone: canonicalPhone,
    },
    expiresAt: created.expiresAt,
  };
}

export async function getActiveWhatsAppLandlordSession(
  db: SharedDbAdapter,
  params: {
    rawPhone: string;
    sealingSecret: string;
    fallbackSealingSecrets?: string[];
    touch?: boolean;
    nowMs?: number;
    onDiagnostic?: (diag: WhatsAppSessionDiagnostic) => void;
  }
): Promise<AuthenticatedLandlordSession | null> {
  const canonicalPhone = normalizeCanonicalWhatsAppPhone(params.rawPhone);
  if (!canonicalPhone) return null;
  const phoneMasked = maskPhoneForAuthLog(canonicalPhone);

  try {
    const contact = await db.first<{
      phone_number: string;
      landlord_id: number | null;
      wa_session_cipher: string | null;
    }>(
      "SELECT phone_number, landlord_id, wa_session_cipher FROM whatsapp_contacts WHERE phone_number = ?",
      [canonicalPhone]
    );
    if (!contact || !contact.wa_session_cipher) {
      return null;
    }

    let rawToken = await unsealWhatsAppSessionToken(
      contact.wa_session_cipher,
      params.sealingSecret
    );
    let usedFallbackKey = false;

    if (!rawToken && Array.isArray(params.fallbackSealingSecrets)) {
      for (const fallbackSecret of params.fallbackSealingSecrets) {
        const cleanFallback = String(fallbackSecret || "").trim();
        if (!cleanFallback || cleanFallback === params.sealingSecret) continue;
        const candidatePlain = await unsealWhatsAppSessionToken(
          contact.wa_session_cipher,
          cleanFallback
        );
        if (candidatePlain) {
          rawToken = candidatePlain;
          usedFallbackKey = true;
          break;
        }
      }
    }

    if (!rawToken) {
      params.onDiagnostic?.({
        status: "unseal_failed_key_unavailable",
        phoneMasked,
        message:
          "Existing WhatsApp session could not be decrypted; previous sealing key is unavailable. Landlord will be asked to re-authenticate with PIN unless the prior key is supplied via SESSION_SEALING_PREVIOUS_SECRETS.",
      });
      return null;
    }

    const nowMs = typeof params.nowMs === "number" ? params.nowMs : Date.now();
    const session = await validateLandlordSessionByToken(db, rawToken, {
      expectedType: "whatsapp",
      touch: params.touch !== false,
      nowMs,
    });

    if (!session) {
      await db.run(
        "UPDATE whatsapp_contacts SET wa_session_cipher = NULL WHERE phone_number = ?",
        [canonicalPhone]
      );
      params.onDiagnostic?.({
        status: "session_expired_or_revoked",
        phoneMasked,
        message: "WhatsApp session expired (30d max or 14d inactivity) or was revoked.",
      });
      return null;
    }

    const status = session.verificationStatus.toLowerCase().trim();
    if (status === "suspended" || status === "banned" || status === "removed") {
      await revokeAllLandlordSessions(db, session.id, { nowMs });
      return null;
    }

    if (
      session.whatsappPhone &&
      session.whatsappPhone !== canonicalPhone
    ) {
      return null;
    }

    if (usedFallbackKey && params.sealingSecret) {
      try {
        const resealedCipher = await sealWhatsAppSessionToken(
          rawToken,
          params.sealingSecret
        );
        await db.run(
          `UPDATE whatsapp_contacts
           SET wa_session_cipher = ?, updated_at = ?
           WHERE phone_number = ? AND wa_session_cipher = ?`,
          [
            resealedCipher,
            formatUtcSqlite(nowMs),
            canonicalPhone,
            contact.wa_session_cipher,
          ]
        );
        params.onDiagnostic?.({
          status: "resealed_from_fallback",
          phoneMasked,
          message:
            "Decrypted active WhatsApp session with prior sealing key and transparently re-sealed using current SESSION_SEALING_SECRET.",
        });
      } catch (_) {}
    } else {
      params.onDiagnostic?.({
        status: "unsealed_primary",
        phoneMasked,
        message: "Active WhatsApp session decrypted with current sealing secret.",
      });
    }

    return session;
  } catch {
    return null;
  }
}
