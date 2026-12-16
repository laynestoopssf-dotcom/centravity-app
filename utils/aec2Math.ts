// =============================================================================
// AEC 2.0 (Additional Earned Comp, plan/calendar years 2027+) - pure, no I/O.
// -----------------------------------------------------------------------------
// 8 earning rows + 1 qualifier gate, each configured per office in offices.aec_v2_config (and per plan in
// annual_business_plans.aec_v2_config). Shape and normalization mirror public.aec_v2_default_config() /
// public.aec_v2_normalize_config() in supabase/migrations/20261201010000_add_aec_v2_and_life_pif.sql.
//
// Each earning row is a straight line from Min to Max:
//   min or max unset, or max <= min   -> earns 0 ('unset')
//   actual <= min                     -> 0
//   actual >= max                     -> available_rate
//   otherwise                         -> (actual - min) / (max - min) * available_rate
// Target is only a visual tick on the Net Gain rows. Min/Target may be negative (a shrinking book).
//
// FS P&C Production gate: unlocked when its Min is unset or YTD Auto + Fire + Commercial apps >= Min. While
// locked, the 4 Life/IPS rows earn 0 but still report the rate they'd earn (previewRate). Year-End Pace checks
// the gate against projected year-end P&C apps.
// Total = min(sum of rows, max_rate_cap), separately for Earned YTD and Year-End Pace.
//
// The legacy 2026 3-bucket AEC (vc_min_* / vc_max_*) stays live through Dec 31, 2026: see isAec2Year.
// =============================================================================

import { summarizeLifeCredits, type LifeCreditPolicyRow, type LifeCreditSummary } from "./lifeCreditsMath";
import { sumYtdBaselines } from "./ytdBaseline";

export const AEC2_START_YEAR = 2027;

export function isAec2Year(year: number): boolean {
  return year >= AEC2_START_YEAR;
}

export const AEC2_DEFAULT_MAX_RATE_CAP = 4;

export const AEC2_ROW_KEYS = [
  "auto_net_gain",
  "auto_production",
  "fire_net_gain",
  "fire_production",
  "fs_pc_production",
  "life_pif_gain",
  "net_paid_life_policies",
  "life_premium_credits",
  "ips_new_money",
] as const;
export type Aec2RowKey = (typeof AEC2_ROW_KEYS)[number];
export type Aec2EarningRowKey = Exclude<Aec2RowKey, "fs_pc_production">;

export interface Aec2RowSpec {
  key: Aec2RowKey;
  label: string;
  /** What "actual" is measured from. */
  source: string;
  unit: "count" | "dollars";
  hasTarget: boolean;
  /** false only for the gate (Min only). */
  hasMax: boolean;
  /** null for the gate, which earns nothing itself. */
  defaultRate: number | null;
  allowNegative: boolean;
  /** Earns only while the FS P&C Production gate is unlocked. */
  gated: boolean;
}

export const AEC2_ROWS: readonly Aec2RowSpec[] = [
  { key: "auto_net_gain", label: "Auto Net Gain", source: "YTD Auto apps minus prior-year Auto PIF × YTD Auto lapse %", unit: "count", hasTarget: true, hasMax: true, defaultRate: 1.25, allowNegative: true, gated: false },
  { key: "auto_production", label: "Auto Production", source: "YTD Auto apps", unit: "count", hasTarget: false, hasMax: true, defaultRate: 0.75, allowNegative: false, gated: false },
  { key: "fire_net_gain", label: "Fire Net Gain", source: "YTD Fire apps minus prior-year Fire PIF × YTD Fire lapse %", unit: "count", hasTarget: true, hasMax: true, defaultRate: 1.25, allowNegative: true, gated: false },
  { key: "fire_production", label: "Fire Production", source: "YTD Fire apps", unit: "count", hasTarget: false, hasMax: true, defaultRate: 0.75, allowNegative: false, gated: false },
  { key: "fs_pc_production", label: "FS P&C Production (Qualifier Gate)", source: "YTD Auto + Fire + Commercial apps - unlocks the Life & IPS rows", unit: "count", hasTarget: false, hasMax: false, defaultRate: null, allowNegative: false, gated: false },
  { key: "life_pif_gain", label: "Life PIF Gain", source: "YTD Life apps minus prior-year Life PIF × YTD Life lapse %", unit: "count", hasTarget: false, hasMax: true, defaultRate: 0.5, allowNegative: true, gated: true },
  { key: "net_paid_life_policies", label: "Net Paid Life Policies", source: "Life policies issued YTD", unit: "count", hasTarget: false, hasMax: true, defaultRate: 0.5, allowNegative: false, gated: true },
  { key: "life_premium_credits", label: "Life Premium Credits", source: "Collected Life premium credits (incl. prior-year carryover)", unit: "dollars", hasTarget: false, hasMax: true, defaultRate: 1.0, allowNegative: false, gated: true },
  { key: "ips_new_money", label: "IPS New Money", source: "IPS lump sums + systematic drafts (YTD / projected full year)", unit: "dollars", hasTarget: false, hasMax: true, defaultRate: 0.5, allowNegative: false, gated: true },
];

export const AEC2_ROW_BY_KEY = Object.fromEntries(AEC2_ROWS.map((r) => [r.key, r])) as Record<Aec2RowKey, Aec2RowSpec>;
export const AEC2_EARNING_ROWS = AEC2_ROWS.filter((r) => r.key !== "fs_pc_production") as (Aec2RowSpec & { key: Aec2EarningRowKey })[];

export interface Aec2Benchmark {
  min: number | null;
  target?: number | null;
  max?: number | null;
  available_rate?: number;
}
export type Aec2Benchmarks = Record<Aec2RowKey, Aec2Benchmark>;

export interface Aec2Config {
  max_rate_cap: number;
  /** Manual Life credit carryover for business that predates billing_frequency tracking ($). */
  prior_year_life_credit_carryover: number;
  benchmarks: Aec2Benchmarks;
}

function defaultBenchmark(spec: Aec2RowSpec): Aec2Benchmark {
  const b: Aec2Benchmark = { min: null };
  if (spec.hasTarget) b.target = null;
  if (spec.hasMax) b.max = null;
  if (spec.defaultRate != null) b.available_rate = spec.defaultRate;
  return b;
}

export function defaultAec2Config(): Aec2Config {
  return {
    max_rate_cap: AEC2_DEFAULT_MAX_RATE_CAP,
    prior_year_life_credit_carryover: 0,
    benchmarks: Object.fromEntries(AEC2_ROWS.map((r) => [r.key, defaultBenchmark(r)])) as Aec2Benchmarks,
  };
}

const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Any stored value -> the exact config shape (blank thresholds stay null, never 0). */
export function normalizeAec2Config(raw: unknown): Aec2Config {
  const src = isObject(raw) ? raw : {};
  const rows = isObject(src.benchmarks) ? src.benchmarks : {};
  const cap = finite(src.max_rate_cap);
  const carry = finite(src.prior_year_life_credit_carryover);
  const benchmarks = {} as Aec2Benchmarks;
  for (const spec of AEC2_ROWS) {
    const row = isObject(rows[spec.key]) ? (rows[spec.key] as Record<string, unknown>) : {};
    const threshold = (v: unknown): number | null => {
      const n = finite(v);
      if (n == null) return null;
      return spec.unit === "count" ? Math.round(n) : n;
    };
    const b: Aec2Benchmark = { min: threshold(row.min) };
    if (spec.hasTarget) b.target = threshold(row.target);
    if (spec.hasMax) b.max = threshold(row.max);
    if (spec.defaultRate != null) {
      const rate = finite(row.available_rate);
      b.available_rate = rate != null && rate >= 0 ? rate : spec.defaultRate;
    }
    benchmarks[spec.key] = b;
  }
  return {
    max_rate_cap: cap != null && cap >= 0 ? cap : AEC2_DEFAULT_MAX_RATE_CAP,
    prior_year_life_credit_carryover: carry ?? 0,
    benchmarks,
  };
}

/** True once at least one earning row has both Min and Max. */
export function isAec2Configured(config: Aec2Config): boolean {
  return AEC2_EARNING_ROWS.some((r) => {
    const b = config.benchmarks[r.key];
    return b.min != null && b.max != null && b.max > b.min;
  });
}

/** Save-time validation. Returns a user-facing message, or null when valid. */
export function validateAec2Config(config: Aec2Config): string | null {
  if (!(config.max_rate_cap >= 0)) return "AEC 2.0 Max Total Rate Cap can't be negative.";
  for (const spec of AEC2_ROWS) {
    const b = config.benchmarks[spec.key];
    if (!spec.allowNegative && b.min != null && b.min < 0) return `AEC 2.0 ${spec.label}: Min can't be negative.`;
    if (spec.hasMax && b.max != null && !spec.allowNegative && b.max < 0) return `AEC 2.0 ${spec.label}: Max can't be negative.`;
    if (spec.hasMax && b.min != null && b.max != null && b.max <= b.min) return `AEC 2.0 ${spec.label}: Max must be greater than Min.`;
    if (spec.hasTarget && b.target != null && ((b.min != null && b.target < b.min) || (b.max != null && b.target > b.max))) {
      return `AEC 2.0 ${spec.label}: Target must sit between Min and Max.`;
    }
    if (b.available_rate != null && b.available_rate < 0) return `AEC 2.0 ${spec.label}: Available Rate can't be negative.`;
  }
  return null;
}

export type Aec2RowStatus = "unset" | "below_min" | "partial" | "maxed";

export function aec2LinearRate(actual: number, min: number | null | undefined, max: number | null | undefined, availableRate: number): { earned: number; status: Aec2RowStatus } {
  if (min == null || max == null || !(max > min)) return { earned: 0, status: "unset" };
  if (actual <= min) return { earned: 0, status: "below_min" };
  if (actual >= max) return { earned: availableRate, status: "maxed" };
  return { earned: ((actual - min) / (max - min)) * availableRate, status: "partial" };
}

export type Aec2Metrics = Record<Aec2RowKey, number>;

export interface Aec2RowEval {
  key: Aec2EarningRowKey;
  actual: number;
  earned: number;
  status: Aec2RowStatus;
  /** Gated row while the gate is locked: earns 0. */
  locked: boolean;
  /** Rate a locked row would earn once the gate unlocks; null when not locked. */
  previewRate: number | null;
}

export interface Aec2Evaluation {
  rows: Record<Aec2EarningRowKey, Aec2RowEval>;
  gate: { min: number | null; actual: number; unlocked: boolean };
  /** Sum of the rows before the cap. */
  rawTotal: number;
  /** min(rawTotal, max_rate_cap). */
  total: number;
  capped: boolean;
  /** Sum of previewRate across locked rows. */
  lockedPreviewTotal: number;
}

export function evaluateAec2(config: Aec2Config, metrics: Aec2Metrics): Aec2Evaluation {
  const gateMin = config.benchmarks.fs_pc_production.min;
  const gateActual = metrics.fs_pc_production;
  const unlocked = gateMin == null || gateActual >= gateMin;

  const rows = {} as Record<Aec2EarningRowKey, Aec2RowEval>;
  let rawTotal = 0;
  let lockedPreviewTotal = 0;
  for (const spec of AEC2_EARNING_ROWS) {
    const b = config.benchmarks[spec.key];
    const actual = metrics[spec.key];
    const { earned, status } = aec2LinearRate(actual, b.min, b.max, b.available_rate ?? spec.defaultRate ?? 0);
    const locked = spec.gated && !unlocked;
    rows[spec.key] = { key: spec.key, actual, earned: locked ? 0 : earned, status, locked, previewRate: locked ? earned : null };
    if (locked) lockedPreviewTotal += earned;
    else rawTotal += earned;
  }
  const cap = config.max_rate_cap;
  return {
    rows,
    gate: { min: gateMin, actual: gateActual, unlocked },
    rawTotal,
    total: Math.min(rawTotal, cap),
    capped: rawTotal > cap,
    lockedPreviewTotal,
  };
}

export interface Aec2Scorecard {
  config: Aec2Config;
  ytd: Aec2Evaluation;
  pace: Aec2Evaluation;
  /** Best possible total: min(sum of every row's available rate, cap). */
  maxAttainable: number;
  configured: boolean;
}

export function computeAec2Scorecard(config: Aec2Config, metrics: { ytd: Aec2Metrics; pace: Aec2Metrics }): Aec2Scorecard {
  const sumRates = AEC2_EARNING_ROWS.reduce((s, r) => s + (config.benchmarks[r.key].available_rate ?? 0), 0);
  return {
    config,
    ytd: evaluateAec2(config, metrics.ytd),
    pace: evaluateAec2(config, metrics.pace),
    maxAttainable: Math.min(sumRates, config.max_rate_cap),
    configured: isAec2Configured(config),
  };
}

export interface Aec2MetricInputs {
  daysPassed: number;
  daysInYear: number;
  /** Gross bound + issued YTD apps (incl. onboarding starting YTD). */
  grossApps: { auto: number; fire: number; commercial: number; life: number };
  priorPif: { auto: number; fire: number; life: number };
  /** YTD lapse/cancel %, e.g. 8.5. */
  ytdLapsePct: { auto: number; fire: number; life: number };
  issuedLifePolicies: number;
  lifeCredits: { carryoverIntoYear: number; adjustment: number; collectedInYear: number };
  ipsNewMoney: { ytd: number; fullYearProjected: number };
}

/**
 * YTD actuals and straight-line Year-End Pace for every row. Net gain is the same formula the legacy scorecard
 * uses (apps - priorPif x lapse% x elapsed fraction of the year); carryover is a fixed amount, so only the
 * in-year Life credits are paced; IPS pace is the projected full year (lump sums + scheduled drafts).
 */
export function buildAec2Metrics(i: Aec2MetricInputs): { ytd: Aec2Metrics; pace: Aec2Metrics } {
  const daysPassed = Math.max(1, i.daysPassed);
  const fraction = daysPassed / i.daysInYear;
  const runRate = (v: number) => Math.round((v / daysPassed) * i.daysInYear);
  // Pace extrapolates the unrounded net; only the displayed YTD figure is rounded.
  const net = (apps: number, pif: number, lapsePct: number) => apps - pif * (lapsePct / 100) * fraction;

  const autoNet = net(i.grossApps.auto, i.priorPif.auto, i.ytdLapsePct.auto);
  const fireNet = net(i.grossApps.fire, i.priorPif.fire, i.ytdLapsePct.fire);
  const lifeNet = net(i.grossApps.life, i.priorPif.life, i.ytdLapsePct.life);
  const pcApps = i.grossApps.auto + i.grossApps.fire + i.grossApps.commercial;
  const fixedCredits = i.lifeCredits.carryoverIntoYear + i.lifeCredits.adjustment;

  return {
    ytd: {
      auto_net_gain: Math.round(autoNet),
      auto_production: i.grossApps.auto,
      fire_net_gain: Math.round(fireNet),
      fire_production: i.grossApps.fire,
      fs_pc_production: pcApps,
      life_pif_gain: Math.round(lifeNet),
      net_paid_life_policies: i.issuedLifePolicies,
      life_premium_credits: fixedCredits + i.lifeCredits.collectedInYear,
      ips_new_money: i.ipsNewMoney.ytd,
    },
    pace: {
      auto_net_gain: runRate(autoNet),
      auto_production: runRate(i.grossApps.auto),
      fire_net_gain: runRate(fireNet),
      fire_production: runRate(i.grossApps.fire),
      fs_pc_production: runRate(pcApps),
      life_pif_gain: runRate(lifeNet),
      net_paid_life_policies: runRate(i.issuedLifePolicies),
      life_premium_credits: fixedCredits + (i.lifeCredits.collectedInYear / daysPassed) * i.daysInYear,
      ips_new_money: i.ipsNewMoney.fullYearProjected,
    },
  };
}

// -----------------------------------------------------------------------------
// Office scorecards from raw rows - shared by the Agent Dashboard and the Executive Cockpit so the two can't drift.
// -----------------------------------------------------------------------------

export interface Aec2PolicyRow extends LifeCreditPolicyRow {
  office_id?: string | null;
  user_id?: string | null;
}

export interface IpsOfficeTotals {
  ytd: number;
  fullYearProjected: number;
}

export interface Aec2OfficeScorecard {
  officeId: string;
  officeName: string;
  scorecard: Aec2Scorecard;
  metrics: { ytd: Aec2Metrics; pace: Aec2Metrics };
  lifeCredits: LifeCreditSummary;
}

export const daysInCalendarYear = (year: number) => ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365);

/**
 * Elapsed days of `year` as of `today`'s local calendar date, counting today (Jan 1 = day 1, Dec 31 =
 * the whole year). Counted on calendar dates via Date.UTC, so DST shifts can't drop a day; a past year
 * is complete and a future one is at day 1. Every YTD run rate / lapse fraction uses this.
 */
export function elapsedDaysInYear(year: number, today: Date): { daysPassed: number; daysInYear: number } {
  const daysInYear = daysInCalendarYear(year);
  if (today.getFullYear() > year) return { daysPassed: daysInYear, daysInYear };
  if (today.getFullYear() < year) return { daysPassed: 1, daysInYear };
  const dayIndex = (Date.UTC(year, today.getMonth(), today.getDate()) - Date.UTC(year, 0, 1)) / 86_400_000;
  return { daysPassed: Math.min(daysInYear, Math.max(1, Math.round(dayIndex) + 1)), daysInYear };
}

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

/**
 * @param policies            policies logged this year (bound/issued production + the Life pipeline)
 * @param lifeCreditPolicies  issued policies since Jan 1 of year - 1 (for Life carryover); may overlap `policies`
 * @param ipsTotals           office_id ('' = no office) -> IPS aggregates from ips_office_new_money_totals
 * A single-office agency also counts rows that have no office_id.
 */
export function buildOfficeAec2Scorecards(input: {
  year: number;
  today: Date;
  offices: any[];
  team: any[];
  policies: Aec2PolicyRow[];
  lifeCreditPolicies: Aec2PolicyRow[];
  getParentLine: (productLine: string) => string;
  ipsTotals: Record<string, IpsOfficeTotals>;
}): Aec2OfficeScorecard[] {
  const { year, today, offices, getParentLine } = input;
  const { daysPassed, daysInYear } = elapsedDaysInYear(year, today);
  const asOfMonth = today.getFullYear() === year ? today.getMonth() + 1 : 12;
  const soleOffice = offices.length === 1;
  const inOffice = (officeId: string | null | undefined, id: string) => officeId === id || (soleOffice && !officeId);
  const isLife = (line: string) => getParentLine(line) === "Life";

  return offices.map((office) => {
    const config = normalizeAec2Config(office?.aec_v2_config);
    const apps = { auto: 0, fire: 0, commercial: 0, life: 0 };
    const officePolicies = input.policies.filter((p) => inOffice(p.office_id, office.id));
    for (const p of officePolicies) {
      if (p.status !== "bound" && p.status !== "issued") continue;
      const date = new Date(p.bound_at || p.written_at || p.logged_at || "");
      if (date.getFullYear() !== year) continue;
      const parent = getParentLine(p.product_line || "");
      if (parent === "Auto") apps.auto++;
      else if (parent === "Fire") apps.fire++;
      else if (parent === "Commercial") apps.commercial++;
      else if (parent === "Life") apps.life++;
    }

    const members = input.team.filter((m) => inOffice(m.office_id, office.id));
    const baseline = sumYtdBaselines(members, year);
    apps.auto += baseline.autoApps;
    apps.fire += baseline.fireApps;
    apps.life += baseline.lifeApps;

    const lifeCredits = summarizeLifeCredits({
      policies: [...officePolicies, ...input.lifeCreditPolicies.filter((p) => inOffice(p.office_id, office.id))],
      year,
      asOfMonth,
      isLife,
      priorYearCarryoverAdjustment: config.prior_year_life_credit_carryover,
    });

    const ipsKeys = soleOffice ? [office.id, ""] : [office.id];
    const ips = ipsKeys.reduce(
      (acc, k) => ({ ytd: acc.ytd + n(input.ipsTotals[k]?.ytd), fullYearProjected: acc.fullYearProjected + n(input.ipsTotals[k]?.fullYearProjected) }),
      { ytd: 0, fullYearProjected: 0 }
    );

    const metrics = buildAec2Metrics({
      daysPassed,
      daysInYear,
      grossApps: apps,
      priorPif: { auto: n(office.prior_pif_auto), fire: n(office.prior_pif_fire), life: n(office.prior_pif_life) },
      ytdLapsePct: { auto: n(office.ytd_lapse_cancel_auto), fire: n(office.ytd_lapse_cancel_fire), life: n(office.ytd_lapse_cancel_life) },
      issuedLifePolicies: lifeCredits.issuedPolicyCount + baseline.lifeApps,
      lifeCredits: {
        carryoverIntoYear: lifeCredits.carryoverIntoYear,
        adjustment: lifeCredits.priorYearCarryoverAdjustment,
        collectedInYear: lifeCredits.collectedInYear + baseline.lifePremium,
      },
      ipsNewMoney: ips,
    });

    return {
      officeId: office.id,
      officeName: office.name || "Office",
      scorecard: computeAec2Scorecard(config, metrics),
      metrics,
      lifeCredits,
    };
  });
}
