import { NextResponse, type NextRequest } from "next/server";
import { supabaseAdmin } from "../../../actions/supabaseAdmin";
import { safeEqual } from "../../../actions/actionSafety";

// =============================================================================
// GET /api/cron/simulate-demo — daily tick for the Demo Agency.
// -----------------------------------------------------------------------------
// Scheduled by vercel.json ("59 6 * * *"). The Demo Agency's rolling sample data is generated in the database by
// public.demo_refresh_run (migration 20261208010000): a deterministic per-day schedule keyed by agency + date, so
// this cron, the dashboard's own top-up on a demo sign-in (public.refresh_demo_agency) and any retry all converge on
// the same rows instead of stacking random ones. The cron just keeps the data current on days nobody opens the demo.
//
// ISOLATION: the function refuses (42501) any agency other than the one Demo Agency id it pins, and is executable
// only by the service role.
// =============================================================================

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    // Secret first, in constant time, and fail closed: an unauthenticated caller learns nothing about the deployment.
    const secret = process.env.CRON_SECRET;
    if (!secret || !safeEqual(request.headers.get("authorization"), `Bearer ${secret}`)) {
      if (!secret) console.error("[cron/simulate-demo] CRON_SECRET is not set on this deployment - refusing to run.");
      return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
    }
    if (!process.env.DEMO_AGENCY_ID) {
      console.error("[cron/simulate-demo] DEMO_AGENCY_ID is not set on this deployment - refusing to run.");
      return NextResponse.json({ error: "Server is misconfigured." }, { status: 500 });
    }

    const { data, error } = await supabaseAdmin.rpc("demo_refresh_run", { p_agency_id: process.env.DEMO_AGENCY_ID });
    if (error) {
      console.error("[cron/simulate-demo] demo_refresh_run failed", error);
      return NextResponse.json({ error: "Demo refresh failed." }, { status: 500 });
    }

    console.log("[cron/simulate-demo] refreshed", data);
    return NextResponse.json({ success: true, ...(data as Record<string, unknown>) });
  } catch (err: unknown) {
    console.error("[cron/simulate-demo] unexpected error", err);
    return NextResponse.json({ error: "Unexpected server error." }, { status: 500 });
  }
}
