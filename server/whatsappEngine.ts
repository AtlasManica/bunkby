import type { Database } from "better-sqlite3";
import {
  issueLandlordPinResetCodeSync,
  verifyAndConsumeLandlordPinResetCodeSync,
} from "./pinReset";
import {
  AnalyticsDbAdapter,
  deriveWhatsAppVisitorId,
  ensureWhatsAppOutboundDispatchesTable,
  formatWhatsAppPortfolioReport,
  formatWhatsAppPropertyReport,
  getLandlordAnalytics,
  getPublicListingViewCounts,
  parseWhatsAppAnalyticsCommand,
  processMetaDeliveryStatusUpdates,
  recordWhatsAppOutboundDispatch,
} from "../shared/analytics";
import {
  establishWhatsAppLandlordSession,
  findLandlordByPhone,
  getActiveWhatsAppLandlordSession,
  getLandlordPhoneIdCandidates,
  hashPinPbkdf2,
  needsPinHashUpgrade,
  normalizeCanonicalWhatsAppPhone,
  resolveSessionSealingConfig,
  revokeAllLandlordSessions,
  SharedDbAdapter,
  verifyPinCrossRuntime,
  type WhatsAppSessionDiagnostic,
} from "../shared/auth";
import {
  appendConfirmedDispatchedListings,
  ensureWhatsAppContactsTable,
  getConfirmedDispatchedListings,
  redactDiagnosticText,
  upsertWhatsAppContact,
} from "../shared/whatsappContacts";
import {
  ensureListingReportsSourceColumn,
  submitWhatsAppListingReport,
} from "../shared/whatsappReports";
import { detectWhatsAppSearchIntent } from "../shared/listingSearch";
import {
  SEARCH_PAGE_SIZE,
  parseIncomingWhatsAppWebhook,
  parseNaturalLanguageQuery,
  searchListingsPaginated,
  encodeSearchPaginationId,
  parseSearchPaginationId,
  buildListingCard,
  extractValidListingImages,
  createTextMessage,
  createButtonMessage,
  createListMessage,
  sendWhatsAppMessage,
  WhatsAppMessagePayload,
  SearchFilters
} from "./whatsappService";

function createEngineAnalyticsAdapter(sqliteDb: Database): SharedDbAdapter & AnalyticsDbAdapter {
  return {
    async first<T = any>(sql: string, params: any[] = []): Promise<T | null> {
      const row = sqliteDb.prepare(sql).get(...params);
      return (row as T) ?? null;
    },
    async all<T = any>(sql: string, params: any[] = []): Promise<T[]> {
      return (sqliteDb.prepare(sql).all(...params) as T[]) ?? [];
    },
    async run(sql: string, params: any[] = []) {
      const info = sqliteDb.prepare(sql).run(...params);
      return {
        changes: typeof info?.changes === "number" ? info.changes : undefined,
        lastRowId: typeof info?.lastInsertRowid === "number" ? Number(info.lastInsertRowid) : undefined,
      };
    },
  };
}

export interface BotProcessResult {
  phone: string;
  action: string;
  replyText?: string;
  outboundPayloads: WhatsAppMessagePayload[];
  searchResultsCount?: number;
  totalMatching?: number;
  createdListingId?: number | string;
  step?: string;
  diagnosticSessionStep?: string | null;
  diagnosticIsReportInput?: boolean;
  diagnosticNote?: string;
  confirmedListingCardIds?: number[];
  deliveryResults?: Array<{
    success: boolean;
    error?: string;
    simulated?: boolean;
    messageId?: string;
  }>;
}

/**
 * Ensures chatbot_sessions and whatsapp_search_state tables exist in the database
 */
export function ensureChatbotTable(db: Database) {
  db.prepare(`
    CREATE TABLE IF NOT EXISTS chatbot_sessions (
      phone_number TEXT PRIMARY KEY,
      current_step TEXT NOT NULL,
      collected_data TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  db.prepare(`
    CREATE TABLE IF NOT EXISTS whatsapp_search_state (
      phone_number TEXT PRIMARY KEY,
      search_key TEXT NOT NULL,
      filters_json TEXT,
      total_matching INTEGER DEFAULT 0,
      dispatched_count INTEGER DEFAULT 0,
      cursor_is_premium INTEGER DEFAULT 0,
      cursor_created_at TEXT,
      cursor_id INTEGER,
      seen_ids TEXT,
      last_page_payload TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
}

/**
 * Core WhatsApp Bot Engine
 * Processes incoming message, updates session state or searches database,
 * constructs outbound Meta WhatsApp payloads, and sends them via Cloud API.
 */
export async function processWhatsAppMessage(
  db: Database,
  rawBody: any,
  baseUrl: string,
  metaConfig?: { accessToken?: string; phoneNumberId?: string; businessAccountId?: string },
  options?: {
    strictMetaOnly?: boolean;
    sealingSecret?: string;
    fallbackSealingSecrets?: string[];
    reportHashSecret?: string;
  }
): Promise<BotProcessResult> {
  const deliveryResults: Array<{
    success: boolean;
    error?: string;
    simulated?: boolean;
    messageId?: string;
  }> = [];
  const diagnosticMeta: { note?: string } = {};
  const result = await processWhatsAppMessageInternal(
    db,
    rawBody,
    baseUrl,
    metaConfig,
    deliveryResults,
    options,
    diagnosticMeta
  );
  result.deliveryResults = deliveryResults;
  if (diagnosticMeta.note && !result.diagnosticNote) {
    result.diagnosticNote = diagnosticMeta.note;
  }
  return result;
}

async function processWhatsAppMessageInternal(
  db: Database,
  rawBody: any,
  baseUrl: string,
  metaConfig?: { accessToken?: string; phoneNumberId?: string; businessAccountId?: string },
  deliveryResults: Array<{
    success: boolean;
    error?: string;
    simulated?: boolean;
    messageId?: string;
  }> = [],
  options?: {
    strictMetaOnly?: boolean;
    sealingSecret?: string;
    fallbackSealingSecrets?: string[];
    reportHashSecret?: string;
  },
  diagnosticMeta: { note?: string } = {}
): Promise<BotProcessResult> {
  ensureChatbotTable(db);
  const sharedDb = createEngineAnalyticsAdapter(db);
  await ensureWhatsAppContactsTable(sharedDb);
  await ensureListingReportsSourceColumn(sharedDb);
  await ensureWhatsAppOutboundDispatchesTable(sharedDb);

  const input = parseIncomingWhatsAppWebhook(rawBody, options);

  if (!input) {
    return {
      phone: "",
      action: options?.strictMetaOnly ? "IGNORED_NON_META" : "IGNORED_EMPTY",
      outboundPayloads: []
    };
  }

  // If this is a Meta delivery/read/failed status update, reconcile outbound dispatches
  // and record WhatsApp impressions strictly for verified 'delivered' listing cards.
  if (input.isStatusUpdate) {
    const statusSummary = await processMetaDeliveryStatusUpdates(sharedDb, input.statuses || []);
    let mismatchNote: string | undefined;
    if (statusSummary.recipientMismatches.length > 0) {
      const summaryMismatches = statusSummary.recipientMismatches
        .slice(0, 5)
        .map(
          (m) =>
            `${m.messageIdPrefix}...(${m.status}): expected ${m.expectedPhoneMasked}, got ${m.actualPhoneMasked}`
        )
        .join("; ");
      mismatchNote = `Recipient mismatch ignored: ${summaryMismatches}`.slice(0, 240);
      console.warn(`[WhatsApp Status Recipient Mismatch] ${mismatchNote}`);
    }
    return {
      phone: input.phone,
      action:
        mismatchNote && statusSummary.processedCount === 0
          ? "STATUS_RECIPIENT_MISMATCH"
          : "STATUS_ACKNOWLEDGED",
      outboundPayloads: [],
      diagnosticNote: mismatchNote,
    };
  }

  const phone = input.phone;
  const text = input.text.trim();
  const lowerText = text.toLowerCase();
  const buttonPayload = input.buttonPayload || "";
  const canonicalPhone = normalizeCanonicalWhatsAppPhone(phone);
  const phoneId = Number(canonicalPhone || phone.replace(/\D/g, "")) || 0;
  const sanitizedSender = phone ? `${phone.slice(0, 4)}***${phone.slice(-3)}` : "unknown";

  const isProdRuntime =
    process.env.NODE_ENV === "production" ||
    process.env.CF_PAGES === "1" ||
    Boolean(process.argv[1]?.endsWith("server.cjs"));

  const resolvedConfig = resolveSessionSealingConfig({
    sessionSealingSecret: options?.sealingSecret || process.env.SESSION_SEALING_SECRET,
    previousSealingSecrets: [
      ...(options?.fallbackSealingSecrets || []),
      ...String(process.env.SESSION_SEALING_PREVIOUS_SECRETS || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ],
    reportHashSecret: options?.reportHashSecret || process.env.REPORT_HASH_SECRET,
    whatsappAppSecret: process.env.WHATSAPP_APP_SECRET,
    metaAppSecret: process.env.META_APP_SECRET,
    legacyWhatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN,
    isProduction: isProdRuntime,
  });
  const sealingSecret = resolvedConfig.primarySecret;
  const fallbackSealingSecrets = resolvedConfig.fallbackSecrets;
  const handleSessionDiagnostic = (diag: WhatsAppSessionDiagnostic) => {
    if (diag.status === "unseal_failed_key_unavailable") {
      diagnosticMeta.note = `Auth session unavailable (${diag.phoneMasked}): ${diag.message}`.slice(0, 240);
      console.warn(`[WhatsApp Auth Diagnostic] ${diagnosticMeta.note}`);
    } else if (diag.status === "resealed_from_fallback") {
      console.log(`[WhatsApp Auth] Session re-sealed onto active key for ${diag.phoneMasked}`);
    }
  };
  const reportHashSecret =
    options?.reportHashSecret ||
    process.env.REPORT_HASH_SECRET ||
    process.env.WHATSAPP_APP_SECRET ||
    process.env.META_APP_SECRET ||
    sealingSecret;

  // Look up active conversation session BEFORE any logging so PINs, OTPs, and report free-text
  // are always redacted before appearing in stdout or diagnostic records.
  const session = db.prepare("SELECT * FROM chatbot_sessions WHERE phone_number = ?").get(phone) as any;
  const diagnosticSessionStep = session?.current_step ? String(session.current_step) : null;
  let diagnosticIsReportInput = diagnosticSessionStep === "AWAITING_REPORT_DETAILS";

  // Automatic WhatsApp Contact Capture (privacy-safe: default marketing_consent = 0)
  try {
    await upsertWhatsAppContact(sharedDb, {
      rawPhone: phone,
      profileName: input.name,
      interactionType: buttonPayload || input.type || "text",
    });
  } catch (_) {}

  const safeLogPreview = redactDiagnosticText(text, {
    sessionStep: diagnosticSessionStep,
    isReportInput: diagnosticIsReportInput,
  }).slice(0, 40);
  console.log(`[WhatsApp Engine Invoked] Processing message from ${sanitizedSender}: "${safeLogPreview}" (Type: ${input.type})`);

  const outboundPayloads: WhatsAppMessagePayload[] = [];
  const outboundRawPhotos: Array<string | null> = [];
  const outboundMeta: Array<{ isListingCard?: boolean; listingId?: number }> = [];
  const confirmedListingCardIds: number[] = [];

  // Helper to append a payload
  const queuePayload = (
    payload: WhatsAppMessagePayload,
    rawPhoto?: string | null,
    meta?: { isListingCard?: boolean; listingId?: number }
  ) => {
    outboundPayloads.push(payload);
    outboundRawPhotos.push(rawPhoto || null);
    outboundMeta.push(meta || {});
  };

  // Helper to dispatch queued payloads to Meta and record pending/failed dispatches ONLY
  // for non-simulated listing_card sends. Impressions are NEVER recorded here on HTTP 200;
  // they are recorded only upon verified Meta 'delivered' webhook status events.
  const dispatchAll = async () => {
    console.log(`[WhatsApp Engine Dispatch] Dispatching ${outboundPayloads.length} response message(s) to ${sanitizedSender}`);
    const hasListingCards = outboundMeta.some((m) => m?.isListingCard && m?.listingId);
    const waVisitorId = hasListingCards
      ? await deriveWhatsAppVisitorId(phone, reportHashSecret)
      : "";

    for (let i = 0; i < outboundPayloads.length; i++) {
      const p = outboundPayloads[i];
      const rawPhoto = outboundRawPhotos[i];
      const meta = outboundMeta[i];
      const res = await sendWhatsAppMessage(p, metaConfig ? { ...metaConfig, rawPhoto } : { rawPhoto });
      const msgId = res.data?.messages?.[0]?.id ? String(res.data.messages[0].id).trim() : undefined;
      deliveryResults.push({
        success: res.success,
        error: res.error,
        simulated: res.simulated,
        messageId: msgId,
      });

      const isSimulatedSend = Boolean(res.simulated);
      const isListingCard = Boolean(meta?.isListingCard && meta?.listingId);
      const numericLid = isListingCard ? Number(meta.listingId) : 0;

      if (!res.success) {
        console.warn(`[WhatsApp Engine Dispatch Warning] Failed sending payload to ${sanitizedSender}: ${res.error}`);
        if (!isSimulatedSend && isListingCard && Number.isInteger(numericLid) && numericLid > 0) {
          try {
            await recordWhatsAppOutboundDispatch(sharedDb, {
              listingId: numericLid,
              recipientPhone: phone,
              visitorId: waVisitorId,
              itemType: "listing_card",
              metaMessageId: null,
              status: "failed",
              errorDetail: res.error || null,
              simulated: false,
            });
          } catch (_) {}
        }
      } else if (!isSimulatedSend && isListingCard && Number.isInteger(numericLid) && numericLid > 0) {
        confirmedListingCardIds.push(numericLid);
        try {
          await recordWhatsAppOutboundDispatch(sharedDb, {
            listingId: numericLid,
            recipientPhone: phone,
            visitorId: waVisitorId,
            itemType: "listing_card",
            metaMessageId: msgId || null,
            status: "pending",
            simulated: false,
          });
        } catch (_) {}
      }
    }

    if (confirmedListingCardIds.length > 0) {
      try {
        const uniqueCardIds = Array.from(new Set(confirmedListingCardIds));
        await appendConfirmedDispatchedListings(sharedDb, phone, uniqueCardIds);
      } catch (_) {}
    }
  };

  // =========================================================================
  // COMMAND: LANDLORD SECURITY PIN RESET VIA WHATSAPP
  // =========================================================================
  const pinResetPhrases = [
    "reset pin",
    "pin reset",
    "forgot pin",
    "reset my pin",
    "forgot my pin",
    "landlord pin reset",
    "reset landlord pin"
  ];
  const isPinResetRequest =
    buttonPayload === "CMD_RESET_PIN" ||
    pinResetPhrases.includes(lowerText) ||
    /\b(reset|forgot)\s+(my\s+)?(landlord\s+|account\s+|security\s+)*pin\b/i.test(lowerText);

  if (isPinResetRequest) {
    const resetResult = issueLandlordPinResetCodeSync(db, phone);
    let pinMsg = "";
    let pinAction = "PIN_RESET_ACCOUNT_NOT_FOUND";

    if (resetResult.ok) {
      pinMsg =
        `🔐 *BunkBy Security PIN Reset*\n\n` +
        `Your one-time verification code is:\n\n` +
        `*${resetResult.code}*\n\n` +
        `• Valid for *${resetResult.expiresMinutes} minutes*\n` +
        `• Single use only\n` +
        `• Do not share this code with anyone\n\n` +
        `Return to the BunkBy website, enter this 6-digit code, and set your new Security PIN.`;
      pinAction = "PIN_RESET_CODE_ISSUED";
    } else if (resetResult.reason === "RATE_LIMITED") {
      pinMsg =
        `⏳ *Too Many Reset Requests*\n\n` +
        `You have reached the hourly limit for PIN reset codes. Please wait about *${resetResult.retryMinutes || 15} minutes* before requesting a new code.`;
      pinAction = "PIN_RESET_RATE_LIMITED";
    } else {
      pinMsg =
        `ℹ️ *No Landlord Account Found*\n\n` +
        `We could not find a BunkBy landlord account registered with this WhatsApp number.\n\n` +
        `If you registered using a different phone number, please send *RESET PIN* from that WhatsApp number, or create a new landlord account on the BunkBy website.`;
    }

    queuePayload(createTextMessage(phone, pinMsg));
    await dispatchAll();
    return {
      phone,
      action: pinAction,
      replyText: pinMsg,
      outboundPayloads,
      diagnosticSessionStep,
      diagnosticIsReportInput,
    };
  }

  // =========================================================================
  // COMMAND: EXPLICIT LANDLORD LOGOUT
  // =========================================================================
  const isLogoutCommand =
    buttonPayload === "CMD_LOGOUT" ||
    ["logout", "log out", "sign out", "signout"].includes(lowerText.replace(/\s+/g, " ").trim());

  if (isLogoutCommand) {
    const activeWaSession = await getActiveWhatsAppLandlordSession(sharedDb, {
      rawPhone: phone,
      sealingSecret,
      fallbackSealingSecrets,
      touch: false,
      onDiagnostic: handleSessionDiagnostic,
    });
    const matchedLandlord = activeWaSession
      ? null
      : await findLandlordByPhone(sharedDb, phone);
    const targetId = activeWaSession?.id || (matchedLandlord?.id ? Number(matchedLandlord.id) : null);
    if (targetId) {
      await revokeAllLandlordSessions(sharedDb, targetId, {
        sessionType: "whatsapp",
        whatsappPhone: phone,
      });
    }
    if (session) {
      db.prepare("DELETE FROM chatbot_sessions WHERE phone_number = ?").run(phone);
    }
    const logoutMsg =
      `🔓 *You have been logged out of your BunkBy landlord session on WhatsApp.*\n\n` +
      `You can continue searching stays anytime. Send *LIST*, *MY LISTINGS*, or *MY STATS* whenever you want to sign back in with your PIN.`;
    queuePayload(
      createButtonMessage(phone, logoutMsg, [
        { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
        { id: "CMD_START_LISTING", title: "🏡 Post Property" },
      ])
    );
    await dispatchAll();
    return {
      phone,
      action: "LANDLORD_LOGOUT",
      replyText: logoutMsg,
      outboundPayloads,
      diagnosticSessionStep,
      diagnosticIsReportInput,
    };
  }

  // =========================================================================
  // COMMAND: UNIVERSAL CANCEL / RESET / EXIT (Works at ANY step)
  // =========================================================================
  const cancelPhrases = [
    "cancel",
    "cancel session",
    "cancel listing",
    "cancel search",
    "❌ cancel",
    "❌ cancel session",
    "❌ cancel search",
    "❌ cancel listing",
    "reset",
    "exit",
    "quit"
  ];
  const cancelPayloads = ["BTN_CANCEL", "CMD_CANCEL", "CMD_CANCEL_LISTING", "SEARCH_CANCEL"];

  if (
    cancelPhrases.includes(lowerText) ||
    cancelPayloads.includes(buttonPayload)
  ) {
    if (session) {
      db.prepare("DELETE FROM chatbot_sessions WHERE phone_number = ?").run(phone);
    }
    db.prepare("DELETE FROM whatsapp_search_state WHERE phone_number = ?").run(phone);
    const cancelMsg = "🚫 *Your current session has been cancelled.* No listing was published.\n\nWhat would you like to do next?";
    queuePayload(
      createButtonMessage(
        phone,
        cancelMsg,
        [
          { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
          { id: "CMD_START_LISTING", title: "🏡 Post Property" },
          { id: "CMD_MY_LISTINGS", title: "📋 My Listings" }
        ],
        "BunkBy Zimbabwe"
      )
    );
    await dispatchAll();
    return {
      phone,
      action: "SESSION_CANCELLED",
      replyText: cancelMsg,
      outboundPayloads
    };
  }

  // =========================================================================
  // COMMAND: WEBSITE WELCOME ENTRY & MAIN MENU (Preserves active sessions)
  // =========================================================================
  const normalizedEntryText = lowerText.replace(/\s+/g, " ").trim();
  const isWelcomeEntryCommand =
    buttonPayload === "CMD_MAIN_MENU" ||
    buttonPayload === "CMD_WELCOME_MENU" ||
    buttonPayload === "CMD_HELP" ||
    normalizedEntryText === "bunkby menu" ||
    normalizedEntryText === "menu" ||
    normalizedEntryText === "main menu" ||
    normalizedEntryText === "help" ||
    normalizedEntryText === "hi bunkby! i would like to find accommodation." ||
    normalizedEntryText === "hi bunkby! i would like assistance." ||
    (!session && ["hi", "hello", "hey", "start", "hi bunkby"].includes(normalizedEntryText));

  if (isWelcomeEntryCommand) {
    const activeSessionNotice = session
      ? `\n\nℹ️ _You have an active session in progress. Reply with your current step to continue, or send *CANCEL* to start fresh._`
      : "";
    const welcomeMsg =
      `👋 *Welcome to BunkBy!*\n` +
      `Your direct marketplace for *Hospitality Stays, Commercial Properties & Rentals* with transparent pricing and zero agent fees.\n\n` +
      `🌍 *What would you like to do today?*\n` +
      `🔍 *Find Accommodation:* Tap *Search Stays* or send a location (e.g. _"cottage in Avondale under $250"_)\n` +
      `🏡 *List a Property:* Tap *Post a Listing* or send *LIST*\n` +
      `📋 *Account & Analytics:* Tap *My Listings* or send *MY STATS*\n` +
      `🔐 *Account Recovery:* Send *RESET PIN* | *LOGOUT* to sign out\n` +
      `❓ *Help:* Send *HELP* or *CANCEL* anytime` +
      activeSessionNotice;

    queuePayload(
      createButtonMessage(
        phone,
        welcomeMsg,
        [
          { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
          { id: "CMD_START_LISTING", title: "🏡 Post a Listing" },
          { id: "CMD_MY_LISTINGS", title: "📋 My Listings" }
        ],
        "BunkBy Zimbabwe",
        "Property & Accommodation Marketplace"
      )
    );
    await dispatchAll();
    return {
      phone,
      action: "WELCOME_MENU",
      replyText: welcomeMsg,
      outboundPayloads,
      diagnosticSessionStep,
      diagnosticIsReportInput,
    };
  }

  // Helper: Execute scalable paginated search (5 listings per page) & persist per-user cursor/seen state
  const executeAndSendSearchPage = async (opts: {
    filters: SearchFilters;
    displayQuery: string;
    categoryLabel?: string;
    requestedOffset: number;
    pagePayloadId?: string;
  }): Promise<BotProcessResult> => {
    const cleanQ = (opts.displayQuery || "").trim();
    const catToken = opts.filters.category && opts.filters.category !== "all" ? opts.filters.category : "";
    const propTypeToken = opts.filters.propertyType || "";
    const canonicalFilters = {
      category: catToken || "all",
      propertyType: propTypeToken,
      city: opts.filters.city || "",
      suburb: opts.filters.suburb || "",
      minPrice: opts.filters.minPrice ?? null,
      maxPrice: opts.filters.maxPrice ?? null,
      priceCycle: opts.filters.priceCycle || "",
      amenities: opts.filters.amenities || [],
      keywords: opts.filters.keywords || [],
      query: cleanQ.toLowerCase()
    };
    const searchKey = JSON.stringify(canonicalFilters);

    const existingState = db
      .prepare("SELECT * FROM whatsapp_search_state WHERE phone_number = ?")
      .get(phone) as any;

    // 1. Protect against accidental repeated taps on an already-dispatched Next button
    if (
      opts.pagePayloadId &&
      existingState &&
      existingState.search_key === searchKey &&
      (existingState.last_page_payload === opts.pagePayloadId || opts.requestedOffset < Number(existingState.dispatched_count || 0))
    ) {
      const dispatched = Number(existingState.dispatched_count || 0);
      const total = Number(existingState.total_matching || dispatched);
      if (dispatched < total) {
        const nextBtnId = encodeSearchPaginationId(dispatched, catToken || "all", propTypeToken, cleanQ);
        const dupNotice = `ℹ️ *Results 1–${dispatched} of ${total} were already sent above.*\nTap *Next 5 Results* below to view the next batch (${total - dispatched} remaining), or start a new search.`;
        queuePayload(
          createButtonMessage(
            phone,
            dupNotice,
            [
              { id: nextBtnId, title: "⏩ Next 5 Results" },
              { id: "CMD_SEARCH_MENU", title: "🔍 New Search" },
              { id: "CMD_START_LISTING", title: "🏡 Post Property" }
            ],
            "Search Navigation"
          )
        );
      } else {
        const doneNotice = `✅ *All ${total} matching properties have already been sent above.*`;
        queuePayload(
          createButtonMessage(
            phone,
            doneNotice,
            [
              { id: "CMD_SEARCH_MENU", title: "🔍 New Search" },
              { id: "CMD_MY_LISTINGS", title: "📋 My Listings" },
              { id: "CMD_START_LISTING", title: "🏡 Post Property" }
            ],
            "End of Results"
          )
        );
      }
      await dispatchAll();
      return {
        phone,
        action: "SEARCH_DUPLICATE_PAGE_GUARDED",
        searchResultsCount: 0,
        totalMatching: total,
        outboundPayloads
      };
    }

    // 2. Build DB query filters (use cursor + seen IDs when advancing from stored state)
    const queryFilters: SearchFilters = { ...opts.filters };
    let priorSeenIds: number[] = [];
    let startIndexOffset = opts.requestedOffset;

    if (
      opts.requestedOffset > 0 &&
      existingState &&
      existingState.search_key === searchKey &&
      opts.requestedOffset === Number(existingState.dispatched_count || 0)
    ) {
      try {
        priorSeenIds = JSON.parse(existingState.seen_ids || "[]");
      } catch {
        priorSeenIds = [];
      }
      if (existingState.cursor_created_at && existingState.cursor_id !== null && existingState.cursor_id !== undefined) {
        queryFilters.cursorTier = Number(existingState.cursor_is_premium ?? 1);
        queryFilters.cursorIsPremium = Number(existingState.cursor_is_premium ?? 1);
        queryFilters.cursorCreatedAt = String(existingState.cursor_created_at);
        queryFilters.cursorId = Number(existingState.cursor_id);
      } else {
        queryFilters.offset = opts.requestedOffset;
      }
      queryFilters.excludeIds = priorSeenIds;
      startIndexOffset = Number(existingState.dispatched_count || opts.requestedOffset);
    } else if (opts.requestedOffset > 0) {
      // Check if an older state exists or if this is a stateless PAGE_ jump
      if (existingState && existingState.search_key === searchKey) {
        try {
          priorSeenIds = JSON.parse(existingState.seen_ids || "[]");
        } catch {
          priorSeenIds = [];
        }
        queryFilters.excludeIds = priorSeenIds;
      }
      queryFilters.offset = opts.requestedOffset;
    } else {
      // Fresh search resets prior search state for this phone number
      db.prepare("DELETE FROM whatsapp_search_state WHERE phone_number = ?").run(phone);
    }

    const pageRes = searchListingsPaginated(db, queryFilters, SEARCH_PAGE_SIZE);
    const { results, totalMatching, nextCursor, hasMore, usedCityFallback, fallbackCityName } = pageRes;

    const locDisplay = cleanQ || "All Locations";
    const catNote = opts.categoryLabel
      ? ` (${opts.categoryLabel})`
      : propTypeToken
      ? ` (${propTypeToken})`
      : catToken
      ? ` (${catToken})`
      : "";
    const locNote = cleanQ && cleanQ.toLowerCase() !== "all" ? ` in "${cleanQ}"` : "";

    if (results.length === 0) {
      const noResultsMsg =
        opts.requestedOffset > 0
          ? `✅ *You have reached the end of all matching listings${catNote}${locNote}.*\n\nTap *New Search* to refine your search or explore another area.`
          : `🏡 No active${catNote} listings are available${locNote ? locNote : ` in *"${locDisplay}"*`} right now.\n\nNew properties are added regularly, so please try again some other time.\n\n💡 *Try:* Broadening your area (e.g. *Harare*, *Bulawayo*, or *All Locations*), switching category, or posting a listing for free.`;
      queuePayload(
        createButtonMessage(
          phone,
          noResultsMsg,
          [
            { id: "CMD_SEARCH_MENU", title: "🔍 New Search" },
            { id: "CMD_START_LISTING", title: "🏡 Post Property" }
          ],
          opts.requestedOffset > 0 ? "End of Results" : "No Listings Found"
        )
      );
      await dispatchAll();
      return {
        phone,
        action: opts.requestedOffset > 0 ? "SEARCH_END_OF_RESULTS" : "SEARCH_RESULTS",
        searchResultsCount: 0,
        totalMatching,
        replyText: noResultsMsg,
        outboundPayloads
      };
    }

    const startNum = startIndexOffset + 1;
    const endNum = startIndexOffset + results.length;
    const newSeenIds = Array.from(new Set([...priorSeenIds, ...results.map(r => Number(r.id))]));
    const updatedDispatched = opts.requestedOffset > 0 ? startIndexOffset + results.length : results.length;
    const realHasMore = hasMore;

    const persistedFiltersPayload = {
      ...opts.filters,
      rawQuery: cleanQ,
    };

    db.prepare(`
      INSERT INTO whatsapp_search_state (
        phone_number, search_key, filters_json, total_matching, dispatched_count,
        cursor_is_premium, cursor_created_at, cursor_id, seen_ids, last_page_payload, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(phone_number) DO UPDATE SET
        search_key = excluded.search_key,
        filters_json = excluded.filters_json,
        total_matching = excluded.total_matching,
        dispatched_count = excluded.dispatched_count,
        cursor_is_premium = excluded.cursor_is_premium,
        cursor_created_at = excluded.cursor_created_at,
        cursor_id = excluded.cursor_id,
        seen_ids = excluded.seen_ids,
        last_page_payload = excluded.last_page_payload,
        updated_at = CURRENT_TIMESTAMP
    `).run(
      phone,
      searchKey,
      JSON.stringify(persistedFiltersPayload),
      totalMatching,
      updatedDispatched,
      nextCursor ? nextCursor.tier : 1,
      nextCursor ? nextCursor.created_at : null,
      nextCursor ? nextCursor.id : null,
      JSON.stringify(newSeenIds),
      opts.pagePayloadId || ""
    );

    const headerMsg = usedCityFallback && fallbackCityName
      ? `🏡 *No exact listings in "${opts.filters.suburb || cleanQ}" — showing ${startNum}–${endNum} of ${totalMatching}${catNote} in ${fallbackCityName}:*`
      : `🏡 *Showing ${startNum}–${endNum} of ${totalMatching}${catNote}${locNote}:*`;
    queuePayload(createTextMessage(phone, headerMsg, false));

    for (let i = 0; i < results.length; i++) {
      const listing = results[i];
      const validPhotos = extractValidListingImages(listing.image_url);
      queuePayload(
        buildListingCard(listing, baseUrl, phone, startNum + i),
        validPhotos[0] || null,
        { isListingCard: true, listingId: Number(listing.id) }
      );
    }

    const navButtons: Array<{ id: string; title: string }> = [];
    if (realHasMore) {
      const nextId = encodeSearchPaginationId(updatedDispatched, catToken || "all", propTypeToken, cleanQ);
      navButtons.push({ id: nextId, title: "⏩ Next 5 Results" });
      navButtons.push({ id: "CMD_SEARCH_MENU", title: "🔍 New Search" });
      navButtons.push({ id: "CMD_START_LISTING", title: "🏡 Post Property" });
    } else {
      navButtons.push({ id: "CMD_SEARCH_MENU", title: "🔍 New Search" });
      navButtons.push({ id: "CMD_REPORT_MENU", title: "🚩 Report Listing" });
      navButtons.push({ id: "CMD_START_LISTING", title: "🏡 Post Property" });
    }

    const remaining = Math.max(0, totalMatching - endNum);
    const footerText = realHasMore
      ? `📄 *Showing ${startNum}–${endNum} of ${totalMatching}* (${remaining} more available).\nReply *REPORT [ID]* on any property to flag an issue.\nTap *Next 5 Results* below or visit *bunkby.com* for maps & full galleries.`
      : `✅ *End of results (${endNum} of ${totalMatching} shown).*\nTap *Report Listing* or reply *REPORT [ID]* if you spot an issue.`;

    queuePayload(
      createButtonMessage(
        phone,
        footerText,
        navButtons,
        "BunkBy Search"
      )
    );

    await dispatchAll();
    return {
      phone,
      action: "SEARCH_RESULTS",
      searchResultsCount: results.length,
      totalMatching,
      replyText: headerMsg,
      outboundPayloads,
      confirmedListingCardIds,
      diagnosticSessionStep,
      diagnosticIsReportInput,
    };
  };

  // Helper: Send 4-category Interactive List for Listing Creation
  const queueListingCategoryMenu = (bodyText: string) => {
    queuePayload(
      createListMessage(
        phone,
        "Post on BunkBy",
        bodyText,
        "Choose Category",
        [
          {
            title: "Property Categories",
            rows: [
              { id: "CAT_RESIDENTIAL", title: "Residential Rentals", description: "Rooms, cottages, flats & full houses" },
              { id: "CAT_HOSPITALITY", title: "Hospitality & Stays", description: "Guesthouses, lodges, hotels & B&Bs" },
              { id: "CAT_COMMERCIAL", title: "Commercial Properties", description: "Shops, offices, warehouses & market tables" },
              { id: "CAT_STUDENT", title: "Student Accommodation", description: "Student hostels, boarding houses & rooms" }
            ]
          },
          {
            title: "Options",
            rows: [
              { id: "BTN_CANCEL", title: "❌ Cancel Session", description: "Cancel listing and return to main menu" }
            ]
          }
        ],
        "Select a category or reply CANCEL anytime"
      )
    );
  };

  // Helper: Send Subtype Interactive List for any category
  const queuePropertyTypeMenu = (category: string, bodyText: string) => {
    if (category === "commercial") {
      queuePayload(
        createListMessage(
          phone,
          "Commercial Space Type",
          bodyText,
          "Choose Space Type",
          [
            {
              title: "Commercial Subtypes",
              rows: [
                { id: "CTYPE_SHOP", title: "Retail Shop", description: "Shops, boutiques & storefronts (Shop)" },
                { id: "CTYPE_COMMERCIAL", title: "Offices / Commercial", description: "Office suites & general commercial spaces" },
                { id: "CTYPE_WAREHOUSE", title: "Warehouse", description: "Warehouses & industrial storage" },
                { id: "CTYPE_TABLE", title: "Market Stall / Table", description: "Flea market tables, stalls & booths" }
              ]
            },
            {
              title: "Options",
              rows: [
                { id: "BTN_CANCEL", title: "❌ Cancel", description: "Exit listing and return to main menu" }
              ]
            }
          ]
        )
      );
    } else if (category === "student") {
      queuePayload(
        createListMessage(
          phone,
          "Student Accommodation",
          bodyText,
          "Choose Space Type",
          [
            {
              title: "Student Housing Types",
              rows: [
                { id: "STYPE_HOSTEL", title: "Student Hostel", description: "Purpose-built student hostel accommodation" },
                { id: "STYPE_BOARDING", title: "Boarding House", description: "Student boarding house near campus" },
                { id: "STYPE_SINGLE", title: "Single Student Room", description: "Private room for one student" },
                { id: "STYPE_SHARED", title: "Shared Student Room", description: "2-sleeper or shared student room" }
              ]
            },
            {
              title: "Options",
              rows: [
                { id: "BTN_CANCEL", title: "❌ Cancel", description: "Exit listing and return to main menu" }
              ]
            }
          ]
        )
      );
    } else if (category === "hospitality") {
      queuePayload(
        createListMessage(
          phone,
          "Hospitality & Stays",
          bodyText,
          "Choose Stay Type",
          [
            {
              title: "Hospitality Types",
              rows: [
                { id: "HTYPE_GUESTHOUSE", title: "Guesthouse", description: "Private guesthouse accommodation" },
                { id: "HTYPE_LODGE_GH", title: "Lodge / Guesthouse", description: "Lodge & guesthouse property" },
                { id: "HTYPE_LODGE", title: "Lodge", description: "Safari, bush or holiday lodge" },
                { id: "HTYPE_HOTEL", title: "Hotel", description: "Hotel room or suite" },
                { id: "HTYPE_BNB", title: "Bed & Breakfast", description: "Cozy B&B with morning breakfast" }
              ]
            },
            {
              title: "Options",
              rows: [
                { id: "BTN_CANCEL", title: "❌ Cancel", description: "Exit listing and return to main menu" }
              ]
            }
          ]
        )
      );
    } else {
      queuePayload(
        createListMessage(
          phone,
          "Residential Property",
          bodyText,
          "Select Property Type",
          [
            {
              title: "Residential Types",
              rows: [
                { id: "RTYPE_ROOM", title: "Single Room", description: "Single residential room" },
                { id: "RTYPE_COTTAGE", title: "Cottage", description: "Self-contained garden cottage" },
                { id: "RTYPE_2ROOMS", title: "2 rooms", description: "Two-room rental unit" },
                { id: "RTYPE_3ROOMS", title: "3 rooms", description: "Three-room rental home" },
                { id: "RTYPE_HOUSE", title: "Full house", description: "Entire residential house" },
                { id: "RTYPE_FLAT", title: "Apartment / Flat", description: "Apartment or flat" },
                { id: "RTYPE_TOWNHOUSE", title: "Townhouse / Cluster", description: "Cluster or townhouse" },
                { id: "RTYPE_SHARED", title: "Shared Space", description: "Shared flat or house space" },
                { id: "RTYPE_SALE", title: "House Sale", description: "Property available for sale" }
              ]
            },
            {
              title: "Options",
              rows: [
                { id: "BTN_CANCEL", title: "❌ Cancel", description: "Exit listing and return to main menu" }
              ]
            }
          ]
        )
      );
    }
  };

  // Helper: Send 4-category Interactive List for Property Search
  const queueSearchCategoryMenu = (bodyText: string) => {
    queuePayload(
      createListMessage(
        phone,
        "Search BunkBy",
        bodyText,
        "Choose Category",
        [
          {
            title: "Property Categories",
            rows: [
              { id: "SEARCH_CAT_RESIDENTIAL", title: "Residential Rentals", description: "Rooms, cottages, flats & houses" },
              { id: "SEARCH_CAT_HOSPITALITY", title: "Hospitality & Stays", description: "Guesthouses, lodges, hotels & B&Bs" },
              { id: "SEARCH_CAT_COMMERCIAL", title: "Commercial Properties", description: "Shops, offices, warehouses & stalls" },
              { id: "SEARCH_CAT_STUDENT", title: "Student Accommodation", description: "Hostels, boarding houses & rooms" }
            ]
          },
          {
            title: "Options",
            rows: [
              { id: "BTN_CANCEL", title: "❌ Cancel Search", description: "Exit search and return to main menu" }
            ]
          }
        ],
        "Or type e.g. 'shops in Harare' anytime"
      )
    );
  };

  // Helper: Send Commercial Subtype Filter List for Search
  const queueSearchCommercialSubtypeMenu = (bodyText: string) => {
    queuePayload(
      createListMessage(
        phone,
        "Commercial Search",
        bodyText,
        "Choose Space Type",
        [
          {
            title: "Commercial Subtypes",
            rows: [
              { id: "SEARCH_SUBTYPE_ALL", title: "All Commercial Spaces", description: "Show shops, offices, warehouses & tables" },
              { id: "SEARCH_SUBTYPE_SHOP", title: "Retail Shops", description: "Shops, boutiques & storefronts (Shop)" },
              { id: "SEARCH_SUBTYPE_COMMERCIAL", title: "Offices / Commercial", description: "Office suites & general commercial spaces" },
              { id: "SEARCH_SUBTYPE_WAREHOUSE", title: "Warehouses", description: "Industrial warehouses & storage spaces" },
              { id: "SEARCH_SUBTYPE_TABLE", title: "Market Stalls / Tables", description: "Flea market tables, stalls & booths" }
            ]
          },
          {
            title: "Options",
            rows: [
              { id: "BTN_CANCEL", title: "❌ Cancel Search", description: "Exit search and return to main menu" }
            ]
          }
        ]
      )
    );
  };

  // Helper: Start property listing flow for authenticated landlord
  const startListingFlowForLandlord = async (
    landlordId: number,
    landlordName: string,
    bannerPrefix = ""
  ): Promise<BotProcessResult> => {
    const initialData = JSON.stringify({
      phone_number: phone,
      landlord_id: landlordId,
      contact_phone: phone,
      landlord_name: landlordName || input.name || `WhatsApp Host (${phone})`
    });

    db.prepare(`
      INSERT INTO chatbot_sessions (phone_number, current_step, collected_data, updated_at)
      VALUES (?, 'AWAITING_CATEGORY', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(phone_number) DO UPDATE SET
        current_step = 'AWAITING_CATEGORY',
        collected_data = excluded.collected_data,
        updated_at = CURRENT_TIMESTAMP
    `).run(phone, initialData);

    const stepMsg =
      bannerPrefix +
      "🏡 *Welcome to BunkBy Listing Assistant!*\n\nLet's get your property published directly with zero agent fees.\n\n*Step 1/8: Choose Property Category*\nTap *Choose Category* below to select from:\n• Residential Rentals\n• Hospitality & Stays\n• Commercial Properties\n• Student Accommodation";
    queueListingCategoryMenu(stepMsg);

    await dispatchAll();
    return {
      phone,
      action: "SESSION_STARTED",
      step: "AWAITING_CATEGORY",
      replyText: stepMsg,
      outboundPayloads,
      diagnosticSessionStep,
      diagnosticIsReportInput,
    };
  };

  // Helper: Execute landlord analytics command for authenticated landlord
  const runAnalyticsCommand = async (
    analyticsCmd: NonNullable<ReturnType<typeof parseWhatsAppAnalyticsCommand>>,
    requesterId: number,
    isAdmin: boolean
  ): Promise<BotProcessResult> => {
    if (analyticsCmd.kind === "PROPERTY_HELP") {
      const helpMsg =
        `📊 *BunkBy Property Analytics*\n\n` +
        `To view analytics for a specific listing, reply:\n` +
        `• *PROPERTY STATS [ID]* (e.g. *PROPERTY STATS 12*)\n\n` +
        `Or check your overall performance:\n` +
        `• *MY STATS*\n` +
        `• *TODAY STATS*\n` +
        `• *WEEKLY REPORT*\n` +
        `• *MONTHLY REPORT*`;
      queuePayload(
        createButtonMessage(phone, helpMsg, [
          { id: "CMD_MY_STATS", title: "📊 My Stats" },
          { id: "CMD_MY_LISTINGS", title: "📋 My Listings" },
        ])
      );
      await dispatchAll();
      return { phone, action: "ANALYTICS_HELP", replyText: helpMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    if (analyticsCmd.kind === "PROPERTY") {
      const result = await getLandlordAnalytics(sharedDb, {
        requesterId,
        isAdmin,
        filterListingId: analyticsCmd.listingId,
      });

      if (result.notFound) {
        const notFoundMsg = `⚠️ Property #${analyticsCmd.listingId} was not found.\n\nReply *MY LISTINGS* to view your properties and their IDs.`;
        queuePayload(
          createButtonMessage(phone, notFoundMsg, [
            { id: "CMD_MY_LISTINGS", title: "📋 My Listings" },
            { id: "CMD_MY_STATS", title: "📊 My Stats" },
          ])
        );
        await dispatchAll();
        return { phone, action: "ANALYTICS_NOT_FOUND", replyText: notFoundMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      if (result.forbidden || result.properties.length === 0) {
        const forbiddenMsg =
          `⛔ *Access Denied*\n\n` +
          `You can only view analytics for properties owned by your BunkBy landlord account.\n\n` +
          `Reply *MY STATS* or *MY LISTINGS* to check your own properties.`;
        queuePayload(
          createButtonMessage(phone, forbiddenMsg, [
            { id: "CMD_MY_STATS", title: "📊 My Stats" },
            { id: "CMD_MY_LISTINGS", title: "📋 My Listings" },
          ])
        );
        await dispatchAll();
        return { phone, action: "ANALYTICS_FORBIDDEN", replyText: forbiddenMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      const reportMsg = formatWhatsAppPropertyReport(result.properties[0], "ALL");
      queuePayload(
        createButtonMessage(phone, reportMsg, [
          { id: "CMD_MY_STATS", title: "📊 Portfolio Stats" },
          { id: "CMD_MY_LISTINGS", title: "📋 My Listings" },
        ])
      );
      await dispatchAll();
      return { phone, action: "ANALYTICS_PROPERTY_REPORT", replyText: reportMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    const focus =
      analyticsCmd.kind === "TODAY"
        ? "TODAY"
        : analyticsCmd.kind === "WEEKLY"
        ? "WEEKLY"
        : analyticsCmd.kind === "MONTHLY"
        ? "MONTHLY"
        : "ALL";
    const result = await getLandlordAnalytics(sharedDb, {
      requesterId,
      isAdmin,
    });
    const reportMsg = formatWhatsAppPortfolioReport(result, focus);
    queuePayload(
      createButtonMessage(phone, reportMsg, [
        { id: "CMD_TODAY_STATS", title: "📅 Today Stats" },
        { id: "CMD_WEEKLY_REPORT", title: "📈 Weekly Report" },
        { id: "CMD_MY_LISTINGS", title: "📋 My Listings" },
      ])
    );
    await dispatchAll();
    return { phone, action: `ANALYTICS_${focus}_REPORT`, replyText: reportMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
  };

  // Helper: Execute MY LISTINGS / DELETE for authenticated landlord
  const runMyListingsCommand = async (
    landlordId: number,
    cmdText: string,
    cmdPayload?: string
  ): Promise<BotProcessResult> => {
    const cmdLower = cmdText.toLowerCase().trim();
    const candidates = Array.from(
      new Set([landlordId, ...getLandlordPhoneIdCandidates(phone)])
    );
    const idPlaceholders = candidates.map(() => "?").join(", ");
    const last9 = phone.replace(/\D/g, "").slice(-9);

    const confirmMatch = cmdPayload?.match(/^DEL_CONFIRM_(\d+)$/);
    const promptMatch = cmdPayload?.match(/^DEL_PROMPT_(\d+)$/);
    const textDelMatch = cmdLower.match(/^(?:delete|del|remove)\s+(\d+)$/);

    if (confirmMatch) {
      const delId = Number(confirmMatch[1]);
      db.prepare(`
        UPDATE listings
        SET verification_status = 'Delisted'
        WHERE id = ?
          AND COALESCE(verification_status, 'Active') NOT IN ('Hidden', 'Removed')
          AND (
            landlord_id IN (${idPlaceholders}) OR
            (landlord_id IS NULL AND (contact_phone = ? OR contact_phone LIKE ?))
          )
      `).run(delId, ...candidates, phone, `%${last9}%`);
      const delMsg = `🗑️ *Listing #${delId} has been removed from BunkBy.*`;
      queuePayload(
        createButtonMessage(phone, delMsg, [
          { id: "CMD_MY_LISTINGS", title: "📋 My Listings" },
          { id: "CMD_START_LISTING", title: "🏡 Post Property" },
          { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" }
        ])
      );
      await dispatchAll();
      return { phone, action: "LISTING_DELETED", replyText: delMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    if (promptMatch || textDelMatch) {
      const targetId = Number(promptMatch ? promptMatch[1] : textDelMatch![1]);
      const target = db.prepare(`
        SELECT id, title, suburb FROM listings
        WHERE id = ? AND verification_status != 'Delisted'
          AND COALESCE(verification_status, 'Active') NOT IN ('Hidden', 'Removed')
          AND (
            landlord_id IN (${idPlaceholders}) OR
            (landlord_id IS NULL AND (contact_phone = ? OR contact_phone LIKE ?))
          )
      `).get(targetId, ...candidates, phone, `%${last9}%`) as any;
      if (!target) {
        const notFoundMsg = `⚠️ Listing #${targetId} was not found under your landlord account.`;
        queuePayload(createTextMessage(phone, notFoundMsg));
        await dispatchAll();
        return { phone, action: "DELETE_NOT_FOUND", replyText: notFoundMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }
      const confirmPrompt = `⚠️ *Confirm Deletion of Listing #${target.id}*\n\n"${target.title}" in ${target.suburb}\n\nAre you sure?`;
      queuePayload(
        createButtonMessage(phone, confirmPrompt, [
          { id: `DEL_CONFIRM_${target.id}`, title: "🗑️ Yes, Delete" },
          { id: "CMD_MY_LISTINGS", title: "❌ Cancel / Keep" }
        ])
      );
      await dispatchAll();
      return { phone, action: "DELETE_CONFIRMATION_PROMPT", replyText: confirmPrompt, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    const items = db.prepare(
      `SELECT id, title, suburb, price, rent_cycle FROM listings
       WHERE verification_status != 'Delisted'
         AND COALESCE(verification_status, 'Active') NOT IN ('Hidden', 'Removed')
         AND (landlord_id IN (${idPlaceholders}) OR (landlord_id IS NULL AND (contact_phone = ? OR contact_phone LIKE ?)))
       ORDER BY id DESC LIMIT 10`
    ).all(...candidates, phone, `%${last9}%`) as any[];

    if (items.length === 0) {
      const emptyMsg = "📋 *You currently have no active listings on BunkBy.*\n\nWould you like to post a property?";
      queuePayload(
        createButtonMessage(phone, emptyMsg, [
          { id: "CMD_START_LISTING", title: "🏡 Post Property" },
          { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" }
        ])
      );
      await dispatchAll();
      return { phone, action: "NO_MY_LISTINGS", replyText: emptyMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    const itemIds = items.map((i) => Number(i.id)).filter((id) => Number.isInteger(id) && id > 0);
    const viewCounts = await getPublicListingViewCounts(sharedDb, itemIds);

    let listSummary = `📋 *Your Active BunkBy Listings (${items.length}):*\n\n`;
    for (const item of items) {
      const views = viewCounts[String(item.id)] || 0;
      listSummary += `• *#${item.id}*: ${item.title} (${item.suburb}) - $${item.price}/${item.rent_cycle || "Month"} · ${views} views\n`;
    }
    listSummary += `\nReply *PROPERTY STATS [ID]* or *MY STATS* for analytics, or *delete [id]* to remove:`;
    queuePayload(
      createButtonMessage(phone, listSummary, [
        { id: "CMD_MY_STATS", title: "📊 My Stats" },
        { id: `DEL_PROMPT_${items[0].id}`, title: `🗑️ Delete #${items[0].id}` },
        { id: "CMD_START_LISTING", title: "🏡 Add Listing" }
      ])
    );
    await dispatchAll();
    return { phone, action: "MY_LISTINGS_LISTED", replyText: listSummary, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
  };

  // =========================================================================
  // ACTIVE CONVERSATION STATE MACHINE (REPORT, AUTH, REGISTRATION, SEARCH, LISTING)
  // =========================================================================
  if (session) {
    const currentStep = session.current_step;
    let data: any = {};
    try {
      data = JSON.parse(session.collected_data || "{}");
    } catch {
      data = {};
    }

    // --- REPORT FLOW STEP: AWAITING_REPORT_DETAILS ---
    if (currentStep === "AWAITING_REPORT_DETAILS") {
      diagnosticIsReportInput = true;
      const dispatchedIds = await getConfirmedDispatchedListings(sharedDb, phone);
      const reportResult = await submitWhatsAppListingReport(sharedDb, {
        listingId: Number(data.reportListingId || 0),
        reporterPhone: phone,
        reporterName: input.name,
        reasonText: text,
        hashSecret: reportHashSecret,
        dispatchedListingIds: dispatchedIds,
      });

      if (reportResult.ok) {
        db.prepare("DELETE FROM chatbot_sessions WHERE phone_number = ?").run(phone);
        queuePayload(
          createButtonMessage(phone, reportResult.userMessage, [
            { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
            { id: "CMD_MAIN_MENU", title: "🏠 Main Menu" },
          ])
        );
        await dispatchAll();
        return {
          phone,
          action: "WHATSAPP_REPORT_SUBMITTED",
          replyText: reportResult.userMessage,
          outboundPayloads,
          diagnosticSessionStep,
          diagnosticIsReportInput,
        };
      } else if (reportResult.code === "REASON_TOO_SHORT") {
        queuePayload(
          createButtonMessage(phone, reportResult.userMessage, [
            { id: "BTN_CANCEL", title: "❌ Cancel" },
          ])
        );
        await dispatchAll();
        return {
          phone,
          action: "REPORT_REASON_TOO_SHORT",
          step: "AWAITING_REPORT_DETAILS",
          replyText: reportResult.userMessage,
          outboundPayloads,
          diagnosticSessionStep,
          diagnosticIsReportInput,
        };
      } else {
        db.prepare("DELETE FROM chatbot_sessions WHERE phone_number = ?").run(phone);
        queuePayload(
          createButtonMessage(phone, reportResult.userMessage, [
            { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
            { id: "CMD_MAIN_MENU", title: "🏠 Main Menu" },
          ])
        );
        await dispatchAll();
        return {
          phone,
          action: `REPORT_${reportResult.code || "FAILED"}`,
          replyText: reportResult.userMessage,
          outboundPayloads,
          diagnosticSessionStep,
          diagnosticIsReportInput,
        };
      }
    }

    // --- LANDLORD AUTH FLOW: AWAITING_LANDLORD_PIN_AUTH ---
    if (currentStep === "AWAITING_LANDLORD_PIN_AUTH") {
      const cleanCandidate = text.trim();
      const landlordRow = db.prepare("SELECT * FROM landlords WHERE id = ?").get(data.landlordId) as any;

      if (!landlordRow || !landlordRow.account_pin) {
        db.prepare("DELETE FROM chatbot_sessions WHERE phone_number = ?").run(phone);
        const msg = `⚠️ Your landlord account could not be verified automatically. Please try *LIST* or *RESET PIN*.`;
        queuePayload(createTextMessage(phone, msg));
        await dispatchAll();
        return { phone, action: "LANDLORD_AUTH_ACCOUNT_MISSING", replyText: msg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      const validPin = await verifyPinCrossRuntime(cleanCandidate, String(landlordRow.account_pin));
      if (!validPin) {
        const nextAttempts = Number(data.pinAttempts || 0) + 1;
        if (nextAttempts >= 5) {
          db.prepare("DELETE FROM chatbot_sessions WHERE phone_number = ?").run(phone);
          const lockedMsg =
            `🔒 *Too many incorrect PIN attempts.*\n\n` +
            `Please tap *Forgot PIN* or send *RESET PIN* to verify via one-time code, or tap *Search Stays*.`;
          queuePayload(
            createButtonMessage(phone, lockedMsg, [
              { id: "CMD_RESET_PIN", title: "🔑 Forgot PIN" },
              { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
            ])
          );
          await dispatchAll();
          return { phone, action: "LANDLORD_PIN_LOCKED", replyText: lockedMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
        }

        data.pinAttempts = nextAttempts;
        db.prepare("UPDATE chatbot_sessions SET collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
          .run(JSON.stringify(data), phone);
        const retryMsg =
          `🔒 *Incorrect Security PIN.* (${5 - nextAttempts} attempt${5 - nextAttempts === 1 ? "" : "s"} left)\n\n` +
          `Please enter your 4 to 8 digit Security PIN, tap *Forgot PIN*, or tap *Cancel*:`;
        queuePayload(
          createButtonMessage(phone, retryMsg, [
            { id: "CMD_RESET_PIN", title: "🔑 Forgot PIN" },
            { id: "BTN_CANCEL", title: "❌ Cancel" },
          ])
        );
        await dispatchAll();
        return { phone, action: "LANDLORD_PIN_RETRY", step: "AWAITING_LANDLORD_PIN_AUTH", replyText: retryMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      if (needsPinHashUpgrade(String(landlordRow.account_pin))) {
        const upgradedHash = await hashPinPbkdf2(cleanCandidate);
        db.prepare("UPDATE landlords SET account_pin = ?, auth_token = NULL WHERE id = ?")
          .run(upgradedHash, landlordRow.id);
      }

      const { session: established } = await establishWhatsAppLandlordSession(sharedDb, {
        landlordId: Number(landlordRow.id),
        rawPhone: phone,
        sealingSecret,
      });
      db.prepare("DELETE FROM chatbot_sessions WHERE phone_number = ?").run(phone);

      const intendedAction = String(data.intendedAction || "LIST");
      if (intendedAction === "ANALYTICS") {
        const analyticsCmd = parseWhatsAppAnalyticsCommand(
          String(data.intendedText || "my stats"),
          data.intendedPayload || undefined
        ) || { kind: "PORTFOLIO_ALL" as const };
        return await runAnalyticsCommand(analyticsCmd, established.id, established.isAdmin);
      }
      if (intendedAction === "MY_LISTINGS") {
        return await runMyListingsCommand(
          established.id,
          String(data.intendedText || "my listings"),
          data.intendedPayload || undefined
        );
      }
      return await startListingFlowForLandlord(established.id, established.name);
    }

    // --- UNPINNED LEGACY ACCOUNT: REQUIRE VERIFIED OTP BEFORE SETTING PIN ---
    if (currentStep === "AWAITING_UNPINNED_OTP") {
      const check = verifyAndConsumeLandlordPinResetCodeSync(
        db,
        Number(data.landlordId || 0),
        text
      );
      if (!check.ok) {
        const failMsg =
          `🔐 *Verification Failed*\n\n${check.error}\n\n` +
          `Please enter the 6-digit verification code above, or tap *Cancel*:`;
        queuePayload(createButtonMessage(phone, failMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
        await dispatchAll();
        return { phone, action: `UNPINNED_OTP_${check.code || "INVALID"}`, step: "AWAITING_UNPINNED_OTP", replyText: failMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      const nextData = {
        unpinnedLandlordId: Number(data.landlordId),
        regName: data.landlordName || input.name || "Landlord",
        intendedAction: data.intendedAction || "LIST",
        intendedText: data.intendedText || "",
        intendedPayload: data.intendedPayload || "",
      };
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_REG_PIN', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(nextData), phone);

      const okMsg =
        `✅ *Ownership Verified!*\n\n` +
        `Now choose a *4 to 8 digit Security PIN* (numbers only) to protect your landlord account:`;
      queuePayload(createButtonMessage(phone, okMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
      await dispatchAll();
      return { phone, action: "UNPINNED_OTP_VERIFIED_PROMPT_PIN", step: "AWAITING_REG_PIN", replyText: okMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    // --- NEW LANDLORD REGISTRATION STEP 1: FULL NAME ---
    if (currentStep === "AWAITING_REG_FULLNAME") {
      const cleanFullName = text.replace(/\s+/g, " ").trim();
      if (cleanFullName.length < 2 || cleanFullName.length > 100 || /^\d+$/.test(cleanFullName)) {
        const retryMsg = `⚠️ Please enter a valid *Full Name* (e.g. *Tendai Moyo*):`;
        queuePayload(createButtonMessage(phone, retryMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
        await dispatchAll();
        return { phone, action: "REG_FULLNAME_RETRY", step: "AWAITING_REG_FULLNAME", replyText: retryMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      data.regName = cleanFullName;
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_REG_PIN', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(data), phone);

      const promptPinMsg =
        `✅ Name saved: *${cleanFullName}*\n\n` +
        `*Step 2 of 3:* Choose a *4 to 8 digit Security PIN* (numbers only, e.g. 4829) to protect your landlord account:`;
      queuePayload(createButtonMessage(phone, promptPinMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
      await dispatchAll();
      return { phone, action: "REG_PROMPT_PIN", step: "AWAITING_REG_PIN", replyText: promptPinMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    // --- REGISTRATION / UNPINNED CLAIM STEP 2: ENTER PIN (Hashed ONLY) ---
    if (currentStep === "AWAITING_REG_PIN") {
      const cleanPin = text.trim();
      if (!/^\d{4,8}$/.test(cleanPin)) {
        const retryMsg = `⚠️ Security PIN must be *4 to 8 digits* (numbers only). Please enter your chosen PIN:`;
        queuePayload(createButtonMessage(phone, retryMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
        await dispatchAll();
        return { phone, action: "REG_PIN_RETRY", step: "AWAITING_REG_PIN", replyText: retryMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      data.pendingPinHash = await hashPinPbkdf2(cleanPin);
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_REG_PIN_CONFIRM', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(data), phone);

      const confirmMsg = `*Step 3 of 3:* Please re-enter the same *4 to 8 digit Security PIN* to confirm:`;
      queuePayload(createButtonMessage(phone, confirmMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
      await dispatchAll();
      return { phone, action: "REG_PROMPT_PIN_CONFIRM", step: "AWAITING_REG_PIN_CONFIRM", replyText: confirmMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    // --- REGISTRATION / UNPINNED CLAIM STEP 3: CONFIRM PIN & START SESSION ---
    if (currentStep === "AWAITING_REG_PIN_CONFIRM") {
      const cleanConfirm = text.trim();
      const matches = await verifyPinCrossRuntime(cleanConfirm, data.pendingPinHash);
      if (!/^\d{4,8}$/.test(cleanConfirm) || !matches) {
        delete data.pendingPinHash;
        db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_REG_PIN', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
          .run(JSON.stringify(data), phone);

        const mismatchMsg = `⚠️ Those PINs did not match.\n\nPlease enter your new *4 to 8 digit Security PIN* again:`;
        queuePayload(createButtonMessage(phone, mismatchMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
        await dispatchAll();
        return { phone, action: "REG_PIN_MISMATCH", step: "AWAITING_REG_PIN", replyText: mismatchMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      const pinHash = String(data.pendingPinHash);
      let targetLandlordId = Number(data.unpinnedLandlordId || 0);
      let targetLandlordName = String(data.regName || input.name || "Landlord");

      if (targetLandlordId > 0) {
        db.prepare("UPDATE landlords SET account_pin = ?, auth_token = NULL WHERE id = ?")
          .run(pinHash, targetLandlordId);
        await revokeAllLandlordSessions(sharedDb, targetLandlordId);
      } else {
        const existing = await findLandlordByPhone(sharedDb, phone);
        if (existing) {
          targetLandlordId = Number(existing.id);
          targetLandlordName = String(existing.full_name || targetLandlordName);
        } else {
          targetLandlordId = Number(canonicalPhone || phoneId);
          db.prepare("INSERT INTO landlords (id, full_name, account_pin, auth_token, verification_status) VALUES (?, ?, ?, NULL, 'pending')")
            .run(targetLandlordId, targetLandlordName, pinHash);
        }
      }

      await establishWhatsAppLandlordSession(sharedDb, {
        landlordId: targetLandlordId,
        rawPhone: phone,
        sealingSecret,
      });
      db.prepare("DELETE FROM chatbot_sessions WHERE phone_number = ?").run(phone);

      const intendedAction = String(data.intendedAction || "LIST");
      if (intendedAction === "ANALYTICS") {
        const analyticsCmd = parseWhatsAppAnalyticsCommand(
          String(data.intendedText || "my stats"),
          data.intendedPayload || undefined
        ) || { kind: "PORTFOLIO_ALL" as const };
        return await runAnalyticsCommand(analyticsCmd, targetLandlordId, false);
      }
      if (intendedAction === "MY_LISTINGS") {
        return await runMyListingsCommand(
          targetLandlordId,
          String(data.intendedText || "my listings"),
          data.intendedPayload || undefined
        );
      }
      return await startListingFlowForLandlord(
        targetLandlordId,
        targetLandlordName,
        `✅ *Landlord Account Ready & Signed In!*\n\n`
      );
    }

    // --- SEARCH STEP 1: AWAITING_SEARCH_CATEGORY ---
    if (currentStep === "AWAITING_SEARCH_CATEGORY") {
      const normPayload = (buttonPayload || "").toUpperCase().trim();
      const normInput = lowerText.trim();

      let chosenCategory = "";
      let categoryLabel = "";

      if (normPayload === "SEARCH_CAT_COMMERCIAL" || normInput === "3" || normInput.includes("commercial") || normInput.includes("shop") || normInput.includes("office") || normInput.includes("warehouse") || normInput.includes("stall") || normInput.includes("table")) {
        chosenCategory = "commercial";
        categoryLabel = "Commercial Properties";
      } else if (normPayload === "SEARCH_CAT_HOSPITALITY" || normInput === "2" || normInput.includes("hospitality") || normInput.includes("lodge") || normInput.includes("hotel") || normInput.includes("guest") || normInput.includes("b&b")) {
        chosenCategory = "hospitality";
        categoryLabel = "Hospitality & Stays";
      } else if (normPayload === "SEARCH_CAT_STUDENT" || normInput === "4" || normInput.includes("student") || normInput.includes("hostel") || normInput.includes("boarding")) {
        chosenCategory = "student";
        categoryLabel = "Student Accommodation";
      } else if (normPayload === "SEARCH_CAT_RESIDENTIAL" || normInput === "1" || normInput.includes("residential") || normInput.includes("room") || normInput.includes("cottage") || normInput.includes("flat") || normInput.includes("house")) {
        chosenCategory = "residential";
        categoryLabel = "Residential Rentals";
      }

      if (!chosenCategory) {
        const retryMsg = "⚠️ Please tap *Choose Category* below to select the type of property you are looking for:";
        queueSearchCategoryMenu(retryMsg);
        await dispatchAll();
        return { phone, action: "STEP_RETRY", step: "AWAITING_SEARCH_CATEGORY", replyText: retryMsg, outboundPayloads };
      }

      if (chosenCategory === "commercial") {
        const nextData = { searchCategory: "commercial", categoryLabel };
        db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_SEARCH_SUBTYPE', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
          .run(JSON.stringify(nextData), phone);

        const subMsg = "🏢 *Commercial Properties Selected*\n\nWhich type of commercial space are you searching for?\n\nTap *Choose Space Type* below to pick a specific subtype or view all commercial properties:";
        queueSearchCommercialSubtypeMenu(subMsg);
        await dispatchAll();
        return { phone, action: "SEARCH_PROMPT_SUBTYPE", step: "AWAITING_SEARCH_SUBTYPE", replyText: subMsg, outboundPayloads };
      }

      const nextData = { searchCategory: chosenCategory, categoryLabel, searchPropertyType: "" };
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_SEARCH_QUERY', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(nextData), phone);

      const locEx = chosenCategory === "hospitality"
        ? "*Victoria Falls*, *Harare*, or *Bulawayo*"
        : chosenCategory === "student"
        ? "*Mt Pleasant*, *Bulawayo*, or *Gweru*"
        : "*Avondale*, *Harare*, or *Belvedere*";
      const locMsg = `✅ *Category:* ${categoryLabel}\n\n📍 Enter the *City, Town, or Suburb* you are looking in (e.g. ${locEx}), or tap *All Locations* below:`;
      queuePayload(
        createButtonMessage(
          phone,
          locMsg,
          [
            { id: "SEARCH_LOC_ALL", title: "🌍 All Locations" },
            { id: "BTN_CANCEL", title: "❌ Cancel" }
          ],
          "Location Filter"
        )
      );
      await dispatchAll();
      return { phone, action: "SEARCH_PROMPT_LOCATION", step: "AWAITING_SEARCH_QUERY", replyText: locMsg, outboundPayloads };
    }

    // --- SEARCH STEP 1B: AWAITING_SEARCH_SUBTYPE (Commercial Subtype Filter) ---
    if (currentStep === "AWAITING_SEARCH_SUBTYPE") {
      const normPayload = (buttonPayload || "").toUpperCase().trim();
      const normInput = lowerText.trim();

      let subtype = "";
      let subtypeLabel = "All Commercial Spaces";

      if (normPayload === "SEARCH_SUBTYPE_ALL" || normInput === "1" || normInput === "all") {
        subtype = "";
        subtypeLabel = "All Commercial Properties";
      } else if (normPayload === "SEARCH_SUBTYPE_SHOP" || normInput === "2" || normInput.includes("shop") || normInput.includes("retail")) {
        subtype = "Shop";
        subtypeLabel = "Retail Shops (Shop)";
      } else if (normPayload === "SEARCH_SUBTYPE_COMMERCIAL" || normInput === "3" || normInput.includes("office") || normInput.includes("commercial")) {
        subtype = "Commercial";
        subtypeLabel = "Offices & Commercial Spaces";
      } else if (normPayload === "SEARCH_SUBTYPE_WAREHOUSE" || normInput === "4" || normInput.includes("warehouse") || normInput.includes("storage")) {
        subtype = "Warehouse";
        subtypeLabel = "Warehouses";
      } else if (normPayload === "SEARCH_SUBTYPE_TABLE" || normInput === "5" || normInput.includes("table") || normInput.includes("stall") || normInput.includes("booth") || normInput.includes("market")) {
        subtype = "Table";
        subtypeLabel = "Market Stalls / Tables";
      } else {
        const retryMsg = "⚠️ Please tap *Choose Space Type* to select the commercial property subtype:";
        queueSearchCommercialSubtypeMenu(retryMsg);
        await dispatchAll();
        return { phone, action: "STEP_RETRY", step: "AWAITING_SEARCH_SUBTYPE", replyText: retryMsg, outboundPayloads };
      }

      data.searchCategory = "commercial";
      data.searchPropertyType = subtype;
      data.categoryLabel = subtypeLabel;
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_SEARCH_QUERY', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(data), phone);

      const locMsg = `✅ *Commercial Filter:* ${subtypeLabel}\n\n📍 Enter the *City or Suburb* (e.g. *Harare*, *CBD*, *Bulawayo*), or tap *All Locations* below:`;
      queuePayload(
        createButtonMessage(
          phone,
          locMsg,
          [
            { id: "SEARCH_LOC_ALL", title: "🌍 All Locations" },
            { id: "BTN_CANCEL", title: "❌ Cancel" }
          ],
          "Location Filter"
        )
      );
      await dispatchAll();
      return { phone, action: "SEARCH_PROMPT_LOCATION", step: "AWAITING_SEARCH_QUERY", replyText: locMsg, outboundPayloads };
    }

    // --- SEARCH STEP 2: AWAITING_SEARCH_QUERY ---
    if (currentStep === "AWAITING_SEARCH_QUERY") {
      const searchCategory = (data.searchCategory || "all") as any;
      const searchPropertyType = data.searchPropertyType || undefined;
      const categoryLabel = data.categoryLabel || "Properties";

      db.prepare("DELETE FROM chatbot_sessions WHERE phone_number = ?").run(phone);

      const isAllLoc = buttonPayload === "SEARCH_LOC_ALL" || lowerText === "all" || lowerText === "any";
      const cleanQuery = isAllLoc
        ? ""
        : text.replace(/^(?:search|find|show|looking\s+for|i\s+want\s+a|i\s+need\s+a|need\s+a)\s+/i, "").trim();

      const filters: SearchFilters = cleanQuery
        ? parseNaturalLanguageQuery(cleanQuery)
        : { rawQuery: "", category: searchCategory };

      filters.category = searchCategory;
      if (searchPropertyType) {
        filters.propertyType = searchPropertyType;
      }

      return await executeAndSendSearchPage({
        filters,
        displayQuery: cleanQuery,
        categoryLabel,
        requestedOffset: 0
      });
    }

    // --- LISTING STEP 1: AWAITING_CATEGORY ---
    if (currentStep === "AWAITING_CATEGORY") {
      let category = "";
      const normPayload = (buttonPayload || "").toLowerCase();
      const normText = lowerText.trim();

      if (normPayload === "cat_commercial" || normText === "3" || normText.includes("commercial") || normText.includes("shop") || normText.includes("office") || normText.includes("warehouse") || normText.includes("stall") || normText.includes("table")) {
        category = "commercial";
        data.rent_cycle = "Month";
        data.tenant_type = "Professional";
      } else if (normPayload === "cat_student" || normText === "4" || normText.includes("student") || normText.includes("hostel") || normText.includes("boarding house")) {
        category = "student";
        data.rent_cycle = "Semester";
        data.tenant_type = "Student";
      } else if (normPayload === "cat_hospitality" || normText === "2" || normText.includes("hospitality") || normText.includes("lodge") || normText.includes("hotel") || normText.includes("guesthouse") || normText.includes("guest house") || normText.includes("b&b")) {
        category = "hospitality";
        data.rent_cycle = "Night";
        data.tenant_type = "Guest";
      } else if (normPayload === "cat_residential" || normText === "1" || normText.includes("residential") || normText.includes("room") || normText.includes("cottage") || normText.includes("flat") || normText.includes("house")) {
        category = "residential";
        data.rent_cycle = "Month";
        data.tenant_type = "General";
      }

      if (!category) {
        const retryMsg = "⚠️ Please tap *Choose Category* below to pick your property category:";
        queueListingCategoryMenu(retryMsg);
        await dispatchAll();
        return { phone, action: "STEP_RETRY", step: "AWAITING_CATEGORY", replyText: retryMsg, outboundPayloads };
      }

      data.category = category;
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_PROPERTY_TYPE', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(data), phone);

      let propMsg = "";
      if (category === "commercial") {
        propMsg = "🏢 *Commercial Properties Selected*\n\n*Step 2/8: Choose Commercial Space Type*\nTap *Choose Space Type* below to pick:\n• Retail Shop\n• Offices / Commercial\n• Warehouse\n• Market Stall / Table";
      } else if (category === "student") {
        propMsg = "🎓 *Student Accommodation Selected*\n\n*Step 2/8: Choose Student Space Type*\nTap *Choose Space Type* below:";
      } else if (category === "hospitality") {
        propMsg = "🏨 *Hospitality & Stays Selected*\n\n*Step 2/8: Choose Stay Type*\nTap *Choose Stay Type* below:";
      } else {
        propMsg = "🏠 *Residential Rentals Selected*\n\n*Step 2/8: Choose Property Type*\nTap *Select Property Type* below:";
      }

      queuePropertyTypeMenu(category, propMsg);
      await dispatchAll();
      return { phone, action: "ADVANCE_STEP", step: "AWAITING_PROPERTY_TYPE", replyText: propMsg, outboundPayloads };
    }

    // --- LISTING STEP 2: AWAITING_PROPERTY_TYPE ---
    if (currentStep === "AWAITING_PROPERTY_TYPE") {
      let chosenType = "";
      const normPayload = (buttonPayload || "").toLowerCase().trim();
      const normText = text.toLowerCase().trim();

      if (data.category === "commercial") {
        const commMap: Record<string, string> = {
          "1": "Shop",
          "2": "Commercial",
          "3": "Warehouse",
          "4": "Table",
          "ctype_commercial": "Commercial",
          "ctype_shop": "Shop",
          "ctype_warehouse": "Warehouse",
          "ctype_table": "Table"
        };
        chosenType = commMap[normPayload] || commMap[normText] || "";
        if (!chosenType) {
          if (normText.includes("shop") || normText.includes("retail") || normText.includes("storefront")) chosenType = "Shop";
          else if (normText.includes("warehouse") || normText.includes("storage")) chosenType = "Warehouse";
          else if (normText.includes("table") || normText.includes("booth") || normText.includes("stall") || normText.includes("market")) chosenType = "Table";
          else if (normText.includes("commercial") || normText.includes("office")) chosenType = "Commercial";
        }
      } else if (data.category === "student") {
        const studentMap: Record<string, string> = {
          "1": "Student Hostel",
          "2": "Boarding House",
          "3": "Single Student Room",
          "4": "Shared Student Room",
          "stype_hostel": "Student Hostel",
          "stype_boarding": "Boarding House",
          "stype_single": "Single Student Room",
          "stype_shared": "Shared Student Room"
        };
        chosenType = studentMap[normPayload] || studentMap[normText] || "";
        if (!chosenType) {
          if (normText.includes("hostel")) chosenType = "Student Hostel";
          else if (normText.includes("boarding")) chosenType = "Boarding House";
          else if (normText.includes("shared")) chosenType = "Shared Student Room";
          else if (normText.includes("single")) chosenType = "Single Student Room";
        }
      } else if (data.category === "hospitality") {
        const hospMap: Record<string, string> = {
          "1": "Guesthouse",
          "2": "Lodge / Guesthouse",
          "3": "Lodge",
          "4": "Hotel",
          "5": "Bed & Breakfast",
          "htype_guesthouse": "Guesthouse",
          "htype_lodge_gh": "Lodge / Guesthouse",
          "htype_lodge": "Lodge",
          "htype_hotel": "Hotel",
          "htype_bnb": "Bed & Breakfast",
          "guesthouse": "Guesthouse",
          "guest house": "Guesthouse",
          "lodge / guesthouse": "Lodge / Guesthouse",
          "lodge": "Lodge",
          "hotel": "Hotel",
          "bed & breakfast": "Bed & Breakfast",
          "b&b": "Bed & Breakfast"
        };
        chosenType = hospMap[normPayload] || hospMap[normText] || "";
        if (!chosenType) {
          if (normText.includes("lodge / guesthouse")) chosenType = "Lodge / Guesthouse";
          else if (normText.includes("guest")) chosenType = "Guesthouse";
          else if (normText.includes("lodge")) chosenType = "Lodge";
          else if (normText.includes("hotel")) chosenType = "Hotel";
          else if (normText.includes("b&b") || normText.includes("bed")) chosenType = "Bed & Breakfast";
        }
      } else {
        const resMap: Record<string, string> = {
          "1": "Single Room",
          "2": "Cottage",
          "3": "2 rooms",
          "4": "3 rooms",
          "5": "Full house",
          "6": "Apartment / Flat",
          "7": "Townhouse / Cluster",
          "8": "Shared Space",
          "9": "House Sale",
          "rtype_room": "Single Room",
          "rtype_cottage": "Cottage",
          "rtype_2rooms": "2 rooms",
          "rtype_3rooms": "3 rooms",
          "rtype_house": "Full house",
          "rtype_flat": "Apartment / Flat",
          "rtype_townhouse": "Townhouse / Cluster",
          "rtype_shared": "Shared Space",
          "rtype_sale": "House Sale",
          "ptype_single": "Single Room",
          "ptype_cottage": "Cottage",
          "ptype_flat": "Apartment / Flat",
          "single room": "Single Room",
          "cottage": "Cottage",
          "2 rooms": "2 rooms",
          "3 rooms": "3 rooms",
          "flat": "Apartment / Flat",
          "apartment": "Apartment / Flat",
          "apartment / flat": "Apartment / Flat",
          "townhouse / cluster": "Townhouse / Cluster",
          "shared space": "Shared Space",
          "house sale": "House Sale",
          "full house": "Full house"
        };
        chosenType = resMap[normPayload] || resMap[normText] || "";
        if (!chosenType) {
          if (normText.includes("cottage")) chosenType = "Cottage";
          else if (normText.includes("2 room")) chosenType = "2 rooms";
          else if (normText.includes("3 room")) chosenType = "3 rooms";
          else if (normText.includes("townhouse") || normText.includes("cluster")) chosenType = "Townhouse / Cluster";
          else if (normText.includes("flat") || normText.includes("apartment")) chosenType = "Apartment / Flat";
          else if (normText.includes("shared")) chosenType = "Shared Space";
          else if (normText.includes("sale")) chosenType = "House Sale";
          else if (normText.includes("house")) chosenType = "Full house";
          else if (normText.includes("single") || normText === "room") chosenType = "Single Room";
        }
      }

      if (!chosenType) {
        const retryMsg = "⚠️ Please choose a property type from the list below:";
        queuePropertyTypeMenu(data.category || "residential", retryMsg);
        await dispatchAll();
        return { phone, action: "STEP_RETRY", step: "AWAITING_PROPERTY_TYPE", replyText: retryMsg, outboundPayloads };
      }

      data.property_type = chosenType;
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_TITLE', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(data), phone);

      let titleEx = "Cozy Garden Cottage in Avondale";
      if (data.category === "commercial") {
        titleEx = chosenType === "Shop"
          ? "Prime Retail Shop on First Street CBD"
          : chosenType === "Warehouse"
          ? "Spacious Industrial Warehouse in Msasa"
          : chosenType === "Table"
          ? "Busy Flea Market Table / Stall in Town"
          : "Modern Office Suite in Avondale";
      } else if (data.category === "student") {
        titleEx = "Modern Student Hostel Single Room near Campus";
      } else if (data.category === "hospitality") {
        titleEx = "Sunset Safari Lodge Luxury Suite";
      }

      const titleMsg = `✅ Property Type: *${chosenType}*\n\n*Step 3/8: Property Title / Headline*\n\nGive your listing an attractive headline:\n*Example:* "${titleEx}"`;
      queuePayload(
        createButtonMessage(
          phone,
          titleMsg,
          [{ id: "BTN_CANCEL", title: "❌ Cancel" }],
          "Step 3/8"
        )
      );
      await dispatchAll();
      return { phone, action: "ADVANCE_STEP", step: "AWAITING_TITLE", replyText: titleMsg, outboundPayloads };
    }

    // --- LISTING STEP 3: AWAITING_TITLE ---
    if (currentStep === "AWAITING_TITLE") {
      if (!text || text.trim().length < 3) {
        const retryMsg = "⚠️ Please provide a clear headline (at least 3 characters).\n\n*Example:* 'Spacious Cottage in Avonlea with Solar'";
        queuePayload(createButtonMessage(phone, retryMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
        await dispatchAll();
        return { phone, action: "STEP_RETRY", step: "AWAITING_TITLE", replyText: retryMsg, outboundPayloads };
      }
      data.title = text.trim();
      if (data.category === "hospitality") {
        data.business_name = text.trim();
      }
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_SUBURB', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(data), phone);

      const suburbMsg = `📍 *Step 4/8: Locality / Suburb*\n\nIn which suburb or neighborhood is the property situated?\n*Examples:* Avondale, Mt Pleasant, Belvedere, Victoria Falls, CBD`;
      queuePayload(createButtonMessage(phone, suburbMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }], "Step 4/8"));
      await dispatchAll();
      return { phone, action: "ADVANCE_STEP", step: "AWAITING_SUBURB", replyText: suburbMsg, outboundPayloads };
    }

    // --- LISTING STEP 4: AWAITING_SUBURB ---
    if (currentStep === "AWAITING_SUBURB") {
      if (!text || text.trim().length < 2) {
        const retryMsg = "⚠️ Please provide a valid suburb or area name.";
        queuePayload(createButtonMessage(phone, retryMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
        await dispatchAll();
        return { phone, action: "STEP_RETRY", step: "AWAITING_SUBURB", replyText: retryMsg, outboundPayloads };
      }
      data.suburb = text.trim();
      data.city = data.city || "Harare";
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_PRICE', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(data), phone);

      const priceLabel = data.category === "hospitality" ? "Rate per night" : data.category === "student" ? "Fee per semester/month" : "Rent per month";
      const priceMsg = `💵 *Step 5/8: ${priceLabel} (in USD)*\n\nEnter just the number (e.g. *120* or *350*):`;
      queuePayload(createButtonMessage(phone, priceMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }], "Step 5/8"));
      await dispatchAll();
      return { phone, action: "ADVANCE_STEP", step: "AWAITING_PRICE", replyText: priceMsg, outboundPayloads };
    }

    // --- LISTING STEP 5: AWAITING_PRICE ---
    if (currentStep === "AWAITING_PRICE") {
      const parsedPrice = parseFloat(text.replace(/[^0-9.]/g, ""));
      if (isNaN(parsedPrice) || parsedPrice <= 0) {
        const retryMsg = "⚠️ Please enter a valid price in USD (e.g. 150).";
        queuePayload(createButtonMessage(phone, retryMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
        await dispatchAll();
        return { phone, action: "STEP_RETRY", step: "AWAITING_PRICE", replyText: retryMsg, outboundPayloads };
      }
      data.price = parsedPrice;
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_IMAGE', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(data), phone);

      const imageMsg = `📸 *Step 6/8: Property Photos (Required)*\n\nPlease upload *at least 1 real photo* (up to 3 photos) of your property right here in WhatsApp.\n\n_(Listings cannot be published without a real photo.)_`;
      queuePayload(
        createButtonMessage(
          phone,
          imageMsg,
          [
            { id: "BTN_CANCEL", title: "❌ Cancel" }
          ],
          "Step 6/8"
        )
      );
      await dispatchAll();
      return { phone, action: "ADVANCE_STEP", step: "AWAITING_IMAGE", replyText: imageMsg, outboundPayloads };
    }

    // --- LISTING STEP 6: AWAITING_IMAGE (Mandatory 1 to 3 Photos) ---
    if (currentStep === "AWAITING_IMAGE") {
      if (!Array.isArray(data.photos)) {
        data.photos = [];
      }

      let receivedPhoto = "";
      if (input.mediaId) {
        receivedPhoto = input.mediaId;
      } else if (text.trim().startsWith("http://") || text.trim().startsWith("https://") || text.trim().startsWith("data:image/")) {
        receivedPhoto = text.trim();
      }

      const requestedFinish =
        buttonPayload === "BTN_FINISH_PHOTOS" ||
        lowerText === "done" ||
        lowerText === "done uploading" ||
        lowerText === "finish";

      if (receivedPhoto) {
        data.photos.push(receivedPhoto);
        data.image_url = data.photos.length > 1 ? JSON.stringify(data.photos) : data.photos[0];

        if (data.photos.length < 3) {
          db.prepare("UPDATE chatbot_sessions SET collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
            .run(JSON.stringify(data), phone);
          const photoAck = `📸 *Photo ${data.photos.length} of 3 uploaded!*\n\nSend another photo (up to 3 total), or tap *Done Uploading* below to continue:`;
          queuePayload(
            createButtonMessage(
              phone,
              photoAck,
              [
                { id: "BTN_FINISH_PHOTOS", title: "✅ Done Uploading" },
                { id: "BTN_CANCEL", title: "❌ Cancel" }
              ],
              "Step 6/8"
            )
          );
          await dispatchAll();
          return { phone, action: "LISTING_PHOTO_UPLOADED", step: "AWAITING_IMAGE", replyText: photoAck, outboundPayloads };
        }
      } else if (data.photos.length === 0) {
        const retryPhotoMsg = `📸 *A real property photo is required.*\n\nYou cannot skip photos or continue without uploading at least *1 photo* of your property. Please attach a photo from your gallery or take one now:`;
        queuePayload(
          createButtonMessage(
            phone,
            retryPhotoMsg,
            [{ id: "BTN_CANCEL", title: "❌ Cancel" }],
            "Step 6/8"
          )
        );
        await dispatchAll();
        return { phone, action: "STEP_RETRY_PHOTO_REQUIRED", step: "AWAITING_IMAGE", replyText: retryPhotoMsg, outboundPayloads };
      } else if (!requestedFinish) {
        const moreMsg = `📸 You have *${data.photos.length} photo${data.photos.length === 1 ? "" : "s"}* uploaded. Send another photo (up to 3), or tap *Done Uploading* below to continue:`;
        queuePayload(
          createButtonMessage(
            phone,
            moreMsg,
            [
              { id: "BTN_FINISH_PHOTOS", title: "✅ Done Uploading" },
              { id: "BTN_CANCEL", title: "❌ Cancel" }
            ],
            "Step 6/8"
          )
        );
        await dispatchAll();
        return { phone, action: "STEP_RETRY", step: "AWAITING_IMAGE", replyText: moreMsg, outboundPayloads };
      }

      data.image_url = data.photos.length > 1 ? JSON.stringify(data.photos) : data.photos[0];
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_LANDMARK', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(data), phone);

      const landmarkMsg = `📍 *Step 7/8: Nearest Landmark / Key Feature*\n\nWhat is nearby to help people identify the location?\n*Examples:* Near Shopping Centre, Opposite School, Next to Main Road`;
      queuePayload(
        createButtonMessage(
          phone,
          landmarkMsg,
          [
            { id: "LM_NONE", title: "⏭️ None / Skip" },
            { id: "BTN_CANCEL", title: "❌ Cancel" }
          ],
          "Step 7/8"
        )
      );
      await dispatchAll();
      return { phone, action: "ADVANCE_STEP", step: "AWAITING_LANDMARK", replyText: landmarkMsg, outboundPayloads };
    }

    // --- LISTING STEP 7: AWAITING_LANDMARK ---
    if (currentStep === "AWAITING_LANDMARK") {
      data.landmark = (buttonPayload === "LM_NONE" || lowerText === "skip" || lowerText === "none") ? "" : text.trim();
      data.amenities = data.amenities || ["Borehole", "Solar Power Backup"];
      db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_CONFIRMATION', collected_data = ?, updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
        .run(JSON.stringify(data), phone);

      const catLabel = data.category === "commercial"
        ? "Commercial Properties"
        : data.category === "student"
        ? "Student Accommodation"
        : data.category === "hospitality"
        ? "Hospitality & Stays"
        : "Residential Rentals";

      const summaryMsg = `📋 *Step 8/8: Confirm Your Listing*\n\n` +
        `• *Category:* ${catLabel}\n` +
        `• *Type:* ${data.property_type}\n` +
        `• *Headline:* ${data.title}\n` +
        `• *Suburb:* ${data.suburb}\n` +
        `• *Price:* $${data.price} / ${data.rent_cycle || (data.category === "hospitality" ? "Night" : "Month")}\n` +
        `• *Contact:* ${phone}\n\n` +
        `Ready to publish? Tap *Publish Live* or *Cancel* below:`;

      queuePayload(
        createButtonMessage(
          phone,
          summaryMsg,
          [
            { id: "BTN_CONFIRM_PUBLISH", title: "🚀 Publish Live" },
            { id: "BTN_CANCEL", title: "❌ Cancel" }
          ],
          "Publish to BunkBy"
        )
      );
      await dispatchAll();
      return { phone, action: "ADVANCE_STEP", step: "AWAITING_CONFIRMATION", replyText: summaryMsg, outboundPayloads };
    }

    // --- LISTING STEP 8: AWAITING_CONFIRMATION -> PUBLISH ---
    if (currentStep === "AWAITING_CONFIRMATION") {
      if (
        buttonPayload === "BTN_CONFIRM_PUBLISH" ||
        buttonPayload === "btn_confirm_publish" ||
        buttonPayload === "CMD_CONFIRM_PUBLISH" ||
        buttonPayload === "PUBLISH_LISTING" ||
        lowerText === "publish listing" ||
        lowerText.includes("publish listing") ||
        lowerText === "publish live" ||
        lowerText === "publish" ||
        (lowerText.includes("publish") && !lowerText.includes("cancel")) ||
        lowerText === "yes" ||
        lowerText === "confirm" ||
        text === "1"
      ) {
        if (!data.image_url || String(data.image_url).trim().length === 0) {
          db.prepare("UPDATE chatbot_sessions SET current_step = 'AWAITING_IMAGE', updated_at = CURRENT_TIMESTAMP WHERE phone_number = ?")
            .run(phone);
          const needImgMsg = `📸 *At least 1 real property photo is required before publishing.*\n\nPlease attach a photo from your gallery or take one now:`;
          queuePayload(createButtonMessage(phone, needImgMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }], "Step 6/8"));
          await dispatchAll();
          return { phone, action: "PUBLISH_BLOCKED_NO_PHOTO", step: "AWAITING_IMAGE", replyText: needImgMsg, outboundPayloads };
        }

        // Idempotency check: prevent duplicate listing within 60s
        const recentExisting = db.prepare(`
          SELECT id FROM listings 
          WHERE landlord_id = ? AND title = ? AND suburb = ? AND created_at >= datetime('now', '-60 seconds')
          ORDER BY id DESC LIMIT 1
        `).get(data.landlord_id || phoneId, data.title, data.suburb) as any;

        let newId: number;
        if (recentExisting) {
          newId = Number(recentExisting.id);
        } else {
          // Insert directly into real listings table!
          const stmt = db.prepare(`
            INSERT INTO listings (
              title, suburb, price, landlord_id, verification_status, image_url, landmark, city, deposit,
              property_type, tenant_type, rent_cycle, contact_method, contact_phone, amenities,
              category, business_name, is_premium, listing_tier, expiry_date
            ) VALUES (?, ?, ?, ?, 'Active', ?, ?, ?, ?, ?, ?, ?, 'Call / Whatsapp', ?, ?, ?, ?, ?, ?, ?)
          `);

          const isPremium = 0;
          const tier = "free";
          const expiry = null;

          const resolvedCategory = data.category || (
            ["Lodge / Guesthouse", "Hotel", "Lodge", "Guesthouse", "Guest House", "Bed & Breakfast"].includes(data.property_type)
              ? "hospitality"
              : ["Commercial", "Shop", "Warehouse", "Table", "Office"].includes(data.property_type)
              ? "commercial"
              : ["Student Hostel", "Boarding House", "Single Student Room", "Shared Student Room"].includes(data.property_type) || data.tenant_type === "Student"
              ? "student"
              : "residential"
          );

          const result = stmt.run(
            data.title,
            data.suburb,
            Number(data.price),
            data.landlord_id || phoneId,
            data.image_url || null,
            data.landmark || null,
            data.city || "Harare",
            Number(data.deposit || 0),
            data.property_type || "Single Room",
            data.tenant_type || (resolvedCategory === "commercial" ? "Professional" : resolvedCategory === "student" ? "Student" : resolvedCategory === "hospitality" ? "Guest" : "General"),
            data.rent_cycle || (resolvedCategory === "hospitality" ? "Night" : resolvedCategory === "student" ? "Semester" : "Month"),
            data.contact_phone || phone,
            JSON.stringify(data.amenities || ["Borehole", "Solar Power Backup"]),
            resolvedCategory,
            data.business_name || null,
            isPremium,
            tier,
            expiry
          );
          newId = Number(result.lastInsertRowid);
        }

        // Delete session
        db.prepare("DELETE FROM chatbot_sessions WHERE phone_number = ?").run(phone);
        const liveUrl = `${baseUrl.replace(/\/+$/, "")}/#listing-${newId}`;

        const successMsg = `🎉 *CONGRATULATIONS! Your listing is now LIVE on BunkBy!* (Listing #${newId})\n\n` +
          `🌐 *Live URL:* ${liveUrl}\n\n` +
          `Tenants and visitors across Zimbabwe will now see your property on the website and via WhatsApp chatbot!\n\n` +
          `Type *list* to add another property or *search* to find stays.`;

        queuePayload(
          createButtonMessage(
            phone,
            successMsg,
            [
              { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
              { id: "CMD_START_LISTING", title: "🏡 Add Another" }
            ],
            "Listing Published"
          )
        );

        await dispatchAll();
        return {
          phone,
          action: "LISTING_PUBLISHED",
          createdListingId: newId,
          replyText: successMsg,
          outboundPayloads
        };
      }

      const retryConfirmMsg = "⚠️ Please tap *Publish Live* to publish your listing, or tap *Cancel* to discard and return to the main menu.";
      queuePayload(
        createButtonMessage(
          phone,
          retryConfirmMsg,
          [
            { id: "BTN_CONFIRM_PUBLISH", title: "🚀 Publish Live" },
            { id: "BTN_CANCEL", title: "❌ Cancel" }
          ]
        )
      );
      await dispatchAll();
      return { phone, action: "STEP_RETRY", step: "AWAITING_CONFIRMATION", replyText: retryConfirmMsg, outboundPayloads };
    }
  }

  // =========================================================================
  // WHATSAPP LISTING REPORTING FLOW (No active session)
  // =========================================================================
  if (
    !session && (
      buttonPayload === "CMD_REPORT_MENU" ||
      buttonPayload?.startsWith("REPORT_PICK_") ||
      lowerText === "report" ||
      lowerText === "report listing" ||
      /^(?:report|flag)(?:\s+listing)?\s+#?\d+$/i.test(lowerText)
    )
  ) {
    const dispatchedIds = await getConfirmedDispatchedListings(sharedDb, phone);
    const pickMatch = buttonPayload?.match(/^REPORT_PICK_(\d+)$/);
    const textReportMatch = lowerText.match(/^(?:report|flag)(?:\s+listing)?\s+#?(\d+)$/i);
    const targetId = pickMatch
      ? Number(pickMatch[1])
      : textReportMatch
      ? Number(textReportMatch[1])
      : 0;

    if (targetId > 0) {
      if (!dispatchedIds.includes(targetId)) {
        const notDispatchedMsg =
          `❌ Listing *#${targetId}* was not recently sent to you in this WhatsApp chat.\n\n` +
          `Please search for properties first, then reply *REPORT [ID]* on a listing card you viewed.`;
        queuePayload(
          createButtonMessage(phone, notDispatchedMsg, [
            { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
          ])
        );
        await dispatchAll();
        return { phone, action: "REPORT_NOT_DISPATCHED", replyText: notDispatchedMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      const listing = db.prepare(
        "SELECT id, title, business_name, suburb, verification_status FROM listings WHERE id = ?"
      ).get(targetId) as any;
      const status = String(listing?.verification_status || "");
      if (!listing || status === "Hidden" || status === "Removed" || status === "Delisted") {
        const unavailMsg = `❌ Listing *#${targetId}* is no longer active on BunkBy.`;
        queuePayload(createTextMessage(phone, unavailMsg));
        await dispatchAll();
        return { phone, action: "REPORT_LISTING_UNAVAILABLE", replyText: unavailMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      const listingTitle = String(listing.business_name || listing.title || `Listing #${targetId}`);
      const reportSessionPayload = JSON.stringify({
        reportListingId: targetId,
        reportListingTitle: listingTitle,
      });
      db.prepare(`
        INSERT INTO chatbot_sessions (phone_number, current_step, collected_data, updated_at)
        VALUES (?, 'AWAITING_REPORT_DETAILS', ?, CURRENT_TIMESTAMP)
        ON CONFLICT(phone_number) DO UPDATE SET
          current_step = 'AWAITING_REPORT_DETAILS',
          collected_data = excluded.collected_data,
          updated_at = CURRENT_TIMESTAMP
      `).run(phone, reportSessionPayload);

      const promptMsg =
        `🚩 *Report Listing #${targetId}* (${listingTitle})\n\n` +
        `Please briefly explain why you are reporting this listing _(at least 5 characters, e.g. wrong price, already occupied, misleading photos, suspected scam)_:`;
      queuePayload(createButtonMessage(phone, promptMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
      await dispatchAll();
      return { phone, action: "REPORT_PROMPT_DETAILS", step: "AWAITING_REPORT_DETAILS", replyText: promptMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    if (dispatchedIds.length === 0) {
      const noDispatchedMsg =
        `🚩 *Report a Listing*\n\n` +
        `Please search for properties first so we know which property you'd like to report, then reply *REPORT [ID]* (for example: *REPORT 42*).`;
      queuePayload(
        createButtonMessage(phone, noDispatchedMsg, [
          { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
        ])
      );
      await dispatchAll();
      return { phone, action: "REPORT_NO_DISPATCHED_LISTINGS", replyText: noDispatchedMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    const recentSlice = dispatchedIds.slice(0, 8);
    const placeholders = recentSlice.map(() => "?").join(", ");
    const activeRows = db.prepare(
      `SELECT id, title, business_name, suburb, price
       FROM listings
       WHERE id IN (${placeholders})
         AND COALESCE(verification_status, 'Active') NOT IN ('Hidden', 'Removed', 'Delisted')`
    ).all(...recentSlice) as any[];

    if (activeRows.length === 0) {
      const noneMsg = `🚩 None of your recently viewed listings are currently active. Reply *SEARCH* to browse active properties.`;
      queuePayload(createButtonMessage(phone, noneMsg, [{ id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" }]));
      await dispatchAll();
      return { phone, action: "REPORT_NO_ACTIVE_DISPATCHED", replyText: noneMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    const pickPrompt = `🚩 *Select a Listing to Report*\n\nTap *Choose Listing* below to flag a property you viewed, or reply *REPORT [ID]*:`;
    queuePayload(
      createListMessage(
        phone,
        "Report Listing",
        pickPrompt,
        "Choose Listing",
        [
          {
            title: "Recently Viewed Properties",
            rows: activeRows.slice(0, 8).map((r) => ({
              id: `REPORT_PICK_${r.id}`,
              title: `#${r.id} ${String(r.business_name || r.title || "Property").slice(0, 16)}`,
              description: `${r.suburb || "Zimbabwe"} · $${r.price}`,
            })),
          },
          {
            title: "Options",
            rows: [{ id: "BTN_CANCEL", title: "❌ Cancel", description: "Return to main menu" }],
          },
        ],
        "Reply CANCEL anytime to exit"
      )
    );
    await dispatchAll();
    return { phone, action: "REPORT_PICKER_SENT", replyText: pickPrompt, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
  }

  // =========================================================================
  // LANDLORD COMMANDS (LIST, ANALYTICS, MY LISTINGS / DELETE)
  // Authenticated via persistent 30-day WhatsApp sessions (PIN once)
  // =========================================================================
  const analyticsCmd = !session ? parseWhatsAppAnalyticsCommand(text, buttonPayload) : null;
  const isListCmd =
    !session && (
      lowerText === "list" ||
      lowerText === "post" ||
      lowerText === "register" ||
      lowerText === "add room" ||
      lowerText === "new listing" ||
      lowerText === "host" ||
      buttonPayload === "CMD_START_LISTING" ||
      buttonPayload === "CMD_LIST"
    );
  const isMyListingsCmd =
    !session && (
      buttonPayload === "CMD_MY_LISTINGS" ||
      buttonPayload === "CMD_DELETE_LISTINGS" ||
      buttonPayload?.startsWith("DEL_PROMPT_") ||
      buttonPayload?.startsWith("DEL_CONFIRM_") ||
      lowerText === "my listings" ||
      lowerText === "delete" ||
      lowerText === "delete listing" ||
      lowerText === "remove listing" ||
      lowerText === "manage listings" ||
      lowerText.startsWith("delete ") ||
      lowerText.startsWith("del ")
    );

  if (isListCmd || analyticsCmd || isMyListingsCmd) {
    const intendedAction = isListCmd ? "LIST" : analyticsCmd ? "ANALYTICS" : "MY_LISTINGS";

    const activeWaSession = await getActiveWhatsAppLandlordSession(sharedDb, {
      rawPhone: phone,
      sealingSecret,
      fallbackSealingSecrets,
      touch: true,
      onDiagnostic: handleSessionDiagnostic,
    });

    if (activeWaSession) {
      if (intendedAction === "ANALYTICS" && analyticsCmd) {
        return await runAnalyticsCommand(analyticsCmd, activeWaSession.id, activeWaSession.isAdmin);
      }
      if (intendedAction === "MY_LISTINGS") {
        return await runMyListingsCommand(activeWaSession.id, text, buttonPayload);
      }
      return await startListingFlowForLandlord(activeWaSession.id, activeWaSession.name);
    }

    const existingLandlord = await findLandlordByPhone(sharedDb, phone);
    if (!existingLandlord) {
      if (intendedAction === "LIST") {
        const regSeed = JSON.stringify({
          intendedAction: "LIST",
          phone_number: phone,
        });
        db.prepare(`
          INSERT INTO chatbot_sessions (phone_number, current_step, collected_data, updated_at)
          VALUES (?, 'AWAITING_REG_FULLNAME', ?, CURRENT_TIMESTAMP)
          ON CONFLICT(phone_number) DO UPDATE SET
            current_step = 'AWAITING_REG_FULLNAME',
            collected_data = excluded.collected_data,
            updated_at = CURRENT_TIMESTAMP
        `).run(phone, regSeed);

        const regMsg =
          `🏡 *Create Your BunkBy Landlord Account*\n\n` +
          `We'll set up your account using your WhatsApp number (+${canonicalPhone || phone.replace(/\D/g, "")}).\n\n` +
          `*Step 1 of 3:* Please reply with your *Full Name* (e.g. *Tendai Moyo*):`;
        queuePayload(createButtonMessage(phone, regMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
        await dispatchAll();
        return { phone, action: "REG_PROMPT_FULLNAME", step: "AWAITING_REG_FULLNAME", replyText: regMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      const noAccMsg =
        `🔐 *No Landlord Account Found*\n\n` +
        `Your WhatsApp number (${phone}) does not have a BunkBy landlord account yet.\n\n` +
        `Tap *Post Property* to register your landlord account in 3 quick steps and start managing listings & analytics!`;
      queuePayload(
        createButtonMessage(phone, noAccMsg, [
          { id: "CMD_START_LISTING", title: "🏡 Post Property" },
          { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
        ])
      );
      await dispatchAll();
      return { phone, action: "LANDLORD_ACCOUNT_REQUIRED", replyText: noAccMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    const statusLower = String(existingLandlord.verification_status || "").toLowerCase().trim();
    if (statusLower === "suspended" || statusLower === "banned" || statusLower === "removed") {
      const suspMsg = `⛔ Your BunkBy landlord account is currently suspended. Please contact BunkBy support.`;
      queuePayload(createTextMessage(phone, suspMsg));
      await dispatchAll();
      return { phone, action: "LANDLORD_SUSPENDED", replyText: suspMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    if (!existingLandlord.account_pin || String(existingLandlord.account_pin).trim() === "") {
      const resetRes = issueLandlordPinResetCodeSync(db, phone);
      if (!resetRes.ok) {
        const failMsg =
          resetRes.reason === "RATE_LIMITED"
            ? `⏳ *Too many verification attempts.* Please wait ${resetRes.retryMinutes || 15} minutes before verifying ownership.`
            : `⚠️ Unable to initiate ownership verification right now.`;
        queuePayload(createTextMessage(phone, failMsg));
        await dispatchAll();
        return { phone, action: "UNPINNED_OTP_ISSUE_FAILED", replyText: failMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
      }

      const otpState = JSON.stringify({
        landlordId: Number(existingLandlord.id),
        landlordName: String(existingLandlord.full_name || input.name || "Landlord"),
        intendedAction,
        intendedText: text,
        intendedPayload: buttonPayload || "",
      });
      db.prepare(`
        INSERT INTO chatbot_sessions (phone_number, current_step, collected_data, updated_at)
        VALUES (?, 'AWAITING_UNPINNED_OTP', ?, CURRENT_TIMESTAMP)
        ON CONFLICT(phone_number) DO UPDATE SET
          current_step = 'AWAITING_UNPINNED_OTP',
          collected_data = excluded.collected_data,
          updated_at = CURRENT_TIMESTAMP
      `).run(phone, otpState);

      const otpMsg =
        `🔐 *Account Security Verification Required*\n\n` +
        `Your BunkBy landlord account (*${existingLandlord.full_name || "Landlord"}*) does not have a Security PIN set yet.\n\n` +
        `To verify ownership and set your PIN, reply with this 6-digit verification code:\n\n` +
        `*${resetRes.code}*\n\n` +
        `_(Valid for ${resetRes.expiresMinutes} minutes, single use only)_`;
      queuePayload(createButtonMessage(phone, otpMsg, [{ id: "BTN_CANCEL", title: "❌ Cancel" }]));
      await dispatchAll();
      return { phone, action: "UNPINNED_OTP_SENT", step: "AWAITING_UNPINNED_OTP", replyText: otpMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
    }

    const authState = JSON.stringify({
      landlordId: Number(existingLandlord.id),
      landlordName: String(existingLandlord.full_name || input.name || "Landlord"),
      intendedAction,
      intendedText: text,
      intendedPayload: buttonPayload || "",
      pinAttempts: 0,
    });
    db.prepare(`
      INSERT INTO chatbot_sessions (phone_number, current_step, collected_data, updated_at)
      VALUES (?, 'AWAITING_LANDLORD_PIN_AUTH', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(phone_number) DO UPDATE SET
        current_step = 'AWAITING_LANDLORD_PIN_AUTH',
        collected_data = excluded.collected_data,
        updated_at = CURRENT_TIMESTAMP
    `).run(phone, authState);

    const pinPromptMsg =
      `🔐 *Landlord Sign-In*\n\n` +
      `Welcome back, *${existingLandlord.full_name || "Landlord"}*!\n` +
      `Enter your *4 to 8 digit Security PIN* once to sign in (your WhatsApp session stays logged in for up to 30 days):`;
    queuePayload(
      createButtonMessage(phone, pinPromptMsg, [
        { id: "CMD_RESET_PIN", title: "🔑 Forgot PIN" },
        { id: "BTN_CANCEL", title: "❌ Cancel" },
      ])
    );
    await dispatchAll();
    return { phone, action: "LANDLORD_PIN_PROMPT", step: "AWAITING_LANDLORD_PIN_AUTH", replyText: pinPromptMsg, outboundPayloads, diagnosticSessionStep, diagnosticIsReportInput };
  }

  // =========================================================================
  // SEARCH / RETRIEVAL FLOW (Only when NO active session is running!)
  // =========================================================================
  const isSearchIntent = !session && detectWhatsAppSearchIntent(text, buttonPayload);

  if (isSearchIntent) {
    // Open guided search 4-category list menu when user taps Search or types "search"
    if (buttonPayload === "CMD_SEARCH_MENU" || buttonPayload === "CMD_SEARCH" || lowerText === "search") {
      db.prepare(`
        INSERT INTO chatbot_sessions (phone_number, current_step, collected_data, updated_at)
        VALUES (?, 'AWAITING_SEARCH_CATEGORY', '{}', CURRENT_TIMESTAMP)
        ON CONFLICT(phone_number) DO UPDATE SET
          current_step = 'AWAITING_SEARCH_CATEGORY',
          collected_data = '{}',
          updated_at = CURRENT_TIMESTAMP
      `).run(phone);

      const searchIntro = "🔍 *Search BunkBy Properties & Accommodation*\n\nTap *Choose Category* below to browse by category (including specific commercial subtypes), or type a query like *\"shops in Harare\"* or *\"rooms in Avondale under $250\"*.";
      queueSearchCategoryMenu(searchIntro);
      await dispatchAll();
      return { phone, action: "SEARCH_PROMPT_CATEGORY", step: "AWAITING_SEARCH_CATEGORY", replyText: searchIntro, outboundPayloads };
    }

    // Direct shortcut into Commercial Subtype Search
    if (buttonPayload === "SEARCH_CAT_COMMERCIAL") {
      const nextData = { searchCategory: "commercial", categoryLabel: "Commercial Properties" };
      db.prepare(`
        INSERT INTO chatbot_sessions (phone_number, current_step, collected_data, updated_at)
        VALUES (?, 'AWAITING_SEARCH_SUBTYPE', ?, CURRENT_TIMESTAMP)
        ON CONFLICT(phone_number) DO UPDATE SET
          current_step = 'AWAITING_SEARCH_SUBTYPE',
          collected_data = excluded.collected_data,
          updated_at = CURRENT_TIMESTAMP
      `).run(phone, JSON.stringify(nextData));

      const subMsg = "🏢 *Commercial Properties Selected*\n\nWhich commercial subtype are you looking for?";
      queueSearchCommercialSubtypeMenu(subMsg);
      await dispatchAll();
      return { phone, action: "SEARCH_PROMPT_SUBTYPE", step: "AWAITING_SEARCH_SUBTYPE", replyText: subMsg, outboundPayloads };
    }

    // Handle paginated next-page button clicks: PAGE_{offset}_{cat}:{subtype}_{query}
    if (buttonPayload?.startsWith("PAGE_")) {
      const parsedPage = parseSearchPaginationId(buttonPayload);
      if (parsedPage) {
        const storedState = db
          .prepare("SELECT filters_json, dispatched_count FROM whatsapp_search_state WHERE phone_number = ?")
          .get(phone) as any;
        let restoredFilters: SearchFilters | null = null;
        if (storedState?.filters_json) {
          try {
            const parsedStored = JSON.parse(storedState.filters_json) as SearchFilters;
            const storedCat = parsedStored.category && parsedStored.category !== "all" ? parsedStored.category : "";
            const storedProp = parsedStored.propertyType || "";
            const storedQ = String(parsedStored.rawQuery || "").trim().slice(0, 80).toLowerCase();
            const pageQ = parsedPage.query.trim().slice(0, 80).toLowerCase();
            const sameCat = (parsedPage.category || "").toLowerCase() === storedCat.toLowerCase();
            const sameProp = (parsedPage.propertyType || "").toLowerCase() === storedProp.toLowerCase();
            if (sameCat && sameProp && (!pageQ || storedQ.startsWith(pageQ) || pageQ === storedQ)) {
              restoredFilters = parsedStored;
            }
          } catch {
            restoredFilters = null;
          }
        }

        const filters: SearchFilters = restoredFilters
          ? { ...restoredFilters }
          : parsedPage.query
          ? parseNaturalLanguageQuery(parsedPage.query)
          : { rawQuery: "", category: "all" };
        if (parsedPage.category) {
          filters.category = parsedPage.category as any;
        }
        if (parsedPage.propertyType) {
          filters.propertyType = parsedPage.propertyType;
        }
        return await executeAndSendSearchPage({
          filters,
          displayQuery: String(restoredFilters?.rawQuery ?? parsedPage.query),
          categoryLabel: parsedPage.propertyType || (parsedPage.category || undefined),
          requestedOffset: parsedPage.offset,
          pagePayloadId: buttonPayload
        });
      }
    }

    // Natural-language first page search (page size = 5)
    const cleanSearchText = text.replace(/^(search|find|show|looking for)\s*/i, "").trim();
    const filters = parseNaturalLanguageQuery(cleanSearchText || text);

    return await executeAndSendSearchPage({
      filters,
      displayQuery: cleanSearchText,
      categoryLabel: filters.propertyType || (filters.category && filters.category !== "all" ? filters.category : undefined),
      requestedOffset: 0
    });
  }

  // =========================================================================
  // DEFAULT / WELCOME MENU
  // =========================================================================
  const welcomeMsg =
    `👋 *Welcome to BunkBy!*\n` +
    `Your direct marketplace for *Hospitality Stays, Commercial Properties & Rentals* with transparent pricing and zero agent fees.\n\n` +
    `🌍 *What would you like to do today?*\n` +
    `🔍 *Find Accommodation:* Tap *Search Stays* or send a location (e.g. _"cottage in Avondale under $250"_)\n` +
    `🏡 *List a Property:* Tap *Post a Listing* or send *LIST*\n` +
    `📋 *Account & Analytics:* Tap *My Listings* or send *MY STATS*\n` +
    `🔐 *Account Recovery:* Send *RESET PIN* | *LOGOUT* to sign out\n` +
    `❓ *Help:* Send *HELP* or *CANCEL* anytime`;

  queuePayload(
    createButtonMessage(
      phone,
      welcomeMsg,
      [
        { id: "CMD_SEARCH_MENU", title: "🔍 Search Stays" },
        { id: "CMD_START_LISTING", title: "🏡 Post a Listing" },
        { id: "CMD_MY_LISTINGS", title: "📋 My Listings" }
      ],
      "BunkBy Zimbabwe",
      "Property & Accommodation Marketplace"
    )
  );

  await dispatchAll();
  return {
    phone,
    action: "WELCOME_MENU",
    replyText: welcomeMsg,
    outboundPayloads,
    diagnosticSessionStep,
    diagnosticIsReportInput,
  };
}
