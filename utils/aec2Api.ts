import { supabase } from "./supabase";
import type { Aec2PolicyRow, IpsOfficeTotals } from "./aec2Math";
import { summarizeLifeCredits } from "./lifeCreditsMath";

// Reads behind the AEC 2.0 scorecard and Life credits. Each degrades instead of throwing when a migration
// hasn't been applied yet: billing_frequency (20261201000000) or ips_office_new_money_totals (20261201010000).

const isMissingColumn = (e: { code?: string } | null | undefined) => e?.code === "42703" || e?.code === "PGRST204";
const isMissingFunction = (e: { code?: string } | null | undefined) => e?.code === "42883" || e?.code === "PGRST202";

export const DASHBOARD_POLICY_COLUMNS = "id, user_id, office_id, status, premium_amount, payment_cycle, product_line, logged_at, written_at, bound_at";
const LIFE_BILLING_COLUMNS = "billing_frequency, issued_at";

const localIsoDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Policies logged since `sinceIso`, with Life billing columns when the database has them. */
export async function fetchDashboardPolicies(agencyId: string, sinceIso: string, limit = 20000) {
  const run = (columns: string) =>
    supabase.from("policies").select(columns).eq("agency_id", agencyId).gte("logged_at", sinceIso).limit(limit);
  const res = await run(`${DASHBOARD_POLICY_COLUMNS}, ${LIFE_BILLING_COLUMNS}`);
  if (res.error && isMissingColumn(res.error)) return run(DASHBOARD_POLICY_COLUMNS);
  return res;
}

/**
 * Issued policies with issued_at on/after Jan 1 of year - 1: last year's issues carry Life credit into `year`,
 * and this year's may have been logged before Jan 1. Product-line filtering happens client-side (custom lines).
 */
export async function fetchLifeCreditPolicies(agencyId: string, year: number, limit = 20000): Promise<Aec2PolicyRow[]> {
  const { data, error } = await supabase
    .from("policies")
    .select(`${DASHBOARD_POLICY_COLUMNS}, ${LIFE_BILLING_COLUMNS}`)
    .eq("agency_id", agencyId)
    .eq("status", "issued")
    .gte("issued_at", new Date(year - 1, 0, 1).toISOString())
    .limit(limit);
  if (error) {
    if (!isMissingColumn(error)) console.error("[aec2] issued Life policies fetch failed", error);
    return [];
  }
  return (data || []) as unknown as Aec2PolicyRow[];
}

/** office_id ('' for accounts with no office) -> IPS New Money aggregates. Owners/admins only; {} otherwise. */
export async function fetchIpsOfficeTotals(year: number, asOf: Date = new Date()): Promise<Record<string, IpsOfficeTotals>> {
  const { data, error } = await supabase.rpc("ips_office_new_money_totals", { p_year: year, p_as_of: localIsoDate(asOf) });
  if (error) {
    if (!isMissingFunction(error)) console.error("[aec2] IPS totals fetch failed", error);
    return {};
  }
  const out: Record<string, IpsOfficeTotals> = {};
  for (const r of (data || []) as { office_id: string | null; ytd_new_money: number | string; full_year_projected: number | string }[]) {
    out[r.office_id || ""] = { ytd: Number(r.ytd_new_money) || 0, fullYearProjected: Number(r.full_year_projected) || 0 };
  }
  return out;
}

/** Tracked Life carryover into `year` for one office: the "auto-tracked spillover" shown under the manual adjustment. */
export async function fetchTrackedLifeCarryover(
  agencyId: string,
  officeId: string,
  year: number,
  isLife: (productLine: string) => boolean,
  soleOffice: boolean
): Promise<number | null> {
  const { data, error } = await supabase
    .from("policies")
    .select("id, office_id, status, product_line, premium_amount, payment_cycle, billing_frequency, issued_at")
    .eq("agency_id", agencyId)
    .eq("status", "issued")
    .gte("issued_at", new Date(year - 1, 0, 1).toISOString())
    .lt("issued_at", new Date(year, 0, 1).toISOString())
    .limit(20000);
  if (error) {
    if (!isMissingColumn(error)) console.error("[aec2] tracked carryover fetch failed", error);
    return null;
  }
  const rows = ((data || []) as unknown as Aec2PolicyRow[]).filter((p) => p.office_id === officeId || (soleOffice && !p.office_id));
  return summarizeLifeCredits({ policies: rows, year, asOfMonth: 1, isLife }).carryoverIntoYear;
}
