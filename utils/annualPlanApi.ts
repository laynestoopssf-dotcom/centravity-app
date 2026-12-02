import { supabase } from "./supabase";
import {
  calendarYearInTimeZone,
  getPlanPushLock,
  normalizeAnnualPlan,
  type AecTargets,
  type AnnualBusinessPlan,
  type AnnualProductionTargets,
  type CommissionAndBook,
  type LapseCancelRates,
  type PifBreakdown,
  type PremiumGoals,
} from "./annualPlan";
import { isAec2Year, type Aec2Config } from "./aec2Math";
import {
  DAILY_WEEKLY_GOAL_FIELDS,
  deriveProducerGoals,
  resolveGoalFieldsToSave,
  sanitizeProductionDays,
  type PriorYearCounts,
  type ProducerConversionStats,
} from "./goalMath";

// Supabase/PostgREST error codes meaning "the annual_business_plans table isn't there yet" (migration
// 20261102000000 not applied). Treated as "no plans" so every caller degrades to its legacy behavior
// instead of erroring.
const MISSING_TABLE_CODES = new Set(["42P01", "PGRST205"]);

export async function fetchAnnualPlans(agencyId: string): Promise<AnnualBusinessPlan[]> {
  const { data, error } = await supabase.from("annual_business_plans").select("*").eq("agency_id", agencyId);
  if (error) {
    if (!MISSING_TABLE_CODES.has((error as { code?: string }).code || "")) {
      console.error("[annualPlan] fetch failed", error);
    }
    return [];
  }
  return (data || []).map((r) => normalizeAnnualPlan(r as Record<string, unknown>));
}

export interface SaveAnnualPlanInput {
  agencyId: string;
  officeId: string;
  planYear: number;
  baselinePif: PifBreakdown;
  gainTargets: PifBreakdown;
  producerTargets: Record<string, number>;
  premiumGoals: PremiumGoals;
  revenueGoal: number;
  annualProductionTargets: AnnualProductionTargets;
  commissionAndBook: CommissionAndBook;
  lapseCancelRates: LapseCancelRates;
  aecTargets: AecTargets;
  /** Written only for plan_year >= 2027, so 2026 plans keep saving before migration 20261201010000. */
  aecV2Config?: Aec2Config;
}

/**
 * Upserts the (agency, office, year) row. Throws on failure so the editor can surface the message.
 * Always writes is_deployed = false: saving only edits the DRAFT - nothing goes live until
 * deployAnnualPlan() ("Push to Live"), and an edit after a push re-arms the reminder banner.
 */
export async function saveAnnualPlan(input: SaveAnnualPlanInput): Promise<AnnualBusinessPlan> {
  const { data, error } = await supabase
    .from("annual_business_plans")
    .upsert(
      {
        agency_id: input.agencyId,
        office_id: input.officeId,
        plan_year: input.planYear,
        baseline_pif: input.baselinePif,
        gain_targets: input.gainTargets,
        producer_targets: input.producerTargets,
        premium_goals: input.premiumGoals,
        revenue_goal: input.revenueGoal,
        annual_production_targets: input.annualProductionTargets,
        commission_and_book: input.commissionAndBook,
        lapse_cancel_rates: input.lapseCancelRates,
        aec_targets: input.aecTargets,
        ...(isAec2Year(input.planYear) && input.aecV2Config ? { aec_v2_config: input.aecV2Config } : {}),
        is_deployed: false,
        deployed_at: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "agency_id,office_id,plan_year" }
    )
    .select("*")
    .single();
  if (error) {
    if (MISSING_TABLE_CODES.has((error as { code?: string }).code || "")) {
      throw new Error("The annual_business_plans table doesn't exist yet - run migration 20261102000000_add_annual_business_plans.sql in Supabase.");
    }
    if (isAec2Year(input.planYear) && ["42703", "PGRST204"].includes((error as { code?: string }).code || "")) {
      throw new Error("AEC 2.0 plans need migration 20261201010000_add_aec_v2_and_life_pif.sql - run it in Supabase, then save again.");
    }
    throw error;
  }
  return normalizeAnnualPlan(data as Record<string, unknown>);
}

export interface DeployResult {
  plan_id: string;
  plan_year: number;
  office_id: string;
  producers_updated: number;
  /** Profiles whose monthly_target_bound was written. Absent if the DB still has the pre-producer_ids function. */
  producer_ids?: string[];
  office_columns_updated: string[];
}

/**
 * "Push to Live": calls the deploy_annual_business_plan Postgres function, which in ONE transaction updates
 * profiles.monthly_target_bound for the plan's producers, the plan office's live targets, and sets
 * is_deployed = true. Authorization is enforced inside the function (auth.uid() must be able to manage
 * this agency's plans). Only the current calendar year (agency timezone) can be pushed - see getPlanPushLock;
 * a future or archived plan_year throws before the RPC is called.
 */
export async function deployAnnualPlan(
  planId: string,
  planYear: number,
  options: { timeZone?: string | null; currentYear?: number } = {}
): Promise<DeployResult> {
  const currentYear = options.currentYear ?? calendarYearInTimeZone(options.timeZone);
  const lock = getPlanPushLock(planYear, currentYear);
  if (lock.locked) throw new Error(lock.error);
  const { data, error } = await supabase.rpc("deploy_annual_business_plan", { p_plan_id: planId });
  if (error) {
    if ((error as { code?: string }).code === "PGRST202" || (error as { code?: string }).code === "42883") {
      throw new Error("The deploy_annual_business_plan function doesn't exist yet - run migration 20261102000000_add_annual_business_plans.sql in Supabase.");
    }
    throw error;
  }
  return data as DeployResult;
}

const SMART_MATH_COLUMNS = ["id", "first_name", "last_name", "role", "close_rate", "is_manual_goals", "monthly_target_bound", ...DAILY_WEEKLY_GOAL_FIELDS].join(", ");

export interface SmartMathSyncResult {
  /** Smart Math producers whose daily/weekly columns were rewritten. */
  updated: number;
  /** Smart Math producers whose stored goals already matched the new derivation. */
  unchanged: number;
  /** Manual Override (or service-role) producers - left exactly as typed. */
  skipped: number;
  /** "First Last: message" per producer whose write failed. */
  failures: string[];
}

/**
 * After Push to Live: re-derive and persist the daily/weekly touch/quote/app goals for every producer whose
 * Monthly App Target the deploy just changed - the same deriveProducerGoals + resolveGoalFieldsToSave rule
 * Settings -> Team Management and the Adjust Goals modal save with, so Smart Math producers never sit on
 * goals computed from their old monthly target. Profiles are re-read from the DB (they were just written
 * server-side); service-role members and is_manual_goals = true producers are never touched.
 */
export async function syncSmartMathGoals(input: {
  producerIds: string[];
  agencySettings: { production_days_per_week?: unknown; global_close_rate?: number | string | null } | null | undefined;
  /** conversionMetricsData.memberRates from the dashboard page - the YTD stats Team Management derives from. */
  memberStats?: Record<string, ProducerConversionStats | undefined> | null;
}): Promise<SmartMathSyncResult> {
  const result: SmartMathSyncResult = { updated: 0, unchanged: 0, skipped: 0, failures: [] };
  if (input.producerIds.length === 0) return result;

  const { data, error } = await supabase.from("profiles").select(SMART_MATH_COLUMNS).in("id", input.producerIds);
  if (error) throw error;

  const productionDays = sanitizeProductionDays(input.agencySettings?.production_days_per_week);
  await Promise.all(
    ((data || []) as unknown as Record<string, any>[]).map(async (m) => {
      if (m.role === "service" || m.is_manual_goals) {
        result.skipped++;
        return;
      }
      const derived = deriveProducerGoals({
        monthlyAppTarget: Number(m.monthly_target_bound) || 0,
        manualCloseRatePct: m.close_rate,
        stats: input.memberStats?.[m.id],
        agencyCloseRatePct: input.agencySettings?.global_close_rate,
        productionDays,
      });
      const fields = resolveGoalFieldsToSave(m, derived);
      if (DAILY_WEEKLY_GOAL_FIELDS.every((f) => Number(m[f]) === fields[f])) {
        result.unchanged++;
        return;
      }
      const { error: updateError } = await supabase.from("profiles").update(fields).eq("id", m.id);
      if (updateError) {
        result.failures.push(`${`${m.first_name || ""} ${m.last_name || ""}`.trim() || m.id}: ${updateError.message}`);
      } else {
        result.updated++;
      }
    })
  );
  return result;
}

/**
 * RAW prior-year funnel counts for one producer (or the whole agency when userId is omitted), straight
 * from the activity/policy tables - head-only COUNT queries, so no rows are transferred however large
 * the year was.
 *   touches = activity_type 'touchpoint' (outbound calls + texts - what goalMath calls "calls")
 *   quotes  = activity_type 'quote' | 'complex_res'
 *   bound   = New-Business policies bound/issued in that calendar year (by bound_at)
 */
export async function fetchPriorYearCounts(agencyId: string, year: number, userId?: string): Promise<PriorYearCounts> {
  const start = new Date(year, 0, 1).toISOString();
  const end = new Date(year + 1, 0, 1).toISOString();

  let touchesQ = supabase
    .from("activities")
    .select("id", { count: "exact", head: true })
    .eq("agency_id", agencyId)
    .eq("activity_type", "touchpoint")
    .gte("logged_at", start)
    .lt("logged_at", end);
  let quotesQ = supabase
    .from("activities")
    .select("id", { count: "exact", head: true })
    .eq("agency_id", agencyId)
    .in("activity_type", ["quote", "complex_res"])
    .gte("logged_at", start)
    .lt("logged_at", end);
  let boundQ = supabase
    .from("policies")
    .select("id", { count: "exact", head: true })
    .eq("agency_id", agencyId)
    .in("status", ["bound", "issued"])
    .or("is_renewal.is.null,is_renewal.eq.false")
    .gte("bound_at", start)
    .lt("bound_at", end);

  if (userId) {
    touchesQ = touchesQ.eq("user_id", userId);
    quotesQ = quotesQ.eq("user_id", userId);
    boundQ = boundQ.eq("user_id", userId);
  }

  const [t, q, b] = await Promise.all([touchesQ, quotesQ, boundQ]);
  const firstError = t.error || q.error || b.error;
  if (firstError) throw firstError;
  return { touches: t.count || 0, quotes: q.count || 0, bound: b.count || 0 };
}
