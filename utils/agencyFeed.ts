// Agency-wide activity/policy feed behind Agency MTD, Weekly Rank and the Life Module
// (app/dashboard/page.tsx fetchAgencyOverview).
//
// Owner/admin/manager additionally load each policy's id and E2EE client identifier: the Life Module's
// pending pipeline (status buttons + decrypted client identifier) reads them. Any other role an owner has
// granted one of those tabs gets only the columns the leaderboards and PDFs aggregate - no row ids,
// no E2EE client identifier ciphertext/IV/hash, no notes - and works its own Life pipeline from the
// Scoreboard's `pipeline` instead.

import { loadWithRetry } from "./dashboardLoad";
import { isManagerLevelRole } from "./roles";
import { isMissingContactMethodColumn } from "./contactMethod";

export type AgencyFeedScope = "full" | "aggregate" | null;

type RolePermissions = Partial<Record<"view_agency_dash" | "view_agency_mtd" | "view_weekly_rank" | "view_life_module", boolean>> | null | undefined;

export const AGENCY_FEED_ACTIVITY_COLUMNS = "user_id, activity_type, logged_at, office_id";

export const AGENCY_FEED_POLICY_COLUMNS =
  "user_id, office_id, status, premium_amount, product_line, logged_at, written_at, bound_at, issued_at, is_renewal, contact_method";

// contact_method arrives with migration 20261216000000; until it's applied the aggregate load drops it
// and retries instead of leaving Agency MTD / Weekly Rank empty.
const withoutContactColumn = (cols: string) => cols.split(",").map((c) => c.trim()).filter((c) => c !== "contact_method").join(", ");

/** Same fallback chain as the tab gates in app/dashboard/page.tsx (canViewAgencyMtd etc.). */
export function agencyFeedScope(role: string | null | undefined, permissions: RolePermissions): AgencyFeedScope {
  if (!role || role === "bookkeeper") return null;
  if (isManagerLevelRole(role)) return "full";
  const dash = permissions?.view_agency_dash ?? false;
  const granted = (permissions?.view_agency_mtd ?? dash) || (permissions?.view_weekly_rank ?? dash) || (permissions?.view_life_module ?? dash);
  return granted ? "aggregate" : null;
}

// Manager-level extras: the row id and E2EE client identifier the Life Module's pending pipeline renders
// and acts on (status buttons re-read the row itself). Never the search trigrams, notes or logged_by.
export const AGENCY_FEED_FULL_POLICY_COLUMNS =
  `${AGENCY_FEED_POLICY_COLUMNS}, id, client_identifier_hash, client_identifier_ciphertext, client_identifier_iv`;

export function agencyFeedColumns(scope: Exclude<AgencyFeedScope, null>): { activities: string; policies: string } {
  return scope === "full"
    ? { activities: AGENCY_FEED_ACTIVITY_COLUMNS, policies: AGENCY_FEED_FULL_POLICY_COLUMNS }
    : { activities: AGENCY_FEED_ACTIVITY_COLUMNS, policies: AGENCY_FEED_POLICY_COLUMNS };
}

/**
 * Activities span the previous + target month (MTD / Weekly Rank); policies span the target year and,
 * in January, last December too - the previous-month, previous-week and rolling-30-day figures all
 * reach back across the year boundary. Every consumer buckets YTD by an explicit year check.
 */
export function agencyFeedWindow(targetMonthStr?: string, now: Date = new Date()) {
  const target = targetMonthStr ? new Date(`${targetMonthStr}-02T00:00:00`) : now;
  return {
    activitiesFrom: new Date(target.getFullYear(), target.getMonth() - 1, 1),
    policiesFrom: new Date(target.getFullYear(), Math.min(0, target.getMonth() - 1), 1),
    to: new Date(target.getFullYear(), target.getMonth() + 1, 0, 23, 59, 59),
  };
}

type FeedClient = { from: (table: string) => any };
type FeedResult = { data: any[] | null; error: any };

/** null (no query issued) when the viewer has no agency-feed tab. */
export async function loadAgencyFeed(
  client: FeedClient,
  agencyId: string,
  scope: AgencyFeedScope,
  targetMonthStr?: string,
): Promise<{ activities: FeedResult; policies: FeedResult } | null> {
  if (!scope || !agencyId) return null;
  const columns = agencyFeedColumns(scope);
  const w = agencyFeedWindow(targetMonthStr);
  const [activities, policies] = await Promise.all([
    loadWithRetry<any[]>(() => client.from("activities").select(columns.activities)
      .eq("agency_id", agencyId)
      .gte("logged_at", w.activitiesFrom.toISOString())
      .lte("logged_at", w.to.toISOString())
      .limit(100000)),
    loadWithRetry<any[]>(() => client.from("policies").select(columns.policies)
      .eq("agency_id", agencyId)
      .gte("logged_at", w.policiesFrom.toISOString())
      .lte("logged_at", w.to.toISOString())
      .limit(100000))
      .then((res) => (isMissingContactMethodColumn(res.error)
        ? loadWithRetry<any[]>(() => client.from("policies").select(withoutContactColumn(columns.policies))
          .eq("agency_id", agencyId)
          .gte("logged_at", w.policiesFrom.toISOString())
          .lte("logged_at", w.to.toISOString())
          .limit(100000))
        : res)),
  ]);
  return { activities, policies };
}
