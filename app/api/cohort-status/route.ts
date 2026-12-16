import { NextResponse, type NextRequest } from "next/server";
import { supabaseAdmin } from "../../actions/supabaseAdmin";
import { OFFER_DISPLAY, publicAvailability, type Beta2Availability } from "../../../utils/billingPlans";

// =============================================================================
// GET /api/cohort-status — public "X of 20 Founding Spots Left" feed for the
// marketing site. Seven aggregate fields plus display prices; no agency names,
// ids, emails or counts per agency (get_beta2_availability() only returns
// aggregates, and publicAvailability() strips anything else).
//
// Rate-safe: one database read per instance per CACHE_MS, and the response is
// CDN-cacheable (s-maxage) so bursts from the marketing site never reach the
// database. CORS is limited to the two centravityhq.com origins.
// =============================================================================

const ALLOWED_ORIGINS = new Set(["https://centravityhq.com", "https://www.centravityhq.com"]);
const CACHE_MS = 30_000;
const CACHE_HEADER = "public, max-age=30, s-maxage=30, stale-while-revalidate=120";

let cached: { at: number; body: Beta2Availability } | null = null;

function corsHeaders(request: NextRequest): Record<string, string> {
  const origin = request.headers.get("origin") || "";
  const headers: Record<string, string> = { Vary: "Origin" };
  if (ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type";
    headers["Access-Control-Max-Age"] = "86400";
  }
  return headers;
}

export function OPTIONS(request: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request) });
}

export async function GET(request: NextRequest) {
  const headers = corsHeaders(request);
  try {
    if (!cached || Date.now() - cached.at > CACHE_MS) {
      const { data, error } = await supabaseAdmin.rpc("get_beta2_availability");
      const body = publicAvailability(data);
      if (error || !body) {
        console.error("[api/cohort-status] availability read failed", error);
        if (!cached) {
          return NextResponse.json({ error: "Unavailable" }, { status: 503, headers: { ...headers, "Cache-Control": "no-store" } });
        }
      } else {
        cached = { at: Date.now(), body };
      }
    }
    return NextResponse.json(
      { ...cached!.body, prices: OFFER_DISPLAY },
      { headers: { ...headers, "Cache-Control": CACHE_HEADER } }
    );
  } catch (err: unknown) {
    console.error("[api/cohort-status] failed", err);
    return NextResponse.json({ error: "Unavailable" }, { status: 503, headers: { ...headers, "Cache-Control": "no-store" } });
  }
}
