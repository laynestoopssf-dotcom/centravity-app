// Annual Business Plan: types, normalizers, the year-resolution / clone-fallback rule, the multi-office
// roll-up, and the dashboard-banner decision.
//
// DB shape: public.annual_business_plans (supabase/migrations/20261102000000_add_annual_business_plans.sql) -
// one row per (agency, office, plan_year). Pure module (no Supabase import) so the rules are trivially
// testable and usable from anywhere.

import { normalizeAec2Config, type Aec2Config } from "./aec2Math";

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// ----------------------------------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------------------------------

export interface PifBreakdown {
  auto: number;
  fire: number;
  life: number;
}

/** Annual premium goal ($) per line - the same five lines the onboarding wizard's Goals step covers. */
export interface PremiumGoals {
  auto: number;
  fire: number;
  life: number;
  health: number;
  commercial: number;
}
export const EMPTY_PREMIUM_GOALS: PremiumGoals = { auto: 0, fire: 0, life: 0, health: 0, commercial: 0 };

/** Onboarding "Annual Production Targets": total premium ($) + apps per line. */
export interface AnnualProductionTargets {
  premium: number;
  life_apps: number;
  auto_apps: number;
  fire_apps: number;
  commercial_apps: number;
  health_apps: number;
}

export interface FourLines {
  auto: number;
  fire: number;
  life: number;
  health: number;
}

/** Onboarding "Base Compensation (%)" + book size ($). */
export interface CommissionAndBook {
  base_rates: FourLines;
  book_size: FourLines;
}

/** Onboarding "Prior Year PIF", last month's lapse %, YTD lapse/cancel rates. */
export interface LapseCancelRates {
  prior_pif: FourLines;
  last_month: { auto: number; fire: number; life: number };
  ytd: { auto: number; fire: number; life: number; global: number };
}

export interface MinMax {
  min: number;
  max: number;
}

/** Additional Earned Comp (AEC) settings: base rate % + Auto/Fire gain limits + FS commission limits ($). */
export interface AecTargets {
  base_rate: number;
  auto_gain: MinMax;
  fire_gain: MinMax;
  fs_comm: MinMax;
}

export interface AnnualBusinessPlan {
  id?: string;
  agency_id: string;
  office_id: string;
  plan_year: number;
  baseline_pif: PifBreakdown;
  gain_targets: PifBreakdown;
  /** profiles.id -> Monthly App Target (bound apps per month). */
  producer_targets: Record<string, number>;
  premium_goals: PremiumGoals;
  revenue_goal: number;
  annual_production_targets: AnnualProductionTargets;
  commission_and_book: CommissionAndBook;
  lapse_cancel_rates: LapseCancelRates;
  /** Base AEC Rate for every year; the 3-bucket limits apply to plan_year <= 2026 only. */
  aec_targets: AecTargets;
  /** AEC 2.0 benchmarks, used for plan_year >= 2027 (AEC2_START_YEAR). */
  aec_v2_config: Aec2Config;
  /** false = draft (or edited since the last push); true = pushed to the live scoreboard. */
  is_deployed: boolean;
  deployed_at: string | null;
}

// ----------------------------------------------------------------------------------------------------
// Normalizers (raw jsonb / office row -> fully-populated typed sections)
// ----------------------------------------------------------------------------------------------------

const toPif = (raw: unknown): PifBreakdown => {
  const o = obj(raw);
  return { auto: num(o.auto), fire: num(o.fire), life: num(o.life) };
};
const toPremiumGoals = (raw: unknown): PremiumGoals => {
  const o = obj(raw);
  return { auto: num(o.auto), fire: num(o.fire), life: num(o.life), health: num(o.health), commercial: num(o.commercial) };
};
const toFourLines = (raw: unknown): FourLines => {
  const o = obj(raw);
  return { auto: num(o.auto), fire: num(o.fire), life: num(o.life), health: num(o.health) };
};
const toMinMax = (raw: unknown, defaultMax: number): MinMax => {
  const o = obj(raw);
  return { min: num(o.min), max: o.max === undefined || o.max === null ? defaultMax : num(o.max) };
};

// Settings -> Office Locations' defaults for the "no cap configured" case.
export const DEFAULT_GAIN_MAX = 100;
export const DEFAULT_FS_COMM_MAX = 10000;

export function normalizeProductionTargets(raw: unknown): AnnualProductionTargets {
  const o = obj(raw);
  return {
    premium: num(o.premium),
    life_apps: num(o.life_apps),
    auto_apps: num(o.auto_apps),
    fire_apps: num(o.fire_apps),
    commercial_apps: num(o.commercial_apps),
    health_apps: num(o.health_apps),
  };
}
export function normalizeCommissionAndBook(raw: unknown): CommissionAndBook {
  const o = obj(raw);
  return { base_rates: toFourLines(o.base_rates), book_size: toFourLines(o.book_size) };
}
export function normalizeLapseCancelRates(raw: unknown): LapseCancelRates {
  const o = obj(raw);
  const lm = obj(o.last_month);
  const ytd = obj(o.ytd);
  return {
    prior_pif: toFourLines(o.prior_pif),
    last_month: { auto: num(lm.auto), fire: num(lm.fire), life: num(lm.life) },
    ytd: { auto: num(ytd.auto), fire: num(ytd.fire), life: num(ytd.life), global: num(ytd.global) },
  };
}
export function normalizeAecTargets(raw: unknown): AecTargets {
  const o = obj(raw);
  return {
    base_rate: num(o.base_rate),
    auto_gain: toMinMax(o.auto_gain, DEFAULT_GAIN_MAX),
    fire_gain: toMinMax(o.fire_gain, DEFAULT_GAIN_MAX),
    fs_comm: toMinMax(o.fs_comm, DEFAULT_FS_COMM_MAX),
  };
}

/** Coerces a raw DB row (jsonb columns may be null/odd) into a fully-populated plan. */
export function normalizeAnnualPlan(row: Record<string, unknown>): AnnualBusinessPlan {
  const targetsRaw = obj(row.producer_targets);
  const producer_targets: Record<string, number> = {};
  Object.entries(targetsRaw).forEach(([id, v]) => {
    const n = num(v);
    if (n > 0) producer_targets[id] = n;
  });
  return {
    id: row.id as string | undefined,
    agency_id: String(row.agency_id),
    office_id: String(row.office_id),
    plan_year: num(row.plan_year),
    baseline_pif: toPif(row.baseline_pif),
    gain_targets: toPif(row.gain_targets),
    producer_targets,
    premium_goals: toPremiumGoals(row.premium_goals),
    revenue_goal: Math.max(0, num(row.revenue_goal)),
    annual_production_targets: normalizeProductionTargets(row.annual_production_targets),
    commission_and_book: normalizeCommissionAndBook(row.commission_and_book),
    lapse_cancel_rates: normalizeLapseCancelRates(row.lapse_cancel_rates),
    aec_targets: normalizeAecTargets(row.aec_targets),
    aec_v2_config: normalizeAec2Config(row.aec_v2_config),
    is_deployed: row.is_deployed === true,
    deployed_at: (row.deployed_at as string | null | undefined) ?? null,
  };
}

/**
 * The office's CURRENT live values, shaped as plan sections - what the editor starts from when there is no
 * earlier plan to clone (and what a Push to Live would overwrite).
 */
export function officeToPlanSections(office: Record<string, unknown> | null | undefined): Pick<
  AnnualBusinessPlan,
  "annual_production_targets" | "commission_and_book" | "lapse_cancel_rates" | "aec_targets" | "aec_v2_config"
> {
  const o = office || {};
  return {
    annual_production_targets: {
      premium: num(o.annual_target_premium),
      life_apps: num(o.annual_target_life_apps),
      auto_apps: num(o.annual_target_auto_apps),
      fire_apps: num(o.annual_target_fire_apps),
      commercial_apps: num(o.annual_target_commercial_apps),
      health_apps: num(o.annual_target_health_apps),
    },
    commission_and_book: {
      base_rates: { auto: num(o.base_comm_auto), fire: num(o.base_comm_fire), life: num(o.base_comm_life), health: num(o.base_comm_health) },
      book_size: { auto: num(o.book_size_auto), fire: num(o.book_size_fire), life: num(o.book_size_life), health: num(o.book_size_health) },
    },
    lapse_cancel_rates: {
      prior_pif: { auto: num(o.prior_pif_auto), fire: num(o.prior_pif_fire), life: num(o.prior_pif_life), health: num(o.prior_pif_health) },
      last_month: { auto: num(o.prev_month_lapse_auto), fire: num(o.prev_month_lapse_fire), life: num(o.prev_month_lapse_life) },
      ytd: { auto: num(o.ytd_lapse_cancel_auto), fire: num(o.ytd_lapse_cancel_fire), life: num(o.ytd_lapse_cancel_life), global: num(o.ytd_lapse_cancel_rate) },
    },
    aec_targets: {
      base_rate: num(o.current_vc_rate),
      auto_gain: { min: num(o.vc_min_auto_gain), max: o.vc_max_auto_gain == null ? DEFAULT_GAIN_MAX : num(o.vc_max_auto_gain) },
      fire_gain: { min: num(o.vc_min_fire_gain), max: o.vc_max_fire_gain == null ? DEFAULT_GAIN_MAX : num(o.vc_max_fire_gain) },
      fs_comm: { min: num(o.vc_min_fs_comm), max: o.vc_max_fs_comm == null ? DEFAULT_FS_COMM_MAX : num(o.vc_max_fs_comm) },
    },
    aec_v2_config: normalizeAec2Config(o.aec_v2_config),
  };
}

// ----------------------------------------------------------------------------------------------------
// Year resolution (one office's plans)
// ----------------------------------------------------------------------------------------------------

/**
 * - "exact":  a row exists for the viewed year (the finalized plan). Always preferred.
 * - "cloned": no row for the viewed year, so the most recent EARLIER year's row is used instead.
 * - "none":   no row for the viewed year and nothing earlier to clone - callers keep their legacy defaults.
 */
export type AnnualPlanSource = "exact" | "cloned" | "none";

export interface ResolvedAnnualPlan {
  viewYear: number;
  plan: AnnualBusinessPlan | null;
  source: AnnualPlanSource;
  /** plan_year of the row actually being used (== viewYear when exact, earlier when cloned). */
  sourceYear: number | null;
}

/**
 * Pass ONE office's plans. Strict year match first; otherwise the most recent earlier year. A LATER year's
 * plan is never used.
 */
export function resolveAnnualPlan(plans: AnnualBusinessPlan[], viewYear: number): ResolvedAnnualPlan {
  const exact = plans.find((p) => p.plan_year === viewYear);
  if (exact) return { viewYear, plan: exact, source: "exact", sourceYear: exact.plan_year };

  const earlier = plans.filter((p) => p.plan_year < viewYear).sort((a, b) => b.plan_year - a.plan_year)[0];
  if (earlier) return { viewYear, plan: earlier, source: "cloned", sourceYear: earlier.plan_year };

  return { viewYear, plan: null, source: "none", sourceYear: null };
}

/** Resolve a single office out of the agency-wide plan list. */
export const resolveOfficePlan = (plans: AnnualBusinessPlan[], officeId: string, viewYear: number): ResolvedAnnualPlan =>
  resolveAnnualPlan(plans.filter((p) => p.office_id === officeId), viewYear);

// ----------------------------------------------------------------------------------------------------
// Multi-office roll-up (what the Enterprise-wide Executive Cockpit reads)
// ----------------------------------------------------------------------------------------------------

export interface AggregatedAnnualPlan {
  viewYear: number;
  /** At least one office has a plan (exact or cloned) for this view. */
  hasPlan: boolean;
  /** At least one office is running on a clone of an earlier year. */
  anyCloned: boolean;
  /** Earlier years being cloned (distinct, ascending). */
  clonedFromYears: number[];
  /** PIF baseline summed across offices: the plan's where one exists, else that office's legacy prior_pif_*. */
  baseline_pif: PifBreakdown;
  gain_targets: PifBreakdown;
  premium_goals: PremiumGoals;
  revenue_goal: number;
  /** Sum of every producer's Monthly App Target across the offices' plans. */
  monthlyAppTotal: number;
}

export function aggregateAnnualPlans(
  plans: AnnualBusinessPlan[],
  offices: Array<Record<string, unknown>>,
  viewYear: number
): AggregatedAnnualPlan {
  const out: AggregatedAnnualPlan = {
    viewYear,
    hasPlan: false,
    anyCloned: false,
    clonedFromYears: [],
    baseline_pif: { auto: 0, fire: 0, life: 0 },
    gain_targets: { auto: 0, fire: 0, life: 0 },
    premium_goals: { ...EMPTY_PREMIUM_GOALS },
    revenue_goal: 0,
    monthlyAppTotal: 0,
  };
  const cloned = new Set<number>();
  offices.forEach((office) => {
    const r = resolveOfficePlan(plans, String(office.id), viewYear);
    if (!r.plan) {
      // No plan for this office at all: keep its legacy onboarding PIF.
      out.baseline_pif.auto += num(office.prior_pif_auto);
      out.baseline_pif.fire += num(office.prior_pif_fire);
      out.baseline_pif.life += num(office.prior_pif_life);
      return;
    }
    out.hasPlan = true;
    if (r.source === "cloned" && r.sourceYear != null) {
      out.anyCloned = true;
      cloned.add(r.sourceYear);
    }
    const p = r.plan;
    (["auto", "fire", "life"] as const).forEach((k) => {
      out.baseline_pif[k] += p.baseline_pif[k];
      out.gain_targets[k] += p.gain_targets[k];
    });
    (Object.keys(out.premium_goals) as (keyof PremiumGoals)[]).forEach((k) => {
      out.premium_goals[k] += p.premium_goals[k];
    });
    out.revenue_goal += p.revenue_goal;
    out.monthlyAppTotal += Object.values(p.producer_targets).reduce((s, v) => s + v, 0);
  });
  out.clonedFromYears = Array.from(cloned).sort((a, b) => a - b);
  return out;
}

// ----------------------------------------------------------------------------------------------------
// Dashboard banner decision (owners/admins only - the role gate itself lives in AnnualPlanBanner)
// ----------------------------------------------------------------------------------------------------

export type PlanReminder = { kind: "finalize" | "deploy"; year: number } | null;

/**
 * - "finalize": some office has earlier-year plans but NO row for the current year, so the dashboard is
 *   running on cloned targets. Takes priority - a plan that doesn't exist can't be deployed.
 * - "deploy":   it is Jan 1 or later of the current year AND a current-year row exists with is_deployed = false
 *   (saved but never pushed - or edited since the last push, since saving resets the flag).
 * - null:       nothing to nag about.
 */
export function getPlanReminder(plans: AnnualBusinessPlan[], now: Date = new Date()): PlanReminder {
  const year = now.getFullYear();

  const officeIds = new Set(plans.map((p) => p.office_id));
  for (const officeId of officeIds) {
    const mine = plans.filter((p) => p.office_id === officeId);
    if (!mine.some((p) => p.plan_year === year) && mine.some((p) => p.plan_year < year)) {
      return { kind: "finalize", year };
    }
  }

  const jan1 = new Date(year, 0, 1);
  if (now >= jan1 && plans.some((p) => p.plan_year === year && !p.is_deployed)) {
    return { kind: "deploy", year };
  }
  return null;
}

/** Window event the editor fires after a save/deploy so the banner re-checks without a reload. */
export const ANNUAL_PLAN_SAVED_EVENT = "centravity:annual-plan-saved";

// ----------------------------------------------------------------------------------------------------
// Editor year selector
// ----------------------------------------------------------------------------------------------------

/**
 * Which year the Annual Plan editor opens on. From November on the owner is planning the NEXT year, so
 * Nov (JS month 10) and Dec (11) default to current year + 1; every other month defaults to the current year.
 */
export function getDefaultPlanYear(now: Date = new Date()): number {
  return now.getMonth() >= 10 ? now.getFullYear() + 1 : now.getFullYear();
}

/** Calendar year of `now` in the agency's IANA timezone; the browser's local year if it's unset or invalid. */
export function calendarYearInTimeZone(timeZone?: string | null, now: Date = new Date()): number {
  const zone = typeof timeZone === "string" ? timeZone.trim() : "";
  if (zone) {
    try {
      const year = Number(new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric" }).format(now));
      if (Number.isInteger(year)) return year;
    } catch {
      // RangeError for an unknown zone - fall through to local time.
    }
  }
  return now.getFullYear();
}

export type PlanPushLock =
  | { locked: false }
  | { locked: true; reason: "future" | "archived"; buttonLabel: string; helper: string; error: string };

/**
 * "Push to Live" only exists for the current calendar year: a future plan would overwrite the team's active
 * year-end targets early, and an archived plan would roll the live scoreboard back. Saving is never locked.
 */
export function getPlanPushLock(planYear: number, currentYear: number): PlanPushLock {
  if (planYear > currentYear) {
    return {
      locked: true,
      reason: "future",
      buttonLabel: `🔒 Push to Live Unlocks Jan 1, ${planYear}`,
      helper: `Save your ${planYear} plan anytime—pushing live unlocks on January 1, ${planYear} so your team's active ${currentYear} year-end goals stay protected.`,
      error: `The ${planYear} plan can't be pushed live until January 1, ${planYear}. Save it as a draft for now - your team's active ${currentYear} goals stay protected.`,
    };
  }
  if (planYear < currentYear) {
    return {
      locked: true,
      reason: "archived",
      buttonLabel: `🔒 Archived ${planYear} Plan`,
      helper: `Historical plans are preserved for Executive Cockpit comparison and can't overwrite the ${currentYear} live scoreboard.`,
      error: `The ${planYear} plan is archived. Historical plans are preserved for Executive Cockpit comparison and can't overwrite the ${currentYear} live scoreboard.`,
    };
  }
  return { locked: false };
}

/**
 * Year dropdown options = [last year, this year, next year] UNION every plan_year that exists in the
 * database for the agency, ascending. The dynamic three roll forward on their own; the union means an
 * old plan (any age) never drops out of the list.
 */
export function getPlanYearOptions(savedYears: Iterable<number> = [], now: Date = new Date()): number[] {
  const y = now.getFullYear();
  const set = new Set<number>([y - 1, y, y + 1]);
  for (const s of savedYears) if (Number.isFinite(s)) set.add(s);
  return Array.from(set).sort((a, b) => a - b);
}
