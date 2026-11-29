/**
 * Shared Pure-TypeScript SEO Architecture, Location Catalog, Schema.org Builders & Sitemap Generator
 * Compatible with Cloudflare Pages Functions (Web Standards), Express (Node.js), and React SPA.
 */

import {
  ALL_CATALOG_CITY_NAMES,
  CATALOG_SEARCH_ENTRIES,
  CatalogLocationEntry,
  CityDefinition,
  FEATURED_CITY_SLUGS,
  FEATURED_HARARE_SUBURB_SLUGS,
  FEATURED_MAJOR_CITY_SLUGS,
  FEATURED_TOURISM_SLUGS,
  LOCATION_CITIES,
  LocationMatchCounts,
  LocationType,
  ProvinceDefinition,
  SuburbDefinition,
  ZIMBABWE_PROVINCES,
  computeLocationCounts,
  findCityBySlugOrName,
  findProvinceBySlugOrName,
  findSuburbInCity,
  formatLocationTypeLabel,
  getCitiesInProvince,
  getSuburbNamesForCity,
  isCatalogListingAvailable,
  matchesSuburbName,
  resolveListingLocation,
  searchLocationsCatalogue,
  toSlug,
} from "./locationCatalog";

export {
  ALL_CATALOG_CITY_NAMES,
  CATALOG_SEARCH_ENTRIES,
  FEATURED_CITY_SLUGS,
  FEATURED_HARARE_SUBURB_SLUGS,
  FEATURED_MAJOR_CITY_SLUGS,
  FEATURED_TOURISM_SLUGS,
  LOCATION_CITIES,
  ZIMBABWE_PROVINCES,
  computeLocationCounts,
  findCityBySlugOrName,
  findProvinceBySlugOrName,
  findSuburbInCity,
  formatLocationTypeLabel,
  getCitiesInProvince,
  getSuburbNamesForCity,
  matchesSuburbName,
  resolveListingLocation,
  searchLocationsCatalogue,
  toSlug,
};
export type {
  CatalogLocationEntry,
  CityDefinition,
  LocationMatchCounts,
  LocationType,
  ProvinceDefinition,
  SuburbDefinition,
};

export const SITE_URL = "https://bunkby.com";
export const SITE_NAME = "BunkBy";
export const OPERATOR_NAME = "Atlas Manica Group";
export const WHATSAPP_NUMBER_DISPLAY = "+263 78 978 3200";
export const WHATSAPP_E164 = "263789783200";
export const WHATSAPP_BASE_URL = `https://wa.me/${WHATSAPP_E164}`;
export const BUNKBY_WHATSAPP_WELCOME_MESSAGE = "BUNKBY MENU";

export function getWhatsAppLink(message?: string): string {
  if (!message) return WHATSAPP_BASE_URL;
  return `${WHATSAPP_BASE_URL}?text=${encodeURIComponent(message)}`;
}

export type MarketplaceCategoryKey = "residential" | "hospitality" | "commercial" | "student";

export interface CategoryDefinition {
  key: MarketplaceCategoryKey;
  slug: string;
  name: string;
  headline: string;
  metaTitle: string;
  metaDescription: string;
  intro: string;
  propertyTypes: string[];
}

export const CATEGORY_DEFINITIONS: Record<MarketplaceCategoryKey, CategoryDefinition> = {
  residential: {
    key: "residential",
    slug: "residential",
    name: "Residential Rentals",
    headline: "Residential Rooms, Cottages, Flats & Houses in Zimbabwe",
    metaTitle: "Residential Rentals in Zimbabwe – Rooms, Cottages & Houses | BunkBy",
    metaDescription:
      "Browse available rooms, cottages, apartments, flats, townhouses, and full houses across Zimbabwe on BunkBy with direct landlord contact.",
    intro:
      "Discover residential rental accommodation across Zimbabwe including single rooms, bedsits, self-contained cottages, apartments, flats, townhouses, and full houses listed directly by landlords with zero agent commissions.",
    propertyTypes: [
      "Single Room",
      "Cottage",
      "2 rooms",
      "3 rooms",
      "Full house",
      "Apartment / Flat",
      "Townhouse / Cluster",
      "Shared Space",
      "House Sale",
      "Bed-sitter",
    ],
  },
  hospitality: {
    key: "hospitality",
    slug: "hospitality",
    name: "Hospitality & Stays",
    headline: "Lodges, Guesthouses, Hotels & Short Stays in Zimbabwe",
    metaTitle: "Lodges, Guesthouses & Hotels in Zimbabwe | BunkBy",
    metaDescription:
      "Find lodges, guesthouses, hotels, and bed & breakfast stays across Harare, Victoria Falls, Bulawayo, Mutare, Kariba, and Nyanga with direct host WhatsApp inquiries.",
    intro:
      "Explore lodges, guesthouses, hotels, and short stays across Zimbabwe with listed nightly rates and direct WhatsApp inquiries to hosts.",
    propertyTypes: [
      "Lodge / Guesthouse",
      "Lodge",
      "Guesthouse",
      "Guest House",
      "Hotel",
      "Bed & Breakfast",
      "Boutique Hotel",
      "Short-Stay Apartment",
    ],
  },
  commercial: {
    key: "commercial",
    slug: "commercial",
    name: "Commercial Properties",
    headline: "Shops, Offices, Warehouses & Market Tables in Zimbabwe",
    metaTitle: "Commercial Properties for Rent in Zimbabwe – Shops, Offices & Warehouses | BunkBy",
    metaDescription:
      "Discover commercial properties for rent in Zimbabwe including retail shops, office spaces, warehouses, and flea market tables on BunkBy or via WhatsApp (+263 78 978 3200).",
    intro:
      "Browse commercial spaces across Zimbabwe including retail shops, office spaces, warehouses, and market stalls/tables listed directly by property owners and landlords.",
    propertyTypes: ["Commercial", "Shop", "Office", "Warehouse", "Table"],
  },
  student: {
    key: "student",
    slug: "student",
    name: "Student Accommodation",
    headline: "Student Hostels, Boarding Houses & Off-Campus Rooms in Zimbabwe",
    metaTitle: "Student Accommodation in Zimbabwe – Hostels & Boarding Houses | BunkBy",
    metaDescription:
      "Find student hostels, boarding houses, single student rooms, and shared rooms near universities and colleges across Harare, Bulawayo, Gweru, and Zimbabwe.",
    intro:
      "Compare student hostels, boarding houses, single student rooms, and shared student rooms near Zimbabwean universities and colleges with clear monthly or per-semester rates.",
    propertyTypes: [
      "Student Hostel",
      "Boarding House",
      "Single Student Room",
      "Shared Student Room",
    ],
  },
};

// Location catalogue types, data, and helpers are centralised in ./locationCatalog.ts and re-exported above.

export function normalizeListingRow(row: any): any {
  if (!row) return null;
  const amenities =
    typeof row.amenities === "string"
      ? (() => {
          try {
            const p = JSON.parse(row.amenities || "[]");
            return Array.isArray(p) ? p : [];
          } catch {
            return [];
          }
        })()
      : Array.isArray(row.amenities)
      ? row.amenities
      : [];

  const images = (() => {
    if (Array.isArray(row.images) && row.images.length > 0) return row.images;
    if (!row.image_url) return [];
    const str = String(row.image_url).trim();
    if (str.startsWith("[")) {
      try {
        const arr = JSON.parse(str);
        if (Array.isArray(arr)) return arr.filter(Boolean);
      } catch {
        // ignore
      }
    }
    return str ? [str] : [];
  })();

  const propType = row.propertyType || row.property_type || "Single Room";
  const tenantType = row.tenantType || row.tenant_type || "General";
  const category =
    row.category ||
    (["Lodge / Guesthouse", "Hotel", "Lodge", "Guesthouse", "Guest House", "Bed & Breakfast"].includes(propType)
      ? "hospitality"
      : ["Commercial", "Shop", "Warehouse", "Table", "Office"].includes(propType)
      ? "commercial"
      : ["Student Hostel", "Boarding House", "Single Student Room", "Shared Student Room"].includes(propType) ||
        tenantType === "Student"
      ? "student"
      : "residential");

  const status = row.status || row.verification_status || "Active";

  return {
    id: String(row.id),
    title: String(row.title || "").trim(),
    category,
    businessName: row.businessName || row.business_name || null,
    business_name: row.business_name || row.businessName || null,
    city: String(row.city || "Harare").trim(),
    suburb: String(row.suburb || "").trim(),
    landmark: String(row.landmark || "").trim(),
    price: Number(row.price || 0),
    deposit: Number(row.deposit || 0),
    frequency: row.frequency || row.rent_cycle || "Month",
    propertyType: propType,
    tenantType,
    amenities,
    contactMethod: row.contactMethod || row.contact_method || "Call / Whatsapp",
    phone: row.phone || row.contact_phone || "",
    landlordName: row.landlordName || row.full_name || "Property Advertiser",
    landlord_id: row.landlord_id,
    isVerifiedLandlord: Boolean(
      row.isVerifiedLandlord ||
        row.landlordVerificationStatus === "verified" ||
        row.landlordVerificationStatus === "approved"
    ),
    status,
    images,
    image_url: row.image_url,
    createdAt: row.createdAt || row.created_at || "",
    leadsCount: Number(row.leadsCount ?? row.leads_count ?? 0),
    isPremium: Boolean(row.isPremium ?? row.is_premium),
    listingTier: row.listingTier || row.listing_tier || (row.is_premium ? "paid" : "free"),
    expiryDate: row.expiryDate || row.expiry_date || null,
    isSample: Boolean(row.isSample ?? row.is_sample),
    description: row.description || null,
  };
}

export function isListingAvailable(listing: any, nowMs: number = Date.now()): boolean {
  return isCatalogListingAvailable(listing, nowMs);
}

export function getPublicListingImageUrl(listing: any, origin: string = SITE_URL): string {
  const id = listing?.id;
  const images = Array.isArray(listing?.images) ? listing.images : [];
  const first = String(images[0] || listing?.image_url || "").trim();
  if (first.startsWith("http://") || first.startsWith("https://")) {
    return first;
  }
  if (first.startsWith("data:") && id) {
    return `${origin}/api/rooms/${encodeURIComponent(String(id))}/photo`;
  }
  return `${origin}/og-image.png`;
}

export function getAllPublicListingImageUrls(
  listing: any,
  origin: string = SITE_URL,
  maxPhotos: number = 5
): string[] {
  const id = listing?.id;
  const rawImages = Array.isArray(listing?.images)
    ? listing.images
    : listing?.image_url
    ? [listing.image_url]
    : [];
  const resolved: string[] = [];
  for (let i = 0; i < rawImages.length && resolved.length < maxPhotos; i++) {
    const entry = String(rawImages[i] || "").trim();
    if (!entry) continue;
    if (entry.startsWith("http://") || entry.startsWith("https://")) {
      if (!resolved.includes(entry)) resolved.push(entry);
    } else if (entry.startsWith("data:") && id) {
      const url =
        i === 0
          ? `${origin}/api/rooms/${encodeURIComponent(String(id))}/photo`
          : `${origin}/api/rooms/${encodeURIComponent(String(id))}/photo?index=${i}`;
      if (!resolved.includes(url)) resolved.push(url);
    }
  }
  return resolved;
}

export function getListingCategoryKey(listing: any): MarketplaceCategoryKey {
  const rawCat = String(listing?.category || "").toLowerCase();
  const propType = String(listing?.propertyType || listing?.property_type || "");
  if (rawCat === "commercial" || ["Commercial", "Shop", "Warehouse", "Table", "Office"].includes(propType)) {
    return "commercial";
  }
  if (
    rawCat === "student" ||
    ["Student Hostel", "Boarding House", "Single Student Room", "Shared Student Room"].includes(propType) ||
    listing?.tenantType === "Student" ||
    listing?.tenant_type === "Student"
  ) {
    return "student";
  }
  if (
    rawCat === "hospitality" ||
    ["Lodge / Guesthouse", "Hotel", "Lodge", "Guesthouse", "Guest House", "Bed & Breakfast", "Boutique Hotel", "Short-Stay Apartment"].includes(propType)
  ) {
    return "hospitality";
  }
  return "residential";
}

export interface SeoPagePayload {
  httpStatus: number;
  title: string;
  description: string;
  canonicalUrl: string;
  robots: string;
  ogType: string;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  jsonLd: Record<string, any> | null;
  ssrHtml: string;
  ssrData?: {
    listings?: any[];
    sharedListing?: any | null;
    sharedListingStatus?: "found" | "unavailable" | "not_found";
  };
}

function serializeListingForClient(rawListing: any): any {
  const listing = normalizeListingRow(rawListing);
  if (!listing) return null;
  const publicImages = getAllPublicListingImageUrls(listing, "", 5);
  return {
    id: listing.id,
    title: listing.title,
    category: listing.category,
    businessName: listing.businessName,
    business_name: listing.business_name,
    city: listing.city,
    suburb: listing.suburb,
    landmark: listing.landmark,
    price: listing.price,
    deposit: listing.deposit,
    frequency: listing.frequency,
    propertyType: listing.propertyType,
    tenantType: listing.tenantType,
    amenities: listing.amenities,
    contactMethod: listing.contactMethod,
    phone: listing.phone,
    landlordName: listing.landlordName,
    landlord_id: listing.landlord_id,
    isVerifiedLandlord: listing.isVerifiedLandlord,
    status: listing.status,
    images: publicImages,
    createdAt: listing.createdAt,
    leadsCount: listing.leadsCount,
    isPremium: listing.isPremium,
    listingTier: listing.listingTier,
    expiryDate: listing.expiryDate,
    description: listing.description,
  };
}

export function escapeHtml(input: string): string {
  return String(input || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatPriceSuffix(frequency?: string): string {
  const f = String(frequency || "Month").trim();
  return f ? `/${f}` : "/Month";
}

function buildListingCardSsrHtml(listing: any): string {
  const href = `/listing/${encodeURIComponent(String(listing.id))}`;
  const loc = [listing.suburb, listing.city].filter(Boolean).join(", ");
  const catName = CATEGORY_DEFINITIONS[getListingCategoryKey(listing)].name;
  const realPhotos = getAllPublicListingImageUrls(listing, SITE_URL, 1);
  const photoUrl = realPhotos[0] || "";
  const imgAlt = `${listing.title} – ${listing.propertyType} in ${loc || "Zimbabwe"} on BunkBy`;
  return `<article style="border:1px solid #e2e8f0;border-radius:12px;padding:16px;background:#fff;margin-bottom:12px;">
    ${
      photoUrl
        ? `<a href="${escapeHtml(href)}" style="display:block;margin-bottom:10px;"><img src="${escapeHtml(photoUrl)}" alt="${escapeHtml(imgAlt)}" width="400" height="250" loading="eager" style="width:100%;max-width:400px;height:auto;border-radius:8px;object-fit:cover;" /></a>`
        : ""
    }
    <h3 style="margin:0 0 6px;font-size:17px;color:#052659;"><a href="${escapeHtml(href)}" style="color:#052659;text-decoration:none;">${escapeHtml(listing.title)}</a></h3>
    <p style="margin:0 0 6px;font-size:14px;color:#334155;"><strong>$${escapeHtml(String(listing.price))}${escapeHtml(formatPriceSuffix(listing.frequency))}</strong> &middot; ${escapeHtml(listing.propertyType)} (${escapeHtml(catName)})</p>
    <p style="margin:0 0 8px;font-size:13px;color:#475569;">Location: ${escapeHtml(loc)}${listing.landmark ? ` &middot; ${escapeHtml(listing.landmark)}` : ""}</p>
    <a href="${escapeHtml(href)}" style="font-size:13px;font-weight:bold;color:#FF7A00;">View Property Details &rarr;</a>
  </article>`;
}

export const WHATSAPP_FAQ_ITEMS = [
  {
    question: "How do I search for accommodation or commercial spaces on WhatsApp?",
    answer: `Message BunkBy on WhatsApp at ${WHATSAPP_NUMBER_DISPLAY} (${WHATSAPP_BASE_URL}). You can send natural-language searches such as "cottage in Avondale under $250", "shops in Harare CBD", or "student hostel near MSU", or choose guided interactive filters by category and location.`,
  },
  {
    question: "How many listings does the WhatsApp assistant send at once?",
    answer:
      "Search results are returned in paginated batches of up to 5 active listings per page. When more matching listings are available, you can tap the Next 5 Results button to load the next page.",
  },
  {
    question: "What property categories can I find or list on WhatsApp?",
    answer:
      "You can search and list across four categories: Residential Rentals (rooms, cottages, flats, houses), Hospitality & Stays (lodges, guesthouses, hotels, B&Bs), Commercial Properties (retail shops, offices, warehouses, market tables), and Student Accommodation (hostels, boarding houses, student rooms).",
  },
  {
    question: "How do landlords publish and manage listings via WhatsApp?",
    answer:
      'Send "list" or tap "Post Property" on WhatsApp to start the guided step-by-step listing flow. You can also send "my listings" to view your properties, "photos [listing ID]" to request listing photos, "delete [listing ID]" to remove a listing, or "CANCEL" at any step to cancel an active session.',
  },
  {
    question: "Does BunkBy charge agent commissions?",
    answer:
      "No. BunkBy connects property seekers, students, businesses, and travellers directly with property owners and advertisers without estate agent commissions.",
  },
];

export function buildHomeSeo(activeListings: any[]): SeoPagePayload {
  const title = "BunkBy – Houses, Rooms, Cottages & Stays in Zimbabwe | Web & WhatsApp";
  const description =
    "Find residential rentals, houses, cottages, rooms, student accommodation, guesthouses, lodges, and commercial properties across Harare, Bulawayo, and Zimbabwe on BunkBy with zero agent fees.";
  const canonicalUrl = `${SITE_URL}/`;
  const recent = (activeListings || [])
    .map(normalizeListingRow)
    .filter((l) => l && isListingAvailable(l))
    .slice(0, 18);

  const cityLookupMap = new Map(LOCATION_CITIES.map((c) => [c.slug, c]));
  const featuredCityLinks = FEATURED_CITY_SLUGS.map((slug) => cityLookupMap.get(slug))
    .filter((c): c is CityDefinition => Boolean(c))
    .map(
      (c) =>
        `<a href="/locations/${escapeHtml(c.slug)}" style="margin-right:12px;color:#052659;">${escapeHtml(c.name)}</a>`
    )
    .join("");
  const harareCity = cityLookupMap.get("harare");
  const featuredSuburbLinks = harareCity
    ? FEATURED_HARARE_SUBURB_SLUGS.map((sSlug) => harareCity.suburbs.find((s) => s.slug === sSlug))
        .filter((s): s is SuburbDefinition => Boolean(s))
        .map(
          (s) =>
            `<a href="/locations/harare/${escapeHtml(s.slug)}" style="margin-right:10px;color:#052659;">${escapeHtml(s.name)}</a>`
        )
        .join("")
    : "";
  const categoryLinks = Object.values(CATEGORY_DEFINITIONS)
    .map(
      (c) =>
        `<a href="/categories/${escapeHtml(c.slug)}" style="margin-right:12px;color:#052659;">${escapeHtml(c.name)}</a>`
    )
    .join("");

  const ssrHtml = `<main style="font-family:sans-serif;max-width:960px;margin:24px auto;padding:20px;background:#fff;color:#1e293b;border-radius:12px;">
    <header style="margin-bottom:20px;border-bottom:1px solid #e2e8f0;padding-bottom:14px;">
      <p style="font-size:12px;text-transform:uppercase;color:#FF7A00;font-weight:bold;margin:0 0 6px;">${SITE_NAME} Zimbabwe &middot; Operated by ${OPERATOR_NAME}</p>
      <h1 style="color:#052659;font-size:28px;margin:0 0 8px;">Find Houses, Rooms, Cottages &amp; Stays in Zimbabwe</h1>
      <p style="font-size:15px;line-height:1.6;margin:0;">BunkBy is an agent-free property and accommodation marketplace across Zimbabwe for rooms, houses, cottages, flats, student accommodation, guesthouses, lodges, and commercial spaces, available on the web and on WhatsApp at <a href="${getWhatsAppLink(BUNKBY_WHATSAPP_WELCOME_MESSAGE)}">${WHATSAPP_NUMBER_DISPLAY}</a> (<a href="/whatsapp" style="color:#15803d;font-weight:bold;">WhatsApp Guide</a>).</p>
    </header>
    ${
      recent.length > 0
        ? `<section><h2 style="font-size:18px;color:#052659;">Active Property Listings in Zimbabwe</h2>${recent
            .map(buildListingCardSsrHtml)
            .join("")}</section>`
        : ""
    }
    <section style="margin-top:20px;padding-top:14px;border-top:1px solid #e2e8f0;">
      <h2 style="font-size:16px;color:#052659;margin:0 0 8px;">Browse by Property Category</h2>
      <p style="font-size:13px;line-height:1.8;margin:0 0 12px;">${categoryLinks}</p>
      <h2 style="font-size:16px;color:#052659;margin:0 0 8px;">Browse by Zimbabwe City &amp; Destination</h2>
      <p style="font-size:13px;line-height:1.8;margin:0 0 12px;">${featuredCityLinks}</p>
      ${
        featuredSuburbLinks
          ? `<h2 style="font-size:16px;color:#052659;margin:0 0 8px;">Popular Harare Suburbs</h2>
      <p style="font-size:13px;line-height:1.8;margin:0;">${featuredSuburbLinks}</p>`
          : ""
      }
    </section>
    <footer style="margin-top:24px;padding-top:14px;border-top:1px solid #e2e8f0;font-size:13px;color:#475569;">
      <a href="/privacy-policy">Privacy Policy</a> &middot; &copy; 2026 ${SITE_NAME}
    </footer>
  </main>`;

  const jsonLd: Record<string, any> = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${SITE_URL}/#organization`,
        name: SITE_NAME,
        legalName: OPERATOR_NAME,
        url: `${SITE_URL}/`,
        logo: {
          "@type": "ImageObject",
          url: `${SITE_URL}/bunkbylogo.png`,
          width: 1254,
          height: 1254,
        },
        contactPoint: {
          "@type": "ContactPoint",
          telephone: "+263789783200",
          contactType: "customer service",
          areaServed: "ZW",
          availableLanguage: ["en"],
        },
      },
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        url: `${SITE_URL}/`,
        name: SITE_NAME,
        description,
        publisher: { "@id": `${SITE_URL}/#organization` },
        potentialAction: {
          "@type": "SearchAction",
          target: {
            "@type": "EntryPoint",
            urlTemplate: `${SITE_URL}/?q={search_term_string}`,
          },
          "query-input": "required name=search_term_string",
        },
        inLanguage: "en-ZW",
      },
      ...(recent.length > 0
        ? [
            {
              "@type": "ItemList",
              name: "Active Properties & Accommodation in Zimbabwe",
              numberOfItems: recent.length,
              itemListElement: recent.map((listing, index) => ({
                "@type": "ListItem",
                position: index + 1,
                url: `${SITE_URL}/listing/${encodeURIComponent(String(listing.id))}`,
                name: listing.title,
              })),
            },
          ]
        : []),
    ],
  };

  const allNormalized = (activeListings || [])
    .map(normalizeListingRow)
    .filter((l) => l && isListingAvailable(l));

  return {
    httpStatus: 200,
    title,
    description,
    canonicalUrl,
    robots: "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1",
    ogType: "website",
    ogTitle: title,
    ogDescription: description,
    ogImage: selectFeaturedOgImage(recent),
    jsonLd,
    ssrHtml,
    ssrData: {
      listings: allNormalized.slice(0, 60).map(serializeListingForClient).filter(Boolean),
    },
  };
}

export function buildWhatsAppSeo(): SeoPagePayload {
  const title = "Find and List Accommodation on WhatsApp | BunkBy Zimbabwe";
  const description = `Search rooms, cottages, student accommodation, lodges, and commercial properties in Zimbabwe or publish your own property listing on WhatsApp with BunkBy (${WHATSAPP_NUMBER_DISPLAY}) with zero agent fees.`;
  const canonicalUrl = `${SITE_URL}/whatsapp`;

  const ssrHtml = `<main style="font-family:sans-serif;max-width:900px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
    <nav aria-label="Breadcrumb" style="font-size:13px;margin-bottom:16px;"><a href="/">BunkBy Home</a> &rsaquo; <span>WhatsApp Property Assistant</span></nav>
    <h1 style="color:#052659;font-size:30px;margin:0 0 12px;">Find and List Accommodation on WhatsApp in Zimbabwe</h1>
    <p style="font-size:15px;line-height:1.6;">BunkBy's official WhatsApp Business assistant (${WHATSAPP_NUMBER_DISPLAY}) lets property seekers find available properties and allows landlords to publish listings directly through WhatsApp without agent commissions.</p>
    <p style="margin:16px 0;"><a href="${getWhatsAppLink(BUNKBY_WHATSAPP_WELCOME_MESSAGE)}" style="display:inline-block;background:#15803d;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold;">Chat with BunkBy on WhatsApp (${WHATSAPP_NUMBER_DISPLAY})</a></p>
    <section style="margin-top:20px;">
      <h2 style="color:#052659;font-size:20px;">For Property Seekers</h2>
      <ul>
        <li>Search by city, suburb, category (Residential, Hospitality, Commercial, Student), or price limit (for example: "cottage in Harare under $250" or "shops in Harare CBD").</li>
        <li>Browse paginated batches of 5 active listings per page and tap "Next 5 Results" to continue.</li>
        <li>Request photos using "photos [ID]" and contact advertisers directly.</li>
      </ul>
    </section>
    <section style="margin-top:20px;">
      <h2 style="color:#052659;font-size:20px;">For Landlords and Property Advertisers</h2>
      <ul>
        <li>Send "list" on WhatsApp for guided step-by-step property submission across Residential, Hospitality, Commercial (Shop, Commercial/Office, Warehouse, Table), and Student categories.</li>
        <li>Send "my listings" to check your active listings or "delete [ID]" to remove a listing; type "CANCEL" anytime to cancel an active flow.</li>
      </ul>
    </section>
    <section style="margin-top:20px;">
      <h2 style="color:#052659;font-size:20px;">Frequently Asked Questions</h2>
      ${WHATSAPP_FAQ_ITEMS.map(
        (faq) => `<div style="margin-bottom:12px;"><h3 style="font-size:16px;margin:0 0 4px;color:#052659;">${escapeHtml(faq.question)}</h3><p style="font-size:14px;margin:0;color:#475569;">${escapeHtml(faq.answer)}</p></div>`
      ).join("")}
    </section>
  </main>`;

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": canonicalUrl,
        url: canonicalUrl,
        name: title,
        description,
        isPartOf: { "@id": `${SITE_URL}/#website` },
        inLanguage: "en-ZW",
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
          { "@type": "ListItem", position: 2, name: "WhatsApp Assistant", item: canonicalUrl },
        ],
      },
      {
        "@type": "FAQPage",
        mainEntity: WHATSAPP_FAQ_ITEMS.map((faq) => ({
          "@type": "Question",
          name: faq.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: faq.answer,
          },
        })),
      },
    ],
  };

  return {
    httpStatus: 200,
    title,
    description,
    canonicalUrl,
    robots: "index, follow",
    ogType: "website",
    ogTitle: title,
    ogDescription: description,
    ogImage: `${SITE_URL}/og-image.png`,
    jsonLd,
    ssrHtml,
  };
}

export function buildPrivacySeo(): SeoPagePayload {
  const title = "Privacy Policy | BunkBy – Zimbabwe Property Marketplace";
  const description = `Official Privacy Policy for BunkBy (operated by ${OPERATOR_NAME}). Learn how accommodation listings, enquiries, and WhatsApp assistant interactions (${WHATSAPP_NUMBER_DISPLAY}) are handled under Zimbabwe law.`;
  const canonicalUrl = `${SITE_URL}/privacy-policy`;

  return {
    httpStatus: 200,
    title,
    description,
    canonicalUrl,
    robots: "index, follow",
    ogType: "website",
    ogTitle: title,
    ogDescription: description,
    ogImage: `${SITE_URL}/og-image.png`,
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "WebPage",
      url: canonicalUrl,
      name: title,
      description,
      inLanguage: "en-ZW",
    },
    ssrHtml: `<main style="font-family:sans-serif;max-width:850px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
      <nav aria-label="Breadcrumb" style="font-size:13px;margin-bottom:14px;"><a href="/">BunkBy Home</a> &rsaquo; <span>Privacy Policy</span></nav>
      <h1 style="color:#052659;">Privacy Policy</h1>
      <p>This Privacy Policy explains how BunkBy, operated by ${OPERATOR_NAME}, handles personal information for our accommodation marketplace and WhatsApp Business assistant in Zimbabwe.</p>
      <p><a href="/">Return to BunkBy</a></p>
    </main>`,
  };
}

export function buildListingSeo(rawListing: any | null, idParam: string): SeoPagePayload {
  const cleanId = String(idParam || "").trim();
  if (!rawListing) {
    const canonicalUrl = `${SITE_URL}/listing/${encodeURIComponent(cleanId)}`;
    return {
      httpStatus: 404,
      title: "Property Listing Not Found | BunkBy Zimbabwe",
      description: "This property listing could not be found or has been removed from BunkBy.",
      canonicalUrl,
      robots: "noindex, nofollow",
      ogType: "website",
      ogTitle: "Property Listing Not Found | BunkBy Zimbabwe",
      ogDescription: "This property listing is no longer available on BunkBy.",
      ogImage: `${SITE_URL}/og-image.png`,
      jsonLd: null,
      ssrHtml: `<main style="font-family:sans-serif;max-width:850px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
        <h1 style="color:#052659;">Property Listing Not Found</h1>
        <p>This listing has been removed or does not exist. Explore currently available properties in Zimbabwe on <a href="/">BunkBy</a>.</p>
      </main>`,
      ssrData: {
        listings: [],
        sharedListing: null,
        sharedListingStatus: "not_found",
      },
    };
  }

  const listing = normalizeListingRow(rawListing);
  const canonicalUrl = `${SITE_URL}/listing/${encodeURIComponent(String(listing.id))}`;
  const cityDef = findCityBySlugOrName(listing.city);
  const suburbDef = cityDef ? findSuburbInCity(cityDef, listing.suburb) : null;
  const locationLabel = [listing.suburb, listing.city].filter(Boolean).join(", ");
  const available = isListingAvailable(listing);

  if (!available) {
    return {
      httpStatus: 410,
      title: `Listing No Longer Available – ${listing.city || "Zimbabwe"} | BunkBy`,
      description: `This ${listing.propertyType} listing in ${locationLabel || "Zimbabwe"} is currently ${listing.status || "unavailable"} on BunkBy.`,
      canonicalUrl,
      robots: "noindex, nofollow",
      ogType: "website",
      ogTitle: `Listing No Longer Available | BunkBy`,
      ogDescription: `This listing in ${locationLabel || "Zimbabwe"} is no longer active. Browse current properties on BunkBy.`,
      ogImage: `${SITE_URL}/og-image.png`,
      jsonLd: null,
      ssrHtml: `<main style="font-family:sans-serif;max-width:850px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
        <h1 style="color:#052659;">This Listing Is No Longer Available</h1>
        <p>The listing <strong>${escapeHtml(listing.title)}</strong> in ${escapeHtml(locationLabel)} is currently marked as <strong>${escapeHtml(listing.status)}</strong>.</p>
        <p><a href="/">Search available properties on BunkBy</a></p>
      </main>`,
      ssrData: {
        listings: [],
        sharedListing: serializeListingForClient(listing),
        sharedListingStatus: "unavailable",
      },
    };
  }

  const catKey = getListingCategoryKey(listing);
  const catDef = CATEGORY_DEFINITIONS[catKey];
  const ogImage = getPublicListingImageUrl(listing, SITE_URL);
  const allListingImages = getAllPublicListingImageUrls(listing, SITE_URL, 5);

  const title = `${listing.title} – ${listing.propertyType} in ${locationLabel} | BunkBy`;
  const amenitiesText =
    listing.amenities.length > 0 ? ` Amenities: ${listing.amenities.slice(0, 4).join(", ")}.` : "";
  const description = `${listing.propertyType} in ${locationLabel} (${catDef.name}) for $${listing.price}${formatPriceSuffix(
    listing.frequency
  )}.${listing.landmark ? ` Near ${listing.landmark}.` : ""}${amenitiesText} Contact directly on BunkBy with zero agent fees.`;

  const breadcrumbItems: Array<Record<string, any>> = [
    { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
    {
      "@type": "ListItem",
      position: 2,
      name: catDef.name,
      item: `${SITE_URL}/categories/${catDef.slug}`,
    },
    ...(cityDef
      ? [
          {
            "@type": "ListItem",
            position: 3,
            name: cityDef.name,
            item: `${SITE_URL}/locations/${cityDef.slug}`,
          },
        ]
      : []),
    {
      "@type": "ListItem",
      position: cityDef ? 4 : 3,
      name: listing.title,
      item: canonicalUrl,
    },
  ];

  const schemaType = catKey === "hospitality" ? ["LodgingBusiness", "RealEstateListing"] : "RealEstateListing";
  const listingSchema: Record<string, any> = {
    "@type": schemaType,
    "@id": canonicalUrl,
    url: canonicalUrl,
    name: listing.title,
    description,
    image: allListingImages.length > 1 ? allListingImages : allListingImages[0] || ogImage,
    category: catDef.name,
    address: {
      "@type": "PostalAddress",
      addressLocality: listing.suburb || listing.city,
      addressRegion: listing.city,
      addressCountry: "ZW",
    },
    offers: {
      "@type": "Offer",
      price: listing.price,
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      url: canonicalUrl,
    },
  };
  if (listing.createdAt) {
    listingSchema.datePosted = String(listing.createdAt).split("T")[0];
  }

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      listingSchema,
      {
        "@type": "BreadcrumbList",
        itemListElement: breadcrumbItems,
      },
    ],
  };

  const photoHtmlBlock =
    allListingImages.length > 0
      ? `<figure style="margin:0 0 16px;display:flex;flex-wrap:wrap;gap:8px;">${allListingImages
          .map(
            (imgUrl, idx) =>
              `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(
                `${listing.title} – ${listing.propertyType} in ${locationLabel || "Zimbabwe"} (Photo ${idx + 1})`
              )}" width="480" height="300" loading="eager" style="max-width:480px;width:100%;height:auto;border-radius:10px;object-fit:cover;" />`
          )
          .join("")}</figure>`
      : "";

  const ssrHtml = `<main style="font-family:sans-serif;max-width:900px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
    <nav aria-label="Breadcrumb" style="font-size:13px;margin-bottom:14px;">
      <a href="/">Home</a> &rsaquo; <a href="/categories/${escapeHtml(catDef.slug)}">${escapeHtml(catDef.name)}</a>${
    cityDef ? ` &rsaquo; <a href="/locations/${escapeHtml(cityDef.slug)}">${escapeHtml(cityDef.name)}</a>` : ""
  }${
    cityDef && suburbDef
      ? ` &rsaquo; <a href="/locations/${escapeHtml(cityDef.slug)}/${escapeHtml(suburbDef.slug)}">${escapeHtml(suburbDef.name)}</a>`
      : ""
  } &rsaquo; <span>${escapeHtml(listing.title)}</span>
    </nav>
    <article>
      <h1 style="color:#052659;font-size:28px;margin:0 0 8px;">${escapeHtml(listing.title)}</h1>
      ${photoHtmlBlock}
      <p style="font-size:18px;font-weight:bold;color:#0f172a;margin:0 0 10px;">$${escapeHtml(
        String(listing.price)
      )}${escapeHtml(formatPriceSuffix(listing.frequency))}</p>
      <dl style="font-size:14px;line-height:1.7;">
        <dt style="font-weight:bold;">Location</dt><dd style="margin:0 0 8px;">${escapeHtml(locationLabel)}${
    listing.landmark ? ` (${escapeHtml(listing.landmark)})` : ""
  }</dd>
        <dt style="font-weight:bold;">Property Type &amp; Category</dt><dd style="margin:0 0 8px;">${escapeHtml(
    listing.propertyType
  )} &middot; ${escapeHtml(catDef.name)}</dd>
        <dt style="font-weight:bold;">Deposit</dt><dd style="margin:0 0 8px;">${
    listing.deposit > 0 ? `$${escapeHtml(String(listing.deposit))} USD` : "No Deposit"
  }</dd>
        ${
          listing.amenities.length > 0
            ? `<dt style="font-weight:bold;">Amenities</dt><dd style="margin:0 0 8px;">${escapeHtml(
                listing.amenities.join(", ")
              )}</dd>`
            : ""
        }
        <dt style="font-weight:bold;">Advertiser</dt><dd style="margin:0 0 8px;">${escapeHtml(
    listing.businessName || listing.landlordName
  )} (${escapeHtml(listing.contactMethod)})</dd>
      </dl>
      ${listing.description ? `<p style="font-size:14px;line-height:1.6;">${escapeHtml(listing.description)}</p>` : ""}
    </article>
  </main>`;

  const serialized = serializeListingForClient(listing);
  return {
    httpStatus: 200,
    title,
    description,
    canonicalUrl,
    robots: "index, follow, max-image-preview:large",
    ogType: "website",
    ogTitle: title,
    ogDescription: description,
    ogImage,
    jsonLd,
    ssrHtml,
    ssrData: {
      listings: serialized ? [serialized] : [],
      sharedListing: serialized,
      sharedListingStatus: "found",
    },
  };
}

function findCategoryDefinition(categoryParam: string): CategoryDefinition | null {
  const clean = toSlug(categoryParam);
  if (!clean) return null;
  for (const def of Object.values(CATEGORY_DEFINITIONS)) {
    if (def.slug === clean || def.key === clean) {
      return def;
    }
  }
  return null;
}

function selectFeaturedOgImage(listings: any[]): string {
  for (const listing of listings) {
    const candidate = getPublicListingImageUrl(listing, SITE_URL);
    if (candidate && candidate !== `${SITE_URL}/og-image.png`) {
      return candidate;
    }
  }
  return `${SITE_URL}/og-image.png`;
}

export function buildCategorySeo(categorySlug: string, rawListings?: any[]): SeoPagePayload;
export function buildCategorySeo(rawListings: any[], categorySlug: string): SeoPagePayload;
export function buildCategorySeo(
  arg1: string | any[],
  arg2?: any[] | string
): SeoPagePayload {
  const categorySlug = Array.isArray(arg1) ? String(arg2 || "") : String(arg1 || "");
  const rawListings = Array.isArray(arg1) ? arg1 : Array.isArray(arg2) ? arg2 : [];
  const cleanSlug = toSlug(categorySlug) || String(categorySlug || "").trim();
  const catDef = findCategoryDefinition(cleanSlug);

  if (!catDef) {
    const canonicalUrl = `${SITE_URL}/categories/${encodeURIComponent(cleanSlug || "unknown")}`;
    return {
      httpStatus: 404,
      title: "Category Not Found | BunkBy Zimbabwe",
      description: "This property category could not be found on BunkBy Zimbabwe.",
      canonicalUrl,
      robots: "noindex, nofollow",
      ogType: "website",
      ogTitle: "Category Not Found | BunkBy Zimbabwe",
      ogDescription: "Explore residential rentals, hospitality stays, commercial spaces, and student accommodation on BunkBy.",
      ogImage: `${SITE_URL}/og-image.png`,
      jsonLd: null,
      ssrHtml: `<main style="font-family:sans-serif;max-width:900px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
        <nav aria-label="Breadcrumb" style="font-size:13px;margin-bottom:14px;"><a href="/">Home</a> &rsaquo; <span>Category Not Found</span></nav>
        <h1 style="color:#052659;">Property Category Not Found</h1>
        <p>The requested category does not exist. Explore available categories on <a href="/">BunkBy</a>:</p>
        <ul>${Object.values(CATEGORY_DEFINITIONS)
          .map((c) => `<li><a href="/categories/${escapeHtml(c.slug)}">${escapeHtml(c.name)}</a></li>`)
          .join("")}</ul>
      </main>`,
    };
  }

  const available = rawListings
    .map(normalizeListingRow)
    .filter((l) => l && isListingAvailable(l) && getListingCategoryKey(l) === catDef.key);

  const canonicalUrl = `${SITE_URL}/categories/${catDef.slug}`;
  const ogImage = selectFeaturedOgImage(available);
  const countSummary =
    available.length > 0
      ? `${available.length} active ${available.length === 1 ? "listing" : "listings"} currently available.`
      : `Browse live ${catDef.name.toLowerCase()} listings and post properties directly via BunkBy or WhatsApp (${WHATSAPP_NUMBER_DISPLAY}).`;
  const description = `${catDef.metaDescription} ${countSummary}`.trim();

  const itemListElements = available.slice(0, 20).map((listing, index) => ({
    "@type": "ListItem",
    position: index + 1,
    url: `${SITE_URL}/listing/${encodeURIComponent(String(listing.id))}`,
    name: listing.title,
  }));

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        "@id": canonicalUrl,
        url: canonicalUrl,
        name: catDef.headline,
        description,
        isPartOf: { "@id": `${SITE_URL}/#website` },
        inLanguage: "en-ZW",
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: available.length,
          itemListElement: itemListElements,
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
          { "@type": "ListItem", position: 2, name: catDef.name, item: canonicalUrl },
        ],
      },
    ],
  };

  const cityLookupMap = new Map(LOCATION_CITIES.map((c) => [c.slug, c]));
  const featuredCityLinks = FEATURED_CITY_SLUGS.map((slug) => cityLookupMap.get(slug))
    .filter((c): c is CityDefinition => Boolean(c))
    .map(
      (c) =>
        `<a href="/locations/${escapeHtml(c.slug)}" style="margin-right:12px;color:#052659;">${escapeHtml(c.name)}</a>`
    )
    .join("");

  const ssrHtml = `<main style="font-family:sans-serif;max-width:960px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
    <nav aria-label="Breadcrumb" style="font-size:13px;margin-bottom:14px;"><a href="/">Home</a> &rsaquo; <span>${escapeHtml(catDef.name)}</span></nav>
    <header style="margin-bottom:20px;border-bottom:1px solid #e2e8f0;padding-bottom:16px;">
      <p style="font-size:12px;text-transform:uppercase;color:#FF7A00;font-weight:bold;margin:0 0 6px;">${SITE_NAME} &middot; ${escapeHtml(catDef.name)}</p>
      <h1 style="color:#052659;font-size:28px;margin:0 0 8px;">${escapeHtml(catDef.headline)}</h1>
      <p style="font-size:15px;line-height:1.6;margin:0 0 10px;">${escapeHtml(catDef.intro)}</p>
      <p style="font-size:13px;color:#475569;margin:0;"><strong>${available.length}</strong> active ${available.length === 1 ? "property" : "properties"} available &middot; Property types: ${escapeHtml(catDef.propertyTypes.slice(0, 6).join(", "))}</p>
    </header>
    ${
      available.length > 0
        ? `<section><h2 style="font-size:19px;color:#052659;margin:0 0 12px;">Available ${escapeHtml(catDef.name)}</h2>${available
            .slice(0, 30)
            .map(buildListingCardSsrHtml)
            .join("")}</section>`
        : `<section style="padding:16px;background:#f8fafc;border-radius:8px;border:1px solid #e2e8f0;">
            <h2 style="font-size:18px;color:#052659;margin:0 0 8px;">No active ${escapeHtml(catDef.name.toLowerCase())} listings right now</h2>
            <p style="font-size:14px;margin:0;">Search all Zimbabwe areas on <a href="/">BunkBy Home</a> or post a property directly via <a href="/whatsapp">BunkBy on WhatsApp (${WHATSAPP_NUMBER_DISPLAY})</a>.</p>
          </section>`
    }
    <section style="margin-top:24px;padding-top:14px;border-top:1px solid #e2e8f0;">
      <h2 style="font-size:16px;color:#052659;margin:0 0 8px;">Other Property Categories</h2>
      <p style="font-size:13px;margin:0 0 12px;">${Object.values(CATEGORY_DEFINITIONS)
        .map((c) => `<a href="/categories/${escapeHtml(c.slug)}" style="margin-right:12px;color:#052659;">${escapeHtml(c.name)}</a>`)
        .join("")}</p>
      <h2 style="font-size:16px;color:#052659;margin:0 0 8px;">Popular Zimbabwe Locations</h2>
      <p style="font-size:13px;margin:0;">${featuredCityLinks}</p>
    </section>
  </main>`;

  return {
    httpStatus: 200,
    title: catDef.metaTitle,
    description,
    canonicalUrl,
    robots: "index, follow, max-image-preview:large",
    ogType: "website",
    ogTitle: catDef.metaTitle,
    ogDescription: description,
    ogImage,
    jsonLd,
    ssrHtml,
    ssrData: {
      listings: available.slice(0, 60).map(serializeListingForClient).filter(Boolean),
    },
  };
}

export function buildLocationSeo(cityOrProvinceSlug: string, rawListings?: any[]): SeoPagePayload;
export function buildLocationSeo(
  cityOrProvinceSlug: string,
  suburbSlug: string | null | undefined,
  rawListings?: any[]
): SeoPagePayload;
export function buildLocationSeo(
  rawListings: any[],
  cityOrProvinceSlug: string,
  suburbSlug?: string | null
): SeoPagePayload;
export function buildLocationSeo(
  arg1: string | any[],
  arg2?: string | any[] | null,
  arg3?: string | any[] | null
): SeoPagePayload {
  let cityOrProvinceParam = "";
  let suburbParam = "";
  let rawListings: any[] = [];

  if (Array.isArray(arg1)) {
    rawListings = arg1;
    cityOrProvinceParam = String(arg2 || "");
    suburbParam = typeof arg3 === "string" ? arg3 : "";
  } else {
    cityOrProvinceParam = String(arg1 || "");
    if (Array.isArray(arg2)) {
      rawListings = arg2;
    } else {
      suburbParam = typeof arg2 === "string" ? arg2 : "";
      rawListings = Array.isArray(arg3) ? arg3 : [];
    }
  }

  const cleanCitySlug = toSlug(cityOrProvinceParam) || String(cityOrProvinceParam || "").trim();
  const cleanSuburbSlug = toSlug(suburbParam) || String(suburbParam || "").trim();

  const allAvailable = rawListings
    .map(normalizeListingRow)
    .filter((l) => l && isListingAvailable(l));

  const cityDef = findCityBySlugOrName(cleanCitySlug);

  // Suburb route: /locations/:city/:suburb
  if (cleanSuburbSlug) {
    const suburbDef = cityDef ? findSuburbInCity(cityDef, cleanSuburbSlug) : null;
    if (!cityDef || !suburbDef) {
      const canonicalUrl = `${SITE_URL}/locations/${encodeURIComponent(cleanCitySlug || "unknown")}/${encodeURIComponent(cleanSuburbSlug)}`;
      return {
        httpStatus: 404,
        title: "Location Not Found | BunkBy Zimbabwe",
        description: "The requested Zimbabwe suburb or area page could not be found on BunkBy.",
        canonicalUrl,
        robots: "noindex, nofollow",
        ogType: "website",
        ogTitle: "Location Not Found | BunkBy Zimbabwe",
        ogDescription: "Explore verified cities, towns, and suburbs across Zimbabwe on BunkBy.",
        ogImage: `${SITE_URL}/og-image.png`,
        jsonLd: null,
        ssrHtml: `<main style="font-family:sans-serif;max-width:900px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
          <nav aria-label="Breadcrumb" style="font-size:13px;margin-bottom:14px;"><a href="/">Home</a> &rsaquo; <span>Location Not Found</span></nav>
          <h1 style="color:#052659;">Location Not Found</h1>
          <p>We could not find that suburb or area in our Zimbabwe directory. Return to <a href="/">BunkBy Home</a>${
            cityDef ? ` or view all listings in <a href="/locations/${escapeHtml(cityDef.slug)}">${escapeHtml(cityDef.name)}</a>` : ""
          }.</p>
        </main>`,
      };
    }

    const matchedListings = allAvailable.filter((l) => {
      const resolved = resolveListingLocation(l);
      if (resolved.city?.slug === cityDef.slug && resolved.suburb?.slug === suburbDef.slug) {
        return true;
      }
      const fallbackCity = findCityBySlugOrName(l.city || "");
      return (
        (resolved.city?.slug === cityDef.slug || fallbackCity?.slug === cityDef.slug) &&
        matchesSuburbName(l.suburb || "", suburbDef)
      );
    });

    const canonicalUrl = `${SITE_URL}/locations/${cityDef.slug}/${suburbDef.slug}`;
    const typeLabel = formatLocationTypeLabel(suburbDef.locationType);
    const title =
      suburbDef.seoTitle ||
      `Rooms, Cottages & Accommodation in ${suburbDef.name}, ${cityDef.name} | BunkBy`;
    const baseDesc =
      suburbDef.seoDescription ||
      `Browse rooms, cottages, flats, lodges, and commercial properties in ${suburbDef.name}, ${cityDef.name} (${cityDef.province}), Zimbabwe on BunkBy with direct landlord contact.`;
    const description =
      matchedListings.length > 0
        ? `${baseDesc} ${matchedListings.length} active ${matchedListings.length === 1 ? "listing" : "listings"} available.`
        : baseDesc;
    const ogImage = selectFeaturedOgImage(matchedListings);

    const jsonLd = {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "CollectionPage",
          "@id": canonicalUrl,
          url: canonicalUrl,
          name: `Properties & Accommodation in ${suburbDef.name}, ${cityDef.name}`,
          description,
          isPartOf: { "@id": `${SITE_URL}/#website` },
          inLanguage: "en-ZW",
          about: {
            "@type": "Place",
            name: `${suburbDef.name}, ${cityDef.name}`,
            address: {
              "@type": "PostalAddress",
              addressLocality: suburbDef.name,
              addressRegion: cityDef.name,
              addressCountry: "ZW",
            },
          },
          mainEntity: {
            "@type": "ItemList",
            numberOfItems: matchedListings.length,
            itemListElement: matchedListings.slice(0, 20).map((listing, index) => ({
              "@type": "ListItem",
              position: index + 1,
              url: `${SITE_URL}/listing/${encodeURIComponent(String(listing.id))}`,
              name: listing.title,
            })),
          },
        },
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
            {
              "@type": "ListItem",
              position: 2,
              name: cityDef.name,
              item: `${SITE_URL}/locations/${cityDef.slug}`,
            },
            { "@type": "ListItem", position: 3, name: suburbDef.name, item: canonicalUrl },
          ],
        },
      ],
    };

    const siblingSuburbs = cityDef.suburbs
      .filter((s) => s.slug !== suburbDef.slug)
      .slice(0, 14)
      .map(
        (s) =>
          `<a href="/locations/${escapeHtml(cityDef.slug)}/${escapeHtml(s.slug)}" style="margin-right:10px;color:#052659;">${escapeHtml(s.name)}</a>`
      )
      .join("");

    const ssrHtml = `<main style="font-family:sans-serif;max-width:960px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
      <nav aria-label="Breadcrumb" style="font-size:13px;margin-bottom:14px;">
        <a href="/">Home</a> &rsaquo; <a href="/locations/${escapeHtml(cityDef.slug)}">${escapeHtml(cityDef.name)}</a> &rsaquo; <span>${escapeHtml(suburbDef.name)}</span>
      </nav>
      <header style="margin-bottom:20px;border-bottom:1px solid #e2e8f0;padding-bottom:16px;">
        <p style="font-size:12px;text-transform:uppercase;color:#FF7A00;font-weight:bold;margin:0 0 6px;">${escapeHtml(typeLabel)} &middot; ${escapeHtml(cityDef.name)}, ${escapeHtml(cityDef.province)}</p>
        <h1 style="color:#052659;font-size:28px;margin:0 0 8px;">Accommodation &amp; Properties in ${escapeHtml(suburbDef.name)}, ${escapeHtml(cityDef.name)}</h1>
        <p style="font-size:15px;line-height:1.6;margin:0 0 10px;">${escapeHtml(suburbDef.description || baseDesc)}</p>
        <p style="font-size:13px;color:#475569;margin:0;"><strong>${matchedListings.length}</strong> active ${matchedListings.length === 1 ? "property" : "properties"} currently listed in ${escapeHtml(suburbDef.name)}.</p>
      </header>
      ${
        matchedListings.length > 0
          ? `<section><h2 style="font-size:19px;color:#052659;margin:0 0 12px;">Active Listings in ${escapeHtml(suburbDef.name)}</h2>${matchedListings
              .slice(0, 30)
              .map(buildListingCardSsrHtml)
              .join("")}</section>`
          : `<section style="padding:16px;background:#f8fafc;border-radius:8px;border:1px solid #e2e8f0;">
              <h2 style="font-size:18px;color:#052659;margin:0 0 8px;">No active listings in ${escapeHtml(suburbDef.name)} yet</h2>
              <p style="font-size:14px;margin:0;">Browse all properties in <a href="/locations/${escapeHtml(cityDef.slug)}">${escapeHtml(cityDef.name)}</a> or submit a property via <a href="/whatsapp">WhatsApp (${WHATSAPP_NUMBER_DISPLAY})</a>.</p>
            </section>`
      }
      ${
        siblingSuburbs
          ? `<section style="margin-top:24px;padding-top:14px;border-top:1px solid #e2e8f0;">
              <h2 style="font-size:16px;color:#052659;margin:0 0 8px;">Other Suburbs in ${escapeHtml(cityDef.name)}</h2>
              <p style="font-size:13px;line-height:1.8;margin:0;">${siblingSuburbs}</p>
            </section>`
          : ""
      }
    </main>`;

    return {
      httpStatus: 200,
      title,
      description,
      canonicalUrl,
      robots: "index, follow, max-image-preview:large",
      ogType: "website",
      ogTitle: title,
      ogDescription: description,
      ogImage,
      jsonLd,
      ssrHtml,
      ssrData: {
        listings: matchedListings.slice(0, 60).map(serializeListingForClient).filter(Boolean),
      },
    };
  }

  // City / Town / Tourism Destination route: /locations/:city
  if (cityDef) {
    const matchedListings = allAvailable.filter((l) => {
      const resolved = resolveListingLocation(l);
      if (resolved.city?.slug === cityDef.slug) return true;
      const fallbackCity = findCityBySlugOrName(l.city || "");
      return fallbackCity?.slug === cityDef.slug;
    });

    const canonicalUrl = `${SITE_URL}/locations/${cityDef.slug}`;
    const typeLabel = formatLocationTypeLabel(cityDef.locationType);
    const title =
      cityDef.seoTitle || `Properties & Accommodation in ${cityDef.name}, Zimbabwe | BunkBy`;
    const baseDesc =
      cityDef.seoDescription ||
      `Find rooms, cottages, houses, student accommodation, guesthouses, and commercial properties in ${cityDef.name}, Zimbabwe on BunkBy.`;
    const description =
      matchedListings.length > 0
        ? `${baseDesc} ${matchedListings.length} active ${matchedListings.length === 1 ? "listing" : "listings"} available.`
        : baseDesc;
    const ogImage = selectFeaturedOgImage(matchedListings);

    const breadcrumbItems: Array<Record<string, any>> = [
      { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
    ];
    if (cityDef.provinceSlug !== cityDef.slug) {
      breadcrumbItems.push({
        "@type": "ListItem",
        position: 2,
        name: cityDef.province,
        item: `${SITE_URL}/locations/${cityDef.provinceSlug}`,
      });
      breadcrumbItems.push({
        "@type": "ListItem",
        position: 3,
        name: cityDef.name,
        item: canonicalUrl,
      });
    } else {
      breadcrumbItems.push({
        "@type": "ListItem",
        position: 2,
        name: cityDef.name,
        item: canonicalUrl,
      });
    }

    const jsonLd = {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "CollectionPage",
          "@id": canonicalUrl,
          url: canonicalUrl,
          name: `Properties & Accommodation in ${cityDef.name}`,
          description,
          isPartOf: { "@id": `${SITE_URL}/#website` },
          inLanguage: "en-ZW",
          about: {
            "@type": "Place",
            name: cityDef.name,
            address: {
              "@type": "PostalAddress",
              addressLocality: cityDef.name,
              addressRegion: cityDef.province,
              addressCountry: "ZW",
            },
          },
          mainEntity: {
            "@type": "ItemList",
            numberOfItems: matchedListings.length,
            itemListElement: matchedListings.slice(0, 20).map((listing, index) => ({
              "@type": "ListItem",
              position: index + 1,
              url: `${SITE_URL}/listing/${encodeURIComponent(String(listing.id))}`,
              name: listing.title,
            })),
          },
        },
        {
          "@type": "BreadcrumbList",
          itemListElement: breadcrumbItems,
        },
      ],
    };

    const suburbLinks = cityDef.suburbs
      .slice(0, 24)
      .map(
        (s) =>
          `<a href="/locations/${escapeHtml(cityDef.slug)}/${escapeHtml(s.slug)}" style="margin-right:10px;color:#052659;">${escapeHtml(s.name)}</a>`
      )
      .join("");

    const ssrHtml = `<main style="font-family:sans-serif;max-width:960px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
      <nav aria-label="Breadcrumb" style="font-size:13px;margin-bottom:14px;">
        <a href="/">Home</a> &rsaquo; ${
          cityDef.provinceSlug !== cityDef.slug
            ? `<a href="/locations/${escapeHtml(cityDef.provinceSlug)}">${escapeHtml(cityDef.province)}</a> &rsaquo; `
            : ""
        }<span>${escapeHtml(cityDef.name)}</span>
      </nav>
      <header style="margin-bottom:20px;border-bottom:1px solid #e2e8f0;padding-bottom:16px;">
        <p style="font-size:12px;text-transform:uppercase;color:#FF7A00;font-weight:bold;margin:0 0 6px;">${escapeHtml(typeLabel)} &middot; ${escapeHtml(cityDef.province)}</p>
        <h1 style="color:#052659;font-size:28px;margin:0 0 8px;">Accommodation &amp; Properties in ${escapeHtml(cityDef.name)}, Zimbabwe</h1>
        <p style="font-size:15px;line-height:1.6;margin:0 0 8px;">${escapeHtml(cityDef.intro)}</p>
        <p style="font-size:14px;color:#475569;margin:0 0 8px;">${escapeHtml(cityDef.highlights)}</p>
        <p style="font-size:13px;color:#475569;margin:0;"><strong>${matchedListings.length}</strong> active ${matchedListings.length === 1 ? "property" : "properties"} currently listed in ${escapeHtml(cityDef.name)}.</p>
      </header>
      ${
        matchedListings.length > 0
          ? `<section><h2 style="font-size:19px;color:#052659;margin:0 0 12px;">Active Listings in ${escapeHtml(cityDef.name)}</h2>${matchedListings
              .slice(0, 30)
              .map(buildListingCardSsrHtml)
              .join("")}</section>`
          : `<section style="padding:16px;background:#f8fafc;border-radius:8px;border:1px solid #e2e8f0;">
              <h2 style="font-size:18px;color:#052659;margin:0 0 8px;">No active listings in ${escapeHtml(cityDef.name)} right now</h2>
              <p style="font-size:14px;margin:0;">Browse all Zimbabwe listings on <a href="/">BunkBy Home</a> or post your property via <a href="/whatsapp">WhatsApp (${WHATSAPP_NUMBER_DISPLAY})</a>.</p>
            </section>`
      }
      ${
        suburbLinks
          ? `<section style="margin-top:24px;padding-top:14px;border-top:1px solid #e2e8f0;">
              <h2 style="font-size:16px;color:#052659;margin:0 0 8px;">Suburbs &amp; Areas in ${escapeHtml(cityDef.name)}</h2>
              <p style="font-size:13px;line-height:1.8;margin:0;">${suburbLinks}</p>
            </section>`
          : ""
      }
    </main>`;

    return {
      httpStatus: 200,
      title,
      description,
      canonicalUrl,
      robots: "index, follow, max-image-preview:large",
      ogType: "website",
      ogTitle: title,
      ogDescription: description,
      ogImage,
      jsonLd,
      ssrHtml,
      ssrData: {
        listings: matchedListings.slice(0, 60).map(serializeListingForClient).filter(Boolean),
      },
    };
  }

  // Province route: /locations/:province
  const provinceDef = findProvinceBySlugOrName(cleanCitySlug);
  if (provinceDef) {
    const matchedListings = allAvailable.filter(
      (l) => resolveListingLocation(l).provinceSlug === provinceDef.slug
    );
    const canonicalUrl = `${SITE_URL}/locations/${provinceDef.slug}`;
    const title = provinceDef.seoTitle;
    const description =
      matchedListings.length > 0
        ? `${provinceDef.seoDescription} ${matchedListings.length} active ${matchedListings.length === 1 ? "listing" : "listings"} available.`
        : provinceDef.seoDescription;
    const ogImage = selectFeaturedOgImage(matchedListings);

    const citiesInProvince = getCitiesInProvince(provinceDef.slug);
    const cityLinks = citiesInProvince
      .map(
        (c) =>
          `<a href="/locations/${escapeHtml(c.slug)}" style="margin-right:12px;color:#052659;">${escapeHtml(c.name)}</a>`
      )
      .join("");

    const jsonLd = {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "CollectionPage",
          "@id": canonicalUrl,
          url: canonicalUrl,
          name: `Properties & Accommodation in ${provinceDef.name}`,
          description,
          isPartOf: { "@id": `${SITE_URL}/#website` },
          inLanguage: "en-ZW",
          mainEntity: {
            "@type": "ItemList",
            numberOfItems: matchedListings.length,
            itemListElement: matchedListings.slice(0, 20).map((listing, index) => ({
              "@type": "ListItem",
              position: index + 1,
              url: `${SITE_URL}/listing/${encodeURIComponent(String(listing.id))}`,
              name: listing.title,
            })),
          },
        },
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
            { "@type": "ListItem", position: 2, name: provinceDef.name, item: canonicalUrl },
          ],
        },
      ],
    };

    const ssrHtml = `<main style="font-family:sans-serif;max-width:960px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
      <nav aria-label="Breadcrumb" style="font-size:13px;margin-bottom:14px;"><a href="/">Home</a> &rsaquo; <span>${escapeHtml(provinceDef.name)}</span></nav>
      <header style="margin-bottom:20px;border-bottom:1px solid #e2e8f0;padding-bottom:16px;">
        <p style="font-size:12px;text-transform:uppercase;color:#FF7A00;font-weight:bold;margin:0 0 6px;">Province &middot; Capital: ${escapeHtml(provinceDef.capital)}</p>
        <h1 style="color:#052659;font-size:28px;margin:0 0 8px;">Accommodation &amp; Properties in ${escapeHtml(provinceDef.name)}</h1>
        <p style="font-size:15px;line-height:1.6;margin:0 0 8px;">${escapeHtml(provinceDef.intro)}</p>
        <p style="font-size:14px;color:#475569;margin:0 0 8px;">${escapeHtml(provinceDef.highlights)}</p>
        <p style="font-size:13px;color:#475569;margin:0;"><strong>${matchedListings.length}</strong> active ${matchedListings.length === 1 ? "property" : "properties"} currently listed across ${escapeHtml(provinceDef.name)}.</p>
      </header>
      ${
        matchedListings.length > 0
          ? `<section><h2 style="font-size:19px;color:#052659;margin:0 0 12px;">Active Listings in ${escapeHtml(provinceDef.name)}</h2>${matchedListings
              .slice(0, 30)
              .map(buildListingCardSsrHtml)
              .join("")}</section>`
          : `<section style="padding:16px;background:#f8fafc;border-radius:8px;border:1px solid #e2e8f0;">
              <h2 style="font-size:18px;color:#052659;margin:0 0 8px;">No active listings in ${escapeHtml(provinceDef.name)} right now</h2>
              <p style="font-size:14px;margin:0;">Search all Zimbabwe areas on <a href="/">BunkBy Home</a> or post via <a href="/whatsapp">WhatsApp (${WHATSAPP_NUMBER_DISPLAY})</a>.</p>
            </section>`
      }
      ${
        cityLinks
          ? `<section style="margin-top:24px;padding-top:14px;border-top:1px solid #e2e8f0;">
              <h2 style="font-size:16px;color:#052659;margin:0 0 8px;">Cities &amp; Towns in ${escapeHtml(provinceDef.name)}</h2>
              <p style="font-size:13px;line-height:1.8;margin:0;">${cityLinks}</p>
            </section>`
          : ""
      }
    </main>`;

    return {
      httpStatus: 200,
      title,
      description,
      canonicalUrl,
      robots: "index, follow, max-image-preview:large",
      ogType: "website",
      ogTitle: title,
      ogDescription: description,
      ogImage,
      jsonLd,
      ssrHtml,
      ssrData: {
        listings: matchedListings.slice(0, 60).map(serializeListingForClient).filter(Boolean),
      },
    };
  }

  // Unknown location slug -> 404
  const canonicalUrl = `${SITE_URL}/locations/${encodeURIComponent(cleanCitySlug || "unknown")}`;
  return {
    httpStatus: 404,
    title: "Location Not Found | BunkBy Zimbabwe",
    description: "This Zimbabwe location page could not be found on BunkBy.",
    canonicalUrl,
    robots: "noindex, nofollow",
    ogType: "website",
    ogTitle: "Location Not Found | BunkBy Zimbabwe",
    ogDescription: "Browse active rentals, hospitality stays, student rooms, and commercial spaces across Zimbabwe on BunkBy.",
    ogImage: `${SITE_URL}/og-image.png`,
    jsonLd: null,
    ssrHtml: `<main style="font-family:sans-serif;max-width:900px;margin:24px auto;padding:24px;background:#fff;color:#1e293b;border-radius:12px;">
      <nav aria-label="Breadcrumb" style="font-size:13px;margin-bottom:14px;"><a href="/">Home</a> &rsaquo; <span>Location Not Found</span></nav>
      <h1 style="color:#052659;">Location Not Found</h1>
      <p>The requested location was not found in our Zimbabwe directory. Explore active listings on <a href="/">BunkBy Home</a>.</p>
    </main>`,
  };
}

export function buildSitemapXml(rawListings: any[], fallbackDate?: string): string {
  const today = fallbackDate || new Date().toISOString().slice(0, 10);
  type SitemapImageEntry = {
    loc: string;
    title: string;
    caption?: string;
    geoLocation?: string;
  };
  type SitemapUrlMeta = {
    lastmod: string;
    changefreq: string;
    priority: string;
    images: SitemapImageEntry[];
  };
  const urlEntries = new Map<string, SitemapUrlMeta>();

  const addUrl = (
    loc: string,
    lastmod: string,
    changefreq: string,
    priority: string,
    images: SitemapImageEntry[] = []
  ) => {
    const existing = urlEntries.get(loc);
    if (!existing) {
      urlEntries.set(loc, { lastmod, changefreq, priority, images });
      return;
    }
    for (const img of images) {
      if (existing.images.length >= 10) break;
      if (!existing.images.some((x) => x.loc === img.loc)) {
        existing.images.push(img);
      }
    }
  };

  // Active, non-expired listings (used to enrich listing, category, city, and suburb image entries)
  const availableListings = rawListings
    .map(normalizeListingRow)
    .filter((l) => l && isListingAvailable(l));

  const homeImages: SitemapImageEntry[] = [];
  for (const l of availableListings.slice(0, 8)) {
    const imgs = getAllPublicListingImageUrls(l, SITE_URL, 1);
    if (imgs[0]) {
      const geo = [l.suburb, l.city, "Zimbabwe"].filter(Boolean).join(", ");
      homeImages.push({
        loc: imgs[0],
        title: `${l.title} (${l.propertyType})`,
        caption: `${l.propertyType} in ${geo} for $${l.price}/${l.frequency || "Month"}`,
        geoLocation: geo,
      });
    }
  }

  // 1. Core public landing & informational pages
  addUrl(`${SITE_URL}/`, today, "daily", "1.0", homeImages);
  addUrl(`${SITE_URL}/whatsapp`, today, "weekly", "0.9");
  addUrl(`${SITE_URL}/privacy-policy`, today, "monthly", "0.5");

  // 2. Category directory pages (/categories/residential, hospitality, commercial, student)
  for (const catDef of Object.values(CATEGORY_DEFINITIONS)) {
    const catImages: SitemapImageEntry[] = [];
    for (const l of availableListings) {
      if (getListingCategoryKey(l) !== catDef.key) continue;
      const imgs = getAllPublicListingImageUrls(l, SITE_URL, 1);
      if (imgs[0]) {
        const geo = [l.suburb, l.city, "Zimbabwe"].filter(Boolean).join(", ");
        catImages.push({
          loc: imgs[0],
          title: `${l.title} – ${catDef.name}`,
          caption: `${l.propertyType} in ${geo}`,
          geoLocation: geo,
        });
      }
      if (catImages.length >= 6) break;
    }
    addUrl(
      `${SITE_URL}/categories/${encodeURIComponent(catDef.slug)}`,
      today,
      "daily",
      "0.9",
      catImages
    );
  }

  // 3. Province pages (/locations/:province)
  for (const province of ZIMBABWE_PROVINCES) {
    addUrl(
      `${SITE_URL}/locations/${encodeURIComponent(province.slug)}`,
      today,
      "weekly",
      province.featuredOnHomepage ? "0.8" : "0.7"
    );
  }

  // 4. City, Town & Tourism Destination pages (/locations/:city) + Suburb pages (/locations/:city/:suburb)
  for (const city of LOCATION_CITIES) {
    const cityMatches = availableListings.filter((l) => {
      const resolved = resolveListingLocation(l);
      if (resolved.city?.slug === city.slug) return true;
      const fallbackCity = findCityBySlugOrName(l.city || "");
      return fallbackCity?.slug === city.slug;
    });
    const cityImages: SitemapImageEntry[] = [];
    for (const l of cityMatches.slice(0, 6)) {
      const imgs = getAllPublicListingImageUrls(l, SITE_URL, 1);
      if (imgs[0]) {
        const geo = [l.suburb, city.name, "Zimbabwe"].filter(Boolean).join(", ");
        cityImages.push({
          loc: imgs[0],
          title: `${l.title} in ${city.name}`,
          caption: `${l.propertyType} in ${geo}`,
          geoLocation: geo,
        });
      }
    }
    addUrl(
      `${SITE_URL}/locations/${encodeURIComponent(city.slug)}`,
      today,
      cityMatches.length > 0 ? "daily" : "weekly",
      city.featuredOnHomepage || cityMatches.length > 0 ? "0.85" : "0.7",
      cityImages
    );

    for (const suburb of city.suburbs || []) {
      const subMatches = cityMatches.filter((l) => {
        const resolved = resolveListingLocation(l);
        return resolved.suburb?.slug === suburb.slug || matchesSuburbName(l.suburb || "", suburb);
      });
      const subImages: SitemapImageEntry[] = [];
      for (const l of subMatches.slice(0, 4)) {
        const imgs = getAllPublicListingImageUrls(l, SITE_URL, 1);
        if (imgs[0]) {
          subImages.push({
            loc: imgs[0],
            title: `${l.title} in ${suburb.name}, ${city.name}`,
            geoLocation: `${suburb.name}, ${city.name}, Zimbabwe`,
          });
        }
      }
      addUrl(
        `${SITE_URL}/locations/${encodeURIComponent(city.slug)}/${encodeURIComponent(suburb.slug)}`,
        today,
        subMatches.length > 0 ? "daily" : "weekly",
        suburb.featuredOnHomepage || subMatches.length > 0 ? "0.8" : "0.65",
        subImages
      );
    }
  }

  // 5. Active, non-expired individual listing pages (/listing/:id) with all real property photos
  for (const listing of availableListings) {
    const rawDate = String(listing.createdAt || "").trim();
    const parsedMs = rawDate ? Date.parse(rawDate) : NaN;
    const lastmod = !Number.isNaN(parsedMs) ? new Date(parsedMs).toISOString().slice(0, 10) : today;
    const locLabel = [listing.suburb, listing.city, "Zimbabwe"].filter(Boolean).join(", ");
    const realImages = getAllPublicListingImageUrls(listing, SITE_URL, 5).map((imgLoc, idx) => ({
      loc: imgLoc,
      title: `${listing.title} – ${listing.propertyType} in ${[listing.suburb, listing.city].filter(Boolean).join(", ")} (Photo ${idx + 1})`,
      caption: `${listing.propertyType} available in ${locLabel} for $${listing.price}/${listing.frequency || "Month"}`,
      geoLocation: locLabel,
    }));
    addUrl(
      `${SITE_URL}/listing/${encodeURIComponent(String(listing.id))}`,
      lastmod,
      "daily",
      "0.85",
      realImages
    );
  }

  const xmlItems = Array.from(urlEntries.entries())
    .map(([loc, meta]) => {
      const imageXml = meta.images
        .map(
          (img) => `    <image:image>
      <image:loc>${escapeHtml(img.loc)}</image:loc>
      <image:title>${escapeHtml(img.title)}</image:title>${
            img.caption ? `\n      <image:caption>${escapeHtml(img.caption)}</image:caption>` : ""
          }${
            img.geoLocation ? `\n      <image:geo_location>${escapeHtml(img.geoLocation)}</image:geo_location>` : ""
          }
    </image:image>`
        )
        .join("\n");
      return `  <url>
    <loc>${escapeHtml(loc)}</loc>
    <lastmod>${escapeHtml(meta.lastmod)}</lastmod>
    <changefreq>${meta.changefreq}</changefreq>
    <priority>${meta.priority}</priority>${imageXml ? `\n${imageXml}` : ""}
  </url>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${xmlItems}
</urlset>
`;
}
