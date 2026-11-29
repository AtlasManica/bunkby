export type ClientPropertyEventType = "view" | "whatsapp_click" | "phone_click" | "share";

const VISITOR_STORAGE_KEY = "bunkby_vid";
const VIEW_DEDUPE_MS = 30 * 60 * 1000;
const recentViewsInMemory = new Map<string, number>();

function readCookie(name: string): string | null {
  try {
    const pattern = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
    const match = document.cookie.match(pattern);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function writeFirstPartyCookie(name: string, value: string): void {
  try {
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  } catch {
    // Ignore cookie errors in restricted contexts
  }
}

function isValidOpaqueVisitorId(val: unknown): val is string {
  return typeof val === "string" && /^[a-zA-Z0-9_-]{8,96}$/.test(val.trim());
}

export function getOrCreateVisitorId(): string {
  try {
    const fromStorage = localStorage.getItem(VISITOR_STORAGE_KEY);
    if (isValidOpaqueVisitorId(fromStorage)) {
      writeFirstPartyCookie(VISITOR_STORAGE_KEY, fromStorage);
      return fromStorage;
    }
  } catch {}

  const fromCookie = readCookie(VISITOR_STORAGE_KEY);
  if (isValidOpaqueVisitorId(fromCookie)) {
    try {
      localStorage.setItem(VISITOR_STORAGE_KEY, fromCookie);
    } catch {}
    return fromCookie;
  }

  let generated = "";
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      generated = `v_${crypto.randomUUID().replace(/-/g, "")}`;
    } else if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      generated = `v_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    }
  } catch {}

  if (!generated) {
    generated = `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }

  try {
    localStorage.setItem(VISITOR_STORAGE_KEY, generated);
  } catch {}
  writeFirstPartyCookie(VISITOR_STORAGE_KEY, generated);
  return generated;
}

export function isClientAutomatedOrPreview(): boolean {
  try {
    if (typeof navigator !== "undefined") {
      if ((navigator as any).webdriver) return true;
      const ua = (navigator.userAgent || "").toLowerCase();
      if (
        ua.includes("headlesschrome") ||
        ua.includes("puppeteer") ||
        ua.includes("playwright") ||
        ua.includes("selenium") ||
        ua.includes("googlebot") ||
        ua.includes("bingbot")
      ) {
        return true;
      }
    }
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("preview") === "1" || params.get("notrack") === "1") return true;
      if (window.location.pathname.startsWith("/admin")) return true;
    }
  } catch {}
  return false;
}

export function formatPhoneTelHref(rawPhone: string | null | undefined): string | null {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (!digits || digits.length < 7) return null;
  if (digits.startsWith("0") && digits.length === 10 && digits[1] === "7") {
    return `tel:+263${digits.slice(1)}`;
  }
  if (digits.length === 9 && digits.startsWith("7")) {
    return `tel:+263${digits}`;
  }
  if (digits.startsWith("263")) {
    return `tel:+${digits}`;
  }
  return `tel:${digits}`;
}

export interface TrackEventResult {
  recorded: boolean;
  deduplicated?: boolean;
}

export async function trackPropertyEvent(
  listingId: string | number | null | undefined,
  eventType: ClientPropertyEventType,
  options?: { isAdmin?: boolean; isSample?: boolean }
): Promise<TrackEventResult> {
  if (options?.isAdmin || options?.isSample) {
    return { recorded: false };
  }
  const strId = String(listingId ?? "").trim();
  if (!/^\d+$/.test(strId)) {
    return { recorded: false };
  }
  const numericId = Number(strId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) {
    return { recorded: false };
  }
  if (isClientAutomatedOrPreview()) {
    return { recorded: false };
  }

  const now = Date.now();
  if (eventType === "view") {
    const memTs = recentViewsInMemory.get(strId);
    if (memTs && now - memTs < VIEW_DEDUPE_MS) {
      return { recorded: false, deduplicated: true };
    }
    try {
      const sessRaw = sessionStorage.getItem(`bunkby_pv_${strId}`);
      const sessTs = sessRaw ? Number(sessRaw) : 0;
      if (sessTs && now - sessTs < VIEW_DEDUPE_MS) {
        recentViewsInMemory.set(strId, sessTs);
        return { recorded: false, deduplicated: true };
      }
    } catch {}
    recentViewsInMemory.set(strId, now);
    try {
      sessionStorage.setItem(`bunkby_pv_${strId}`, String(now));
    } catch {}
  }

  const visitorId = getOrCreateVisitorId();
  try {
    const res = await fetch("/api/analytics/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        listingId: numericId,
        eventType,
        visitorId,
      }),
      keepalive: true,
    });
    if (!res.ok) {
      return { recorded: false };
    }
    const data = await res.json().catch(() => null);
    return {
      recorded: Boolean(data?.recorded),
      deduplicated: Boolean(data?.deduplicated),
    };
  } catch {
    return { recorded: false };
  }
}
