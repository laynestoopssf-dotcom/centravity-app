// My Gameplan: the producer's daily execution + coaching tab (components/gameplan/*).
//
// Pure math only - no Supabase, no React - so scripts/verify/verify-gameplan.mts can pin every rule:
//   - Workday pace for the View Month (Mon-Fri by default, minus US office holidays that fall on a weekday; past
//     months fully elapsed, never a divide by zero).
//   - Goal status: Achieved >= 100%, On Track >= pace - 5pts, At Risk within 20pts of pace, Behind beyond that.
//   - Smart goal resolution: once any target is saved on `profiles`, only saved targets and real comp-plan gates
//     count (nothing is split or derived). With none saved: the comp plan's unlock thresholds and the producer's
//     share of the agency's monthly / annual line goals, then the funnel ratios.
//   - Comp & Tier Potential: Issued Pay and the 90-Day Pending Hopper are calculateCommission's own figures (never
//     re-derived), plus the Uncaptured Tier Bonus at the next unlock / tier gate, recent momentum and the Recent
//     Policy Activity movements.
//   - Today's Playbook, Floor Standings & Office Share (rank gaps, office share), honoring Stealth Mode and
//     owner_visible_on_leaderboards exactly like Summit Pack / Weekly Rank / Team Performance.
//   - Role access: producers are locked to their own Gameplan; owner / admin / manager (incl. the public demo
//     viewer) get the "Showing: [Producer]" switcher.
import {
  calculateCommission,
  filterCommissionFeed,
  isCommissionEligible,
  issuedCommissionByGroup,
  pendingReferenceDate,
  policyCommissionAmount,
  resolveAcceleratorMetricValue,
  resolveAccelerators,
  resolveRates,
  activeTierLabel,
  type AggregatedCommissionMetrics,
  type CommissionPolicyRow,
  type CommissionResult,
  type CompPlanRules,
} from "./commissionMath";
import { BASELINE_CALL_TO_QUOTE, BASELINE_QUOTE_TO_APP } from "./goalMath";
import { canSeeOwnerProduction, type OwnerVisibilitySettings } from "./ownerVisibility";
import { isManagerLevelRole, isOwnerLevelRole } from "./roles";
import type { DashboardTabId } from "../components/dashboard/DashboardShellContext";

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const finite = (n: number, fallback = 0) => (Number.isFinite(n) ? n : fallback);

// ---------------------------------------------------------------------------------------------------
// Months & workday pace
// ---------------------------------------------------------------------------------------------------

export function localMonthKeyOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** First instant of a "YYYY-MM" month (local time); the current month when the key is malformed. */
export function monthStartOf(monthKey: string, now: Date = new Date()): Date {
  const m = /^(\d{4})-(\d{2})$/.exec(monthKey || "");
  if (!m) return new Date(now.getFullYear(), now.getMonth(), 1);
  return new Date(Number(m[1]), Number(m[2]) - 1, 1);
}

export function sanitizeWorkdaysPerWeek(v: unknown): 5 | 6 | 7 {
  const n = Math.round(num(v));
  return n === 6 ? 6 : n === 7 ? 7 : 5;
}

/**
 * The six standard US office holidays on their actual dates: New Year's Day, Memorial Day (last Monday of May),
 * Independence Day, Labor Day (first Monday of September), Thanksgiving (fourth Thursday of November), Christmas Day.
 */
export function isUsOfficeHoliday(d: Date): boolean {
  const month = d.getMonth();
  const day = d.getDate();
  const dow = d.getDay();
  if ((month === 0 && day === 1) || (month === 6 && day === 4) || (month === 11 && day === 25)) return true;
  if (month === 4 && dow === 1 && day > 24) return true;
  if (month === 8 && dow === 1 && day <= 7) return true;
  return month === 10 && dow === 4 && day >= 22 && day <= 28;
}

/** Mon-Fri (5), Mon-Sat (6) or every day (7); a US office holiday falling Mon-Fri is never a workday. */
export function isWorkday(d: Date, workdaysPerWeek: number = 5): boolean {
  const perWeek = sanitizeWorkdaysPerWeek(workdaysPerWeek);
  const dow = d.getDay();
  if (dow >= 1 && dow <= 5 && isUsOfficeHoliday(d)) return false;
  if (perWeek === 7) return true;
  if (perWeek === 6) return dow !== 0;
  return dow !== 0 && dow !== 6;
}

export interface WorkdayPace {
  totalWorkdays: number;
  /** Workdays from the 1st through today inclusive (all of them for a past month, 0 for a future one). */
  elapsedWorkdays: number;
  /** Workdays after today. 0 on the month's last workday and for any past month. */
  remainingWorkdays: number;
  /** Workdays still available to close a gap: the remaining ones plus today when today is a workday. */
  catchUpWorkdays: number;
  /** The Day N Benchmark - the share of the month's workdays done by the end of today. */
  expectedPacePct: number;
  isCurrentMonth: boolean;
  isPastMonth: boolean;
  isFutureMonth: boolean;
  todayIsWorkday: boolean;
}

export function workdayPace(monthKey: string, now: Date = new Date(), workdaysPerWeek: number = 5): WorkdayPace {
  const start = monthStartOf(monthKey, now);
  const next = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  const daysInMonth = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  const isPastMonth = now >= next;
  const isFutureMonth = now < start;
  const isCurrentMonth = !isPastMonth && !isFutureMonth;

  let totalWorkdays = 0;
  let elapsedWorkdays = 0;
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(start.getFullYear(), start.getMonth(), day);
    if (!isWorkday(d, workdaysPerWeek)) continue;
    totalWorkdays++;
    if (isPastMonth || (isCurrentMonth && day <= now.getDate())) elapsedWorkdays++;
  }
  const todayIsWorkday = isCurrentMonth && isWorkday(now, workdaysPerWeek);
  const remainingWorkdays = Math.max(0, totalWorkdays - elapsedWorkdays);
  const catchUpWorkdays = remainingWorkdays + (todayIsWorkday ? 1 : 0);
  const expectedPacePct = totalWorkdays > 0 ? (elapsedWorkdays / totalWorkdays) * 100 : isPastMonth ? 100 : 0;
  return {
    totalWorkdays,
    elapsedWorkdays,
    remainingWorkdays,
    catchUpWorkdays,
    expectedPacePct: finite(expectedPacePct),
    isCurrentMonth,
    isPastMonth,
    isFutureMonth,
    todayIsWorkday,
  };
}

// ---------------------------------------------------------------------------------------------------
// Goal status & bars
// ---------------------------------------------------------------------------------------------------

export type GoalStatus = "achieved" | "on_track" | "at_risk" | "behind";

export const GOAL_STATUS_LABEL: Record<GoalStatus, string> = {
  achieved: "Achieved",
  on_track: "On Track",
  at_risk: "At Risk",
  behind: "Behind",
};

/** Percent of target; 0 with no target and no production, 100 for production against a 0 target. Always finite. */
export function progressPct(current: number, target: number): number {
  const c = num(current);
  const t = num(target);
  if (t <= 0) return c > 0 ? 100 : 0;
  return finite((c / t) * 100);
}

export function goalStatus(pct: number, expectedPacePct: number): GoalStatus {
  const p = finite(pct);
  const e = finite(expectedPacePct);
  if (p >= 100) return "achieved";
  if (p >= e - 5) return "on_track";
  if (p >= e - 20) return "at_risk";
  return "behind";
}

export type GoalSource = "custom" | "comp_plan" | "agency_share" | "baseline" | "pc_split";

export const GOAL_SOURCE_LABEL: Record<GoalSource, string> = {
  custom: "Custom target",
  comp_plan: "Comp plan target",
  agency_share: "Agency share",
  baseline: "Starter target",
  pc_split: "60/40 P&C target",
};

/** Auto's share of the P&C app pool (saved monthly apps minus the monthly Life quota); Fire gets the rest. */
export const PC_SPLIT_AUTO = 0.6;

/** "Day 13 Benchmark (59%)": where every paced bar should be by the end of today. */
export function benchmarkLabel(pace: WorkdayPace): string {
  return `Day ${pace.elapsedWorkdays} Benchmark (${Math.round(pace.expectedPacePct)}%)`;
}

export interface GoalBar {
  key: string;
  label: string;
  unit: "count" | "currency";
  current: number;
  target: number;
  pct: number;
  /** Where the bar should be by the end of today (the Day N Benchmark tick), as % of target. */
  pacePct: number;
  paceValue: number;
  status: GoalStatus;
  /** Left to reach the full target. */
  remaining: number;
  /** remaining / catch-up workdays; null when nothing is left or no workdays remain. */
  perWorkday: number | null;
  source: GoalSource;
}

export function buildGoalBar(
  input: { key: string; label: string; unit: "count" | "currency"; current: number; target: number; source: GoalSource },
  pace: WorkdayPace
): GoalBar {
  const current = Math.max(0, num(input.current));
  const target = Math.max(0, num(input.target));
  const pct = progressPct(current, target);
  const remaining = Math.max(0, target - current);
  return {
    ...input,
    current,
    target,
    pct,
    pacePct: pace.expectedPacePct,
    paceValue: finite((target * pace.expectedPacePct) / 100),
    status: goalStatus(pct, pace.expectedPacePct),
    remaining,
    perWorkday: remaining > 0 && pace.catchUpWorkdays > 0 ? remaining / pace.catchUpWorkdays : null,
  };
}

export interface OverallProgress {
  pct: number;
  status: GoalStatus;
  /** Which production goals the gauge averages; null when neither bound items nor premium has a target. */
  basis: "items_and_premium" | "items" | "premium" | null;
}

/** Overall gauge: the mean of whichever production goals (bound items, bound premium) have a target. */
export function overallProgress(bars: (GoalBar | null)[], pace: WorkdayPace): OverallProgress {
  const production = bars.filter((b): b is GoalBar => !!b && (b.key === "apps" || b.key === "premium"));
  const pct = production.length ? production.reduce((s, b) => s + b.pct, 0) / production.length : 0;
  const keys = production.map((b) => b.key);
  const basis = keys.length === 0 ? null : keys.length === 2 ? "items_and_premium" : keys[0] === "apps" ? "items" : "premium";
  return { pct: finite(pct), status: goalStatus(pct, pace.expectedPacePct), basis };
}

// ---------------------------------------------------------------------------------------------------
// Smart goal resolution
// ---------------------------------------------------------------------------------------------------

/** Column defaults on public.profiles: a value equal to its default (and not marked manual) was never configured. */
export const PROFILE_TARGET_DEFAULTS = {
  monthly_target_bound: 20,
  monthly_target_premium: 25000,
  daily_target_touchpoints: 50,
  daily_target_quotes: 10,
  annual_target_life_apps: 12,
} as const;

export type ProfileTargetField = keyof typeof PROFILE_TARGET_DEFAULTS;

export interface TargetProfile {
  monthly_target_bound?: number | string | null;
  monthly_target_premium?: number | string | null;
  daily_target_touchpoints?: number | string | null;
  daily_target_quotes?: number | string | null;
  annual_target_life_apps?: number | string | null;
  is_manual_goals?: boolean | null;
}

export interface AgencyGoalSettings {
  monthly_target_apps?: number | string | null;
  annual_target_premium?: number | string | null;
  annual_target_auto_apps?: number | string | null;
  annual_target_fire_apps?: number | string | null;
  annual_target_commercial_apps?: number | string | null;
  annual_target_life_apps?: number | string | null;
  annual_target_health_apps?: number | string | null;
  production_days_per_week?: number | string | null;
}

export function explicitTarget(member: TargetProfile | null | undefined, field: ProfileTargetField): number | null {
  const v = num(member?.[field]);
  if (v <= 0) return null;
  return member?.is_manual_goals || v !== PROFILE_TARGET_DEFAULTS[field] ? v : null;
}

export interface ResolvedTarget {
  value: number;
  source: GoalSource;
}

export interface GameplanTargets {
  /** True once any target is saved on the producer's profile: then only saved targets and comp-plan gates count. */
  manual: boolean;
  /** null = no target for this metric (it is shown as production only, never paced or graded). */
  touches: ResolvedTarget | null;
  quotes: ResolvedTarget | null;
  apps: ResolvedTarget | null;
  premium: ResolvedTarget | null;
  /** Monthly bound-app quota for the lines that have one; a line missing here has no quota. */
  lines: Record<string, ResolvedTarget>;
  ratios: { quoteToApp: number; callToQuote: number };
}

const AGENCY_LINE_FIELDS: Record<string, keyof AgencyGoalSettings> = {
  Auto: "annual_target_auto_apps",
  Fire: "annual_target_fire_apps",
  Commercial: "annual_target_commercial_apps",
  Life: "annual_target_life_apps",
  Health: "annual_target_health_apps",
};

/** The larger of several candidate targets, tagged with where it came from; null when none is positive. */
function largest(candidates: [GoalSource, number][]): ResolvedTarget | null {
  let best: ResolvedTarget | null = null;
  for (const [source, value] of candidates) {
    if (!(value > 0)) continue;
    if (!best || value > best.value) best = { value, source };
  }
  return best;
}

const clampRatio = (r: number | undefined, fallback: number) => (r !== undefined && Number.isFinite(r) && r > 0.01 && r <= 1 ? r : fallback);

export function resolveGameplanTargets(input: {
  member: TargetProfile | null | undefined;
  agency: AgencyGoalSettings | null | undefined;
  rules: CompPlanRules | null | undefined;
  activeProducerCount: number;
  totalWorkdays: number;
  /** The agency's configured parent lines, in display order. */
  lines: string[];
  quoteToApp?: number;
  callToQuote?: number;
}): GameplanTargets {
  const { member, agency } = input;
  const producers = Math.max(1, Math.floor(num(input.activeProducerCount)));
  const workdays = Math.max(1, Math.floor(num(input.totalWorkdays)));
  const thresholds = (input.rules?.thresholds || {}) as Record<string, unknown>;
  const accelerators = input.rules?.accelerators || [];
  const lowestTier = (metric: string) =>
    accelerators.filter((a) => a.metric === metric && num(a.threshold) > 0).reduce((m, a) => (m === 0 ? num(a.threshold) : Math.min(m, num(a.threshold))), 0);
  const quoteToApp = clampRatio(input.quoteToApp, BASELINE_QUOTE_TO_APP);
  const callToQuote = clampRatio(input.callToQuote, BASELINE_CALL_TO_QUOTE);

  const lineWeights: Record<string, number> = {};
  for (const line of input.lines) lineWeights[line] = Math.max(0, num(agency?.[AGENCY_LINE_FIELDS[line]]));
  const annualLineApps = Object.values(lineWeights).reduce((s, v) => s + v, 0);
  const agencyMonthlyApps = num(agency?.monthly_target_apps) > 0 ? num(agency?.monthly_target_apps) : annualLineApps / 12;

  const explicitApps = explicitTarget(member, "monthly_target_bound");
  const explicitPremium = explicitTarget(member, "monthly_target_premium");
  const explicitQuotes = explicitTarget(member, "daily_target_quotes");
  const explicitTouches = explicitTarget(member, "daily_target_touchpoints");
  const explicitLife = explicitTarget(member, "annual_target_life_apps");
  const manual = member?.is_manual_goals === true || [explicitApps, explicitPremium, explicitQuotes, explicitTouches, explicitLife].some((v) => v !== null);

  const appsGate = num(thresholds.required_apps_to_unlock);
  const apps: ResolvedTarget | null = explicitApps !== null
    ? { value: explicitApps, source: "custom" }
    : manual
      ? appsGate > 0 ? { value: Math.ceil(appsGate), source: "comp_plan" } : null
      : (() => {
          const best = largest([
            ["comp_plan", appsGate],
            ["agency_share", agencyMonthlyApps / producers],
          ]);
          return best ? { value: Math.ceil(best.value), source: best.source } : { value: PROFILE_TARGET_DEFAULTS.monthly_target_bound, source: "baseline" };
        })();

  const premiumGate = Math.max(num(thresholds.required_premium_to_unlock), lowestTier("total_premium"));
  const premium: ResolvedTarget | null = explicitPremium !== null
    ? { value: explicitPremium, source: "custom" }
    : manual
      ? premiumGate > 0 ? { value: Math.round(premiumGate), source: "comp_plan" } : null
      : (() => {
          const best = largest([
            ["comp_plan", premiumGate],
            ["agency_share", num(agency?.annual_target_premium) / 12 / producers],
          ]);
          return best ? { value: Math.round(best.value), source: best.source } : { value: PROFILE_TARGET_DEFAULTS.monthly_target_premium, source: "baseline" };
        })();

  const quotes: ResolvedTarget | null = explicitQuotes !== null
    ? { value: Math.round(explicitQuotes * workdays), source: "custom" }
    : !manual && apps ? { value: Math.ceil(apps.value / quoteToApp), source: apps.source } : null;

  const touches: ResolvedTarget | null = explicitTouches !== null
    ? { value: Math.round(explicitTouches * workdays), source: "custom" }
    : !manual && quotes ? { value: Math.ceil(quotes.value / callToQuote), source: quotes.source } : null;

  // Line quotas exist only where they are real: the producer's saved annual Life goal, the plan's Financial
  // Services unlock, the 60/40 P&C split of a saved monthly apps target, or - with no saved targets - a line the
  // agency set an annual goal for (the producer's app target split by that mix). A line without one is
  // "Bonus / Uncapped" production, never "Behind".
  const lines: Record<string, ResolvedTarget> = {};
  if (!manual && apps && annualLineApps > 0) {
    for (const line of input.lines) {
      const raw = apps.value * (lineWeights[line] / annualLineApps);
      if (raw > 0) lines[line] = { value: Math.max(1, Math.round(raw)), source: "agency_share" };
    }
  }
  const hasLine = (line: string) => input.lines.includes(line);
  if (hasLine("Life") && explicitLife !== null) lines.Life = { value: Math.max(1, Math.round(explicitLife / 12)), source: "custom" };
  const fsUnlock = num(thresholds.required_life_health_apps_to_unlock);
  if (fsUnlock > 0 && (hasLine("Life") || hasLine("Health"))) {
    const fs = (lines.Life?.value || 0) + (lines.Health?.value || 0);
    const key = hasLine("Life") ? "Life" : "Health";
    if (fs < fsUnlock) lines[key] = { value: (lines[key]?.value || 0) + Math.ceil(fsUnlock - fs), source: "comp_plan" };
  }

  // A saved monthly apps target splits its P&C remainder (after the monthly Life quota) 60% Auto / 40% Fire, so
  // Auto + Fire + Life adds back up to the saved total. Commercial and Health never get a derived quota.
  if (manual && explicitApps !== null) {
    const pcAppPool = Math.max(0, explicitApps - (lines.Life?.value || 0));
    if (pcAppPool > 0 && hasLine("Auto") && hasLine("Fire")) {
      const autoTarget = Math.round(pcAppPool * PC_SPLIT_AUTO);
      const fireTarget = pcAppPool - autoTarget;
      if (autoTarget > 0) lines.Auto = { value: autoTarget, source: "pc_split" };
      if (fireTarget > 0) lines.Fire = { value: fireTarget, source: "pc_split" };
    } else if (pcAppPool > 0 && (hasLine("Auto") || hasLine("Fire"))) {
      lines[hasLine("Auto") ? "Auto" : "Fire"] = { value: pcAppPool, source: "pc_split" };
    }
  }

  return { manual, touches, quotes, apps, premium, lines, ratios: { quoteToApp, callToQuote } };
}

/** Owner/manager "Customize Targets" draft, prefilled from the resolved monthly targets. */
export interface TargetDraft {
  monthlyApps: number;
  monthlyPremium: number;
  dailyTouches: number;
  dailyQuotes: number;
  annualLifeApps: number;
}

/** Saved targets prefill as saved (0 = none); with nothing saved yet, the resolved targets are the starting point. */
export function draftFromTargets(t: GameplanTargets, totalWorkdays: number, member?: TargetProfile | null): TargetDraft {
  const days = Math.max(1, Math.floor(num(totalWorkdays)));
  if (t.manual) {
    return {
      monthlyApps: explicitTarget(member, "monthly_target_bound") ?? 0,
      monthlyPremium: explicitTarget(member, "monthly_target_premium") ?? 0,
      dailyTouches: explicitTarget(member, "daily_target_touchpoints") ?? 0,
      dailyQuotes: explicitTarget(member, "daily_target_quotes") ?? 0,
      annualLifeApps: explicitTarget(member, "annual_target_life_apps") ?? 0,
    };
  }
  return {
    monthlyApps: t.apps?.value ?? 0,
    monthlyPremium: t.premium?.value ?? 0,
    dailyTouches: t.touches ? Math.ceil(t.touches.value / days) : 0,
    dailyQuotes: t.quotes ? Math.ceil(t.quotes.value / days) : 0,
    annualLifeApps: Math.max(0, (t.lines.Life?.value || 0) * 12),
  };
}

/**
 * The profiles columns a saved draft writes (the same ones Settings -> Team Management and the Coaching
 * tab's Adjust Goals modal persist). Marked manual so the auto-derivation never overwrites them.
 */
export function targetOverrideFields(
  draft: TargetDraft,
  productionDays: number = 5
): { ok: true; fields: Record<string, number | boolean> } | { ok: false; error: string } {
  const days = sanitizeWorkdaysPerWeek(productionDays);
  const entries: [keyof TargetDraft, string][] = [
    ["monthlyApps", "Monthly bound apps"],
    ["monthlyPremium", "Monthly premium"],
    ["dailyTouches", "Daily outbound activities"],
    ["dailyQuotes", "Daily quotes"],
    ["annualLifeApps", "Annual Life apps"],
  ];
  for (const [key, label] of entries) {
    const v = Number(draft[key]);
    if (!Number.isFinite(v) || v < 0) return { ok: false, error: `${label} must be a number of 0 or more.` };
  }
  const monthlyApps = Math.round(Number(draft.monthlyApps));
  const dailyTouches = Math.round(Number(draft.dailyTouches));
  const dailyQuotes = Math.round(Number(draft.dailyQuotes));
  const weeklyBound = Math.ceil(monthlyApps / 4);
  return {
    ok: true,
    fields: {
      monthly_target_bound: monthlyApps,
      monthly_target_premium: Math.round(Number(draft.monthlyPremium) * 100) / 100,
      daily_target_touchpoints: dailyTouches,
      daily_target_quotes: dailyQuotes,
      weekly_target_touchpoints: dailyTouches * days,
      weekly_target_quotes: dailyQuotes * days,
      weekly_target_bound: weeklyBound,
      daily_target_bound: Math.ceil(weeklyBound / days),
      annual_target_life_apps: Math.round(Number(draft.annualLifeApps)),
      is_manual_goals: true,
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// Production (bound new business, dated by bound_at -> written_at -> logged_at)
// ---------------------------------------------------------------------------------------------------

export interface GameplanPolicy extends CommissionPolicyRow {
  office_id?: string | null;
}

export interface MemberProduction {
  apps: number;
  premium: number;
  byLine: Record<string, { apps: number; premium: number }>;
}

export function productionDate(p: Pick<CommissionPolicyRow, "bound_at" | "written_at" | "logged_at">): Date | null {
  const d = new Date(p.bound_at || p.written_at || p.logged_at || "");
  return Number.isNaN(d.getTime()) ? null : d;
}

export function isBoundProductionInMonth(p: GameplanPolicy, monthStart: Date): boolean {
  if ((p.status !== "bound" && p.status !== "issued") || p.is_renewal || p.product_line === "Complex Resolution") return false;
  const d = productionDate(p);
  return !!d && d.getFullYear() === monthStart.getFullYear() && d.getMonth() === monthStart.getMonth();
}

/** Bound/issued new business per producer for the month; the Location filter applies to the policy's office. */
export function productionByMember(
  policies: readonly GameplanPolicy[] | null | undefined,
  monthStart: Date,
  officeId: string,
  getParentLine: (line: string) => string
): Map<string, MemberProduction> {
  const out = new Map<string, MemberProduction>();
  for (const p of policies || []) {
    if (!p.user_id || !isBoundProductionInMonth(p, monthStart)) continue;
    if (officeId !== "all" && p.office_id !== officeId) continue;
    let m = out.get(p.user_id);
    if (!m) {
      m = { apps: 0, premium: 0, byLine: {} };
      out.set(p.user_id, m);
    }
    const premium = num(p.premium_amount);
    const line = getParentLine(p.product_line || "") || "Other";
    m.apps++;
    m.premium += premium;
    const b = (m.byLine[line] ||= { apps: 0, premium: 0 });
    b.apps++;
    b.premium += premium;
  }
  return out;
}

/**
 * One row per configured product line in Product Line Pacing. `bar` is set when the line has a real quota (paced,
 * graded, eligible for the Playbook). Without one the line is "Bonus / Uncapped": a track filled against the
 * producer's best line this month, no benchmark tick, no status, never a pace penalty.
 */
export interface LineRow {
  key: string;
  line: string;
  label: string;
  apps: number;
  premium: number;
  bar: GoalBar | null;
  /** Uncapped rows only: apps as % of the producer's highest line count (0 when nothing is bound). */
  fillPct: number;
}

/** Product Line Pacing always shows all five parent lines, in this order, even at zero. */
export const GAMEPLAN_LINES: readonly string[] = ["Auto", "Fire", "Life", "Commercial", "Health"];

export const UNCAPPED_LINE_LABEL = "Bonus / Uncapped";

export interface GameplanGoals {
  funnel: { touches: GoalBar | null; quotes: GoalBar | null; apps: GoalBar | null; premium: GoalBar | null };
  /** Lines with a quota (full pace bar + status). */
  lineBars: GoalBar[];
  /** Every configured line, in agency order - never hidden, even at 0. */
  lineRows: LineRow[];
  /** The only goals Today's Playbook may count, catch up on or call a win: every one has a real target. */
  focusGoals: GoalBar[];
}

export function buildGameplanGoals(input: {
  targets: GameplanTargets;
  production: MemberProduction | null | undefined;
  activity: { touches: number; quotes: number };
  lines: string[];
  pace: WorkdayPace;
}): GameplanGoals {
  const { targets, production, pace } = input;
  const bar = (key: string, label: string, unit: "count" | "currency", current: number, t: ResolvedTarget | null) =>
    t ? buildGoalBar({ key, label, unit, current, target: t.value, source: t.source }, pace) : null;
  const funnel = {
    touches: bar("touches", "Outbound Activity", "count", input.activity.touches, targets.touches),
    quotes: bar("quotes", "Quotes Logged", "count", input.activity.quotes, targets.quotes),
    apps: bar("apps", "Bound Production", "count", production?.apps ?? 0, targets.apps),
    premium: bar("premium", "Bound Premium", "currency", production?.premium ?? 0, targets.premium),
  };
  const made = (line: string) => production?.byLine[line] ?? { apps: 0, premium: 0 };
  const bestLine = Math.max(0, ...input.lines.map((line) => made(line).apps));
  const lineRows: LineRow[] = input.lines.map((line) => {
    const { apps, premium } = made(line);
    const quota = targets.lines[line];
    const goal = quota && quota.value > 0
      ? buildGoalBar({ key: `line:${line}`, label: lineLabel(line), unit: "count", current: apps, target: quota.value, source: quota.source }, pace)
      : null;
    return { key: `line:${line}`, line, label: lineLabel(line), apps, premium, bar: goal, fillPct: !goal && bestLine > 0 ? finite((apps / bestLine) * 100) : 0 };
  });
  const lineBars = lineRows.flatMap((r) => (r.bar ? [r.bar] : []));
  const focusGoals = [funnel.touches, funnel.quotes, funnel.apps, funnel.premium, ...lineBars].filter((g): g is GoalBar => !!g && g.target > 0);
  return { funnel, lineBars, lineRows, focusGoals };
}

// ---------------------------------------------------------------------------------------------------
// Comp & Tier Potential
// ---------------------------------------------------------------------------------------------------

export type GateMetric = "total_apps" | "total_premium" | "life_health_apps" | "life_premium" | "pnc_premium";

export const GATE_METRIC_NOUN: Record<GateMetric, { one: string; many: string; currency: boolean }> = {
  total_apps: { one: "policy", many: "policies", currency: false },
  life_health_apps: { one: "Life/Health policy", many: "Life/Health policies", currency: false },
  total_premium: { one: "premium", many: "premium", currency: true },
  life_premium: { one: "Life/Health premium", many: "Life/Health premium", currency: true },
  pnc_premium: { one: "Auto/Fire premium", many: "Auto/Fire premium", currency: true },
};

export interface GateNeed {
  metric: GateMetric;
  needed: number;
}

export interface CommissionGate {
  kind: "unlock" | "tier" | "bonus";
  needs: GateNeed[];
  /** Extra commission on this month's issued book once the gate is reached (retroactive tiers). */
  upside: number;
  label: string;
}

const METRIC_FIELD: Record<GateMetric, keyof AggregatedCommissionMetrics> = {
  total_apps: "monthTotalApps",
  total_premium: "monthPotentialPremium",
  life_health_apps: "monthLifeHealthApps",
  life_premium: "financialServicesPremium",
  pnc_premium: "pncPremium",
};

const isGateMetric = (m: unknown): m is GateMetric => typeof m === "string" && m in METRIC_FIELD;

const issuedAtRates = (result: CommissionResult, rates: CommissionResult["rates"]) => {
  const g = issuedCommissionByGroup({ issuedPremLOB: result.issuedPremLOB, issuedAppsLOB: result.issuedAppsLOB, rates, isLocked: false });
  return g.pnc + g.lifeHealth;
};

const roundNeed = (metric: GateMetric, needed: number) => (GATE_METRIC_NOUN[metric].currency ? Math.ceil(needed * 100) / 100 : Math.ceil(needed));

/** The next unlock gate (while locked) or the closest unreached accelerator, with its $ upside. */
export function nextCommissionGate(rules: CompPlanRules | null | undefined, result: CommissionResult): CommissionGate | null {
  if (!rules) return null;
  const baseRates = (rules.base_rates || rules.baseRates || {}) as Record<string, unknown>;
  const accelerators = rules.accelerators || [];
  const currentRuleBonus = resolveAccelerators(accelerators, result.metrics).flatBonusTotal;

  if (result.isLocked) {
    const t = (result.thresholds || {}) as Record<string, unknown>;
    const needs: GateNeed[] = [];
    const push = (metric: GateMetric, required: unknown) => {
      const gap = num(required) - num(result.metrics[METRIC_FIELD[metric]]);
      if (gap > 0) needs.push({ metric, needed: roundNeed(metric, gap) });
    };
    push("total_apps", t.required_apps_to_unlock);
    push("total_premium", t.required_premium_to_unlock);
    push("life_health_apps", t.required_life_health_apps_to_unlock);
    const upside = Math.max(0, issuedAtRates(result, result.rates) + currentRuleBonus);
    return { kind: "unlock", needs, upside, label: "Commission unlock" };
  }

  const bumpAccs = accelerators.filter((a) => num(a.threshold) > 0 && a.reward_type !== "flat_bonus");
  const reachedBumps = bumpAccs.filter((a) => resolveAcceleratorMetricValue(a.metric, result.metrics) >= num(a.threshold)).length;
  let best: { metric: GateMetric; needed: number; rel: number; flat: boolean } | null = null;
  for (const acc of accelerators) {
    const threshold = num(acc.threshold);
    if (threshold <= 0 || !isGateMetric(acc.metric)) continue;
    const value = resolveAcceleratorMetricValue(acc.metric, result.metrics);
    if (value >= threshold) continue;
    const rel = (threshold - value) / threshold;
    if (!best || rel < best.rel) best = { metric: acc.metric, needed: threshold - value, rel, flat: acc.reward_type === "flat_bonus" };
  }
  if (!best) return null;

  const field = METRIC_FIELD[best.metric];
  const hypo = { ...result.metrics, [field]: num(result.metrics[field]) + best.needed } as AggregatedCommissionMetrics;
  const next = resolveAccelerators(accelerators, hypo);
  const nextIssued = issuedAtRates(result, resolveRates(baseRates, next.bumps));
  const upside = Math.max(0, nextIssued + next.flatBonusTotal - result.issuedComm - currentRuleBonus);
  return {
    kind: best.flat ? "bonus" : "tier",
    needs: [{ metric: best.metric, needed: roundNeed(best.metric, best.needed) }],
    upside,
    label: best.flat ? "Next bonus" : `Tier ${reachedBumps + 2} of ${bumpAccs.length + 1}`,
  };
}

export function formatGateNeed(need: GateNeed): string {
  const noun = GATE_METRIC_NOUN[need.metric];
  if (noun.currency) return `${formatMoney(need.needed)} more ${noun.many}`;
  return `${need.needed} more ${need.needed === 1 ? noun.one : noun.many}`;
}

/** "2 more Life/Health policies unlock Ava's next tier" / "... unlock your commission". */
export function formatGateCopy(gate: CommissionGate, possessive: string): string {
  const what = gate.kind === "unlock" ? `${possessive} commission` : gate.kind === "bonus" ? `${possessive} next bonus` : `${possessive} next tier`;
  if (gate.needs.length === 0) return `Issue the pending business to unlock ${what}`;
  const single = gate.needs.length === 1 ? gate.needs[0] : null;
  const verb = single && (GATE_METRIC_NOUN[single.metric].currency || single.needed === 1) ? "unlocks" : "unlock";
  return `${gate.needs.map(formatGateNeed).join(" + ")} ${verb} ${what}`;
}

export interface Momentum {
  window: "yesterday" | "week";
  label: string;
  amount: number;
  policies: number;
  premium: number;
}

export interface Movement {
  kind: "issued" | "bound";
  at: string;
  productLine: string;
  premium: number;
  /** Paid commission for issued rows; the pending estimate at this month's rates for bound rows. */
  commission: number;
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const shortDate = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

export interface GameplanCommission {
  result: CommissionResult;
  planName: string | null;
  tierLabel: string;
  /** calculateCommission().earnedTotal - issued commission plus bonuses. */
  earned: number;
  /** New-business policies issued this month (the ones Issued Pay is paid on). */
  issuedApps: number;
  /** calculateCommission().pipelineComm - 90-Day Pending, awaiting issue. */
  pending: number;
  pendingApps: number;
  pendingExcludedApps: number;
  gate: CommissionGate | null;
  momentum: Momentum;
  changes: Movement[];
}

export function buildGameplanCommission(input: {
  policies: readonly GameplanPolicy[] | null | undefined;
  monthStart: Date;
  userId: string;
  rules: CompPlanRules | null | undefined;
  planName?: string | null;
  manualBonusTotal: number;
  getParentLine: (line: string) => string;
  asOf?: Date;
}): GameplanCommission {
  const asOf = input.asOf ?? new Date();
  const feed = filterCommissionFeed([...(input.policies || [])], input.monthStart, asOf);
  const result = calculateCommission({
    policies: feed,
    commissionMonth: input.monthStart,
    userId: input.userId,
    rules: input.rules,
    manualBonusTotal: num(input.manualBonusTotal),
    getParentLine: input.getParentLine,
    asOf,
  });

  const mine = feed.filter((p) => p.user_id === input.userId && !p.is_renewal && p.product_line !== "Complex Resolution");
  const issuedHere = mine.filter((p) => isCommissionEligible(p, input.monthStart));
  const paid = (p: GameplanPolicy) => policyCommissionAmount(p, result.rates, input.getParentLine, result.isLocked);

  const ref = pendingReferenceDate(input.monthStart, asOf);
  const today = startOfDay(ref);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6);
  const clippedWeekStart = weekStart < input.monthStart ? input.monthStart : weekStart;
  const sumSince = (from: Date) => {
    const rows = issuedHere.filter((p) => {
      const t = Date.parse(p.issued_at || "");
      return Number.isFinite(t) && t >= from.getTime() && t <= ref.getTime();
    });
    return { amount: rows.reduce((s, p) => s + paid(p), 0), policies: rows.length, premium: rows.reduce((s, p) => s + num(p.premium_amount), 0) };
  };
  const sinceYesterday = sumSince(yesterday);
  const momentum: Momentum = sinceYesterday.amount > 0
    ? { window: "yesterday", label: "since yesterday", ...sinceYesterday }
    : { window: "week", label: weekStart < input.monthStart ? `since ${shortDate(input.monthStart)}` : "last 7 days", ...sumSince(clippedWeekStart) };

  const changes: Movement[] = [];
  const inWindow = (iso: string | null | undefined) => {
    const t = Date.parse(iso || "");
    return Number.isFinite(t) && t >= weekStart.getTime() && t <= ref.getTime();
  };
  for (const p of mine) {
    if (p.status === "issued" && isCommissionEligible(p, input.monthStart) && inWindow(p.issued_at)) {
      changes.push({ kind: "issued", at: p.issued_at as string, productLine: p.product_line || "", premium: num(p.premium_amount), commission: paid(p) });
    }
    if (p.bound_at && inWindow(p.bound_at) && !(p.status === "issued" && inWindow(p.issued_at))) {
      changes.push({
        kind: "bound",
        at: p.bound_at,
        productLine: p.product_line || "",
        premium: num(p.premium_amount),
        commission: p.status === "bound" ? policyCommissionAmount(p, result.rates, input.getParentLine, false) : 0,
      });
    }
  }
  changes.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return {
    result,
    planName: input.rules ? input.planName ?? null : null,
    tierLabel: activeTierLabel(input.rules, result),
    earned: result.earnedTotal,
    issuedApps: issuedHere.length,
    pending: result.pipelineComm,
    pendingApps: result.pendingApps,
    pendingExcludedApps: result.pendingExcludedApps,
    gate: nextCommissionGate(input.rules, result),
    momentum,
    changes: changes.slice(0, 10),
  };
}

// ---------------------------------------------------------------------------------------------------
// Today's Playbook
// ---------------------------------------------------------------------------------------------------

export interface FocusSummary {
  onTrack: number;
  total: number;
  needPush: number;
  closeToAchieving: number;
}

export function focusSummary(goals: GoalBar[]): FocusSummary {
  return {
    onTrack: goals.filter((g) => g.status === "achieved" || g.status === "on_track").length,
    total: goals.length,
    needPush: goals.filter((g) => g.status === "at_risk" || g.status === "behind").length,
    closeToAchieving: goals.filter((g) => g.pct >= 85 && g.pct < 100).length,
  };
}

/** The At Risk / Behind goal furthest below pace, as a per-workday catch-up amount. */
export function catchUpFocus(goals: GoalBar[], pace: WorkdayPace): { goal: GoalBar; perWorkday: number; workdays: number } | null {
  let worst: GoalBar | null = null;
  let worstGap = 0;
  for (const g of goals) {
    if ((g.status !== "at_risk" && g.status !== "behind") || g.target <= 0) continue;
    const gap = (g.paceValue - g.current) / g.target;
    if (gap > worstGap) {
      worst = g;
      worstGap = gap;
    }
  }
  if (!worst || worst.perWorkday === null) return null;
  return { goal: worst, perWorkday: worst.perWorkday, workdays: pace.catchUpWorkdays };
}

/** The unfinished goal closest to done. */
export function closestWin(goals: GoalBar[]): GoalBar | null {
  return goals.filter((g) => g.target > 0 && g.pct < 100).sort((a, b) => b.pct - a.pct)[0] ?? null;
}

export function quoteToBind(quotes: number, boundApps: number): { rate: number | null; lagging: boolean } {
  const q = num(quotes);
  if (q <= 0) return { rate: null, lagging: false };
  const rate = num(boundApps) / q;
  return { rate, lagging: q >= 5 && rate < BASELINE_QUOTE_TO_APP * 0.8 };
}

// ---------------------------------------------------------------------------------------------------
// Pack Leaderboard & Office Contribution
// ---------------------------------------------------------------------------------------------------

export interface GameplanMember {
  id: string;
  first_name?: string | null;
  last_name?: string | null;
  role?: string | null;
  office_id?: string | null;
  is_archived?: boolean | null;
  comp_plan_id?: string | null;
  avatar_url?: string | null;
}

export type LeaderboardSettings = OwnerVisibilitySettings & { stealth_mode_active?: boolean | null };

/** Same rule as Summit Pack / Weekly Rank / Agency MTD: teammates are anonymized for everyone but owners and managers. */
export function isStealthFor(settings: LeaderboardSettings, viewerRole: string | null | undefined): boolean {
  return settings?.stealth_mode_active === true && viewerRole !== "owner" && viewerRole !== "manager";
}

export const memberName = (m: GameplanMember | null | undefined) =>
  [m?.first_name, m?.last_name].map((s) => (s || "").trim()).filter(Boolean).join(" ") || "Teammate";

export const memberFirstName = (m: GameplanMember | null | undefined) => (m?.first_name || "").trim() || memberName(m).split(" ")[0];

/** "Alex's" - always from the trimmed name, so a stray trailing space never renders "Alex 's". */
export const possessiveOf = (name: string | null | undefined) => `${(name || "").trim() || "Teammate"}'s`;

export const stealthLabel = (i: number) => `Producer ${String.fromCharCode(65 + (i % 26))}`;

export interface LeaderRow {
  id: string;
  name: string;
  /** First name, or the full Stealth label ("Producer B") - what chase copy uses. */
  shortName: string;
  apps: number;
  premium: number;
  /** 1-based among non-owner rows (ties share a rank); null for owner rows. */
  rank: number | null;
  isOwner: boolean;
  isFocus: boolean;
  isViewer: boolean;
}

export interface PackLeaderboard {
  rows: LeaderRow[];
  chase: string | null;
  stealth: boolean;
}

const leaderEligible = (m: GameplanMember, officeId: string) =>
  !m.is_archived && m.role !== "service" && m.role !== "bookkeeper" && (officeId === "all" || m.office_id === officeId);

export function buildPackLeaderboard(input: {
  team: readonly GameplanMember[];
  production: Map<string, MemberProduction>;
  viewer: { id: string; role?: string | null };
  focusId: string;
  settings: LeaderboardSettings;
  officeId: string;
}): PackLeaderboard {
  const { viewer, focusId, settings } = input;
  const showOwners = canSeeOwnerProduction(settings, viewer.role);
  const stealth = isStealthFor(settings, viewer.role);
  const eligible = input.team.filter((m) => leaderEligible(m, input.officeId) && (showOwners || !isOwnerLevelRole(m.role) || m.id === viewer.id));
  const stat = (id: string) => input.production.get(id) ?? { apps: 0, premium: 0 };
  const sorted = eligible
    .map((m) => ({ m, ...stat(m.id) }))
    .sort((a, b) => b.apps - a.apps || b.premium - a.premium || memberName(a.m).localeCompare(memberName(b.m)));

  const rows: LeaderRow[] = [];
  let rank = 0;
  let prev: { apps: number; premium: number } | null = null;
  let ranked = 0;
  for (const s of sorted) {
    const isOwner = isOwnerLevelRole(s.m.role);
    let rowRank: number | null = null;
    if (!isOwner) {
      ranked++;
      if (!prev || prev.apps !== s.apps || prev.premium !== s.premium) rank = ranked;
      prev = s;
      rowRank = rank;
    }
    const anonymize = stealth && s.m.id !== viewer.id;
    const name = anonymize ? (isOwner ? "Agency Owner" : stealthLabel(ranked - 1)) : memberName(s.m);
    rows.push({
      id: s.m.id,
      name,
      shortName: anonymize ? name : memberFirstName(s.m),
      apps: s.apps,
      premium: s.premium,
      rank: rowRank,
      isOwner,
      isFocus: s.m.id === focusId,
      isViewer: s.m.id === viewer.id,
    });
  }
  const ordered = [...rows.filter((r) => !r.isOwner), ...rows.filter((r) => r.isOwner)];
  const focus = ordered.find((r) => r.isFocus) ?? null;
  const focusLabel = focus ? (focus.isViewer ? "You" : focus.shortName) : "";
  return { rows: ordered, chase: focus ? chaseCopy(ordered, focus, focusLabel) : null, stealth };
}

function chaseCopy(rows: LeaderRow[], me: LeaderRow, label: string): string | null {
  if (me.rank === null) return null;
  const ranked = rows.filter((r) => r.rank !== null);
  if (ranked.length === 0 || ranked[0].apps <= 0) return "No bound production yet this month — the first sale takes #1";
  const isYou = label === "You";
  if (me.rank === 1) {
    const runnerUp = ranked.find((r) => r.id !== me.id && (r.apps < me.apps || r.premium < me.premium));
    const coLeader = ranked.some((r) => r.id !== me.id && r.rank === 1);
    if (coLeader) return `${label} ${isYou ? "are" : "is"} tied for #1 — one more item takes the lead`;
    if (!runnerUp) return `${label} ${isYou ? "lead" : "leads"} the pack`;
    const items = me.apps - runnerUp.apps;
    const premiumLead = me.premium - runnerUp.premium;
    if (items <= 0) return `${label} ${isYou ? "lead" : "leads"} the pack by ${formatMoney(premiumLead)} in premium`;
    return `${label} ${isYou ? "lead" : "leads"} the pack by ${items} ${items === 1 ? "item" : "items"}${premiumLead > 0 ? ` (${formatMoney(premiumLead)})` : ""}`;
  }
  const ahead = ranked.filter((r) => r.rank !== null && r.rank < (me.rank as number));
  const target = ahead[ahead.length - 1];
  const items = target.apps - me.apps + 1;
  const dollars = target.premium - me.premium;
  return `${label} ${isYou ? "are" : "is"} ${items} ${items === 1 ? "item" : "items"}${dollars > 0 ? ` (${formatMoney(dollars)})` : ""} from passing ${target.isViewer ? "you" : target.shortName} for #${target.rank}`;
}

export interface ContributionSlice {
  id: string;
  label: string;
  value: number;
  pct: number;
  isFocus: boolean;
}

export function lineLabel(parent: string): string {
  return parent;
}

/**
 * Office premium split by producer or by line. Totals always include every producer's (and owner's)
 * production; hidden owners and overflow roll into "Others", and Stealth Mode collapses teammates into one slice.
 */
export function buildContribution(input: {
  mode: "producer" | "line";
  team: readonly GameplanMember[];
  production: Map<string, MemberProduction>;
  viewer: { id: string; role?: string | null };
  focusId: string;
  settings: LeaderboardSettings;
  lines: string[];
  maxSlices?: number;
}): { slices: ContributionSlice[]; total: number } {
  const all = [...input.production.entries()];
  const total = all.reduce((s, [, p]) => s + p.premium, 0);
  const pct = (v: number) => (total > 0 ? (v / total) * 100 : 0);

  if (input.mode === "line") {
    const byLine = new Map<string, number>();
    for (const [, p] of all) for (const [line, b] of Object.entries(p.byLine)) byLine.set(line, (byLine.get(line) || 0) + b.premium);
    const order = [...input.lines, ...[...byLine.keys()].filter((l) => !input.lines.includes(l))];
    const slices = order
      .filter((l) => (byLine.get(l) || 0) > 0)
      .map((l) => ({ id: l, label: lineLabel(l), value: byLine.get(l) || 0, pct: pct(byLine.get(l) || 0), isFocus: false }));
    return { slices, total };
  }

  const byId = new Map(input.team.map((m) => [m.id, m]));
  const focusValue = input.production.get(input.focusId)?.premium || 0;
  const focusName = input.focusId === input.viewer.id ? "You" : memberName(byId.get(input.focusId));
  if (isStealthFor(input.settings, input.viewer.role)) {
    const rest = total - focusValue;
    const slices: ContributionSlice[] = [{ id: input.focusId, label: focusName, value: focusValue, pct: pct(focusValue), isFocus: true }];
    if (rest > 0) slices.push({ id: "teammates", label: "Teammates", value: rest, pct: pct(rest), isFocus: false });
    return { slices: slices.filter((s) => s.value > 0), total };
  }

  const showOwners = canSeeOwnerProduction(input.settings, input.viewer.role);
  const named: ContributionSlice[] = [];
  let others = 0;
  for (const [id, p] of all) {
    const m = byId.get(id);
    if (!m || (isOwnerLevelRole(m.role) && !showOwners && id !== input.viewer.id)) {
      others += p.premium;
      continue;
    }
    named.push({ id, label: id === input.viewer.id ? "You" : memberName(m), value: p.premium, pct: pct(p.premium), isFocus: id === input.focusId });
  }
  named.sort((a, b) => Number(b.isFocus) - Number(a.isFocus) || b.value - a.value);
  const max = Math.max(1, input.maxSlices ?? 5);
  const kept = named.slice(0, max);
  others += named.slice(max).reduce((s, x) => s + x.value, 0);
  if (others > 0) kept.push({ id: "others", label: "Others", value: others, pct: pct(others), isFocus: false });
  return { slices: kept.filter((s) => s.value > 0), total };
}

export interface StandingRow extends LeaderRow {
  /** Share of the Location's bound items / premium this month (0-100). */
  itemShare: number;
  premiumShare: number;
  /** "+2 items ahead of #2" / "2 items to pass #1" / "Tied for #1"; null for owner rows. */
  gap: string | null;
}

export interface FloorStandings {
  rows: StandingRow[];
  stealth: boolean;
  chase: string | null;
  totalApps: number;
  totalPremium: number;
  /** Production not shown as a row (owners hidden by owner_visible_on_leaderboards). */
  otherShare: { items: number; premium: number };
}

const itemsCopy = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;

/**
 * Floor Standings & Office Share: the Pack Leaderboard rows (Stealth Mode and owner visibility already applied)
 * with each row's share of the Location's bound items and premium and its gap to the next rank.
 */
export function buildFloorStandings(input: { leaderboard: PackLeaderboard; production: Map<string, MemberProduction> }): FloorStandings {
  const all = [...input.production.values()];
  const totalApps = all.reduce((s, p) => s + p.apps, 0);
  const totalPremium = all.reduce((s, p) => s + p.premium, 0);
  const share = (v: number, total: number) => (total > 0 ? finite((v / total) * 100) : 0);
  const ranked = input.leaderboard.rows.filter((r) => r.rank !== null);
  const gapFor = (r: LeaderRow): string | null => {
    if (r.rank === null || r.apps + r.premium <= 0) return null;
    if (r.rank === 1) {
      if (ranked.some((o) => o.id !== r.id && o.rank === 1)) return "Tied for #1";
      const runnerUp = ranked.find((o) => (o.rank as number) > 1);
      if (!runnerUp) return null;
      const lead = r.apps - runnerUp.apps;
      return lead > 0 ? `+${itemsCopy(lead)} ahead of #${runnerUp.rank}` : `Leads #${runnerUp.rank} on premium`;
    }
    const above = ranked.filter((o) => (o.rank as number) < (r.rank as number)).pop();
    return above ? `${itemsCopy(Math.max(1, above.apps - r.apps + 1))} to pass #${above.rank}` : null;
  };
  const rows = input.leaderboard.rows.map((r) => ({ ...r, itemShare: share(r.apps, totalApps), premiumShare: share(r.premium, totalPremium), gap: gapFor(r) }));
  const shownApps = rows.reduce((s, r) => s + r.apps, 0);
  const shownPremium = rows.reduce((s, r) => s + r.premium, 0);
  return {
    rows,
    stealth: input.leaderboard.stealth,
    chase: input.leaderboard.chase,
    totalApps,
    totalPremium,
    otherShare: { items: share(Math.max(0, totalApps - shownApps), totalApps), premium: share(Math.max(0, totalPremium - shownPremium), totalPremium) },
  };
}

// ---------------------------------------------------------------------------------------------------
// Role access & switcher
// ---------------------------------------------------------------------------------------------------

/** "self": producer locked to their own Gameplan. "switcher": owner/admin/manager (and the demo viewer). */
export type GameplanAccess = "self" | "switcher" | null;

export function gameplanAccess(role: string | null | undefined): GameplanAccess {
  if (role === "producer") return "self";
  if (isManagerLevelRole(role)) return "switcher";
  return null;
}

/** Active producers, plus owner/admin/manager members who write production (or carry a comp plan), in the Location. */
export function switcherMembers(input: {
  team: readonly GameplanMember[];
  officeId: string;
  production: Map<string, MemberProduction>;
}): GameplanMember[] {
  return input.team
    .filter((m) => !m.is_archived && (input.officeId === "all" || m.office_id === input.officeId))
    .filter((m) => m.role === "producer" || (isManagerLevelRole(m.role) && ((input.production.get(m.id)?.apps || 0) > 0 || !!m.comp_plan_id)))
    .sort((a, b) => Number(b.role === "producer") - Number(a.role === "producer") || memberName(a).localeCompare(memberName(b)));
}

/** Whose Gameplan renders. A producer always resolves to themselves, whatever was requested. */
export function resolveGameplanSubject(input: {
  access: GameplanAccess;
  viewerId: string;
  requestedId: string | null | undefined;
  allowedIds: readonly string[];
}): string | null {
  if (input.access === "self") return input.viewerId;
  if (input.access !== "switcher") return null;
  if (input.requestedId && input.allowedIds.includes(input.requestedId)) return input.requestedId;
  return input.allowedIds[0] ?? null;
}

/** Commission math is shown for your own Gameplan, or a teammate's only with team-commission access. */
export function canViewGameplanCommission(input: { access: GameplanAccess; viewerId: string; subjectId: string; canViewTeamComm: boolean }): boolean {
  if (input.subjectId === input.viewerId) return input.access !== null;
  return input.access === "switcher" && input.canViewTeamComm;
}

export function canCustomizeTargets(input: { access: GameplanAccess; canManageSettings: boolean }): boolean {
  return input.access === "switcher" && input.canManageSettings;
}

export type CompPlanFetchScope = { kind: "agency" } | { kind: "own"; planId: string } | { kind: "none" };

/** Which comp_plans rows the dashboard may load: every plan with team-commission access, else only your own. */
export function compPlanFetchScope(input: { canViewTeamComm: boolean; compPlanId: string | null | undefined }): CompPlanFetchScope {
  if (input.canViewTeamComm) return { kind: "agency" };
  return input.compPlanId ? { kind: "own", planId: input.compPlanId } : { kind: "none" };
}

const DASHBOARD_TAB_IDS: readonly DashboardTabId[] = [
  "dashboard", "gameplan", "agent", "ips", "performance", "commission", "weekly", "agency", "life", "ledger", "reports", "coaching", "settings", "feedback", "whatsnew", "training", "profile",
];

export function isDashboardTabId(v: unknown): v is DashboardTabId {
  return typeof v === "string" && (DASHBOARD_TAB_IDS as readonly string[]).includes(v);
}

/** Landing tab: an explicit `?tab=` wins; then owner -> Agent Dashboard, bookkeeper -> Commissions, producer -> My Gameplan. */
export function resolveDefaultDashboardTab(role: string | null | undefined, urlTab?: string | null): DashboardTabId {
  if (isDashboardTabId(urlTab)) return urlTab;
  if (role === "owner") return "agent";
  if (role === "bookkeeper") return "commission";
  if (role === "producer") return "gameplan";
  return "dashboard";
}

// ---------------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------------

export function formatMoney(n: number): string {
  const v = finite(num(n));
  return `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

/** "$2.4K", "$1.2M", "$850". */
export function formatCompactMoney(n: number): string {
  const v = Math.abs(finite(num(n)));
  const sign = num(n) < 0 ? "-" : "";
  if (v >= 1_000_000) return `${sign}$${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (v >= 1_000) return `${sign}$${(v / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return `${sign}$${Math.round(v)}`;
}

export function formatGoalValue(unit: "count" | "currency", n: number, compact = false): string {
  if (unit === "currency") return compact ? formatCompactMoney(n) : formatMoney(n);
  const v = finite(num(n));
  return Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 1 });
}
