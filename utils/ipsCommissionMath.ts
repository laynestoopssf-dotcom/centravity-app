// =============================================================================
// IPS & Securities commission math - pure, no I/O.
// -----------------------------------------------------------------------------
// Rates in IpsCommissionConfig, account / deposit overrides and rep plans are PERCENT (2.25 = 2.25%).
// The Roam multiplier and office existing-book rates are DECIMAL (0.0015 = 0.15%), as stored.
//
// Upfront     every purchase (lump sum on its funded_date, each monthly draft in its month) at the tier its own
//             gross amount falls in (cliff, not blended), on its eligible dollars. Deposit override > account
//             override > schedule.
// Eligible    non_commissionable_amount is consumed first-in, first-out by the account's lump sums (funded_date,
//             then id - the same order as ips_office_new_money_totals). It earns no commission, New Money or
//             Roam Credits. Drafts are always eligible.
// Trails      month M: eligible balance at the end of M x annual trail % / 12 while the account is open in M.
// Advisory    quarter Q: annual fee on the eligible balance at the end of the active span (flat_annual tier or
//             balance x tier %, or the account's custom_annual_trail_rate), / 4, x days active / days in Q.
// VUL         first policy year only, collected per billing frequency from the issue month. Collected premium
//             fills the target first (target_rate), then the excess (excess_rate). The non-commissionable
//             transfer comes off the premium before either.
// Roam        eligible IPS New Money x multiplier. VUL never counts.
// =============================================================================

import {
  accountDraftForMonth,
  accountOpenInMonth,
  eligibleDepositAmounts,
  fullYearWindow,
  monthIndex,
  monthIndexOf,
  newMoneyInWindow,
  ytdWindow,
  type IpsAccount,
  type IpsAccountType,
  type IpsData,
  type IpsDeposit,
  type IpsSchedule,
  type IpsWindow,
} from "./ipsMath";
import { issueYearMonth, resolveLifeBillingFrequency, type BillingFrequency } from "./lifeCreditsMath";

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round2 = (n: number) => Math.round(n * 100) / 100;

// ---- licensing --------------------------------------------------------------------------------------

export interface IpsAgencySettings {
  ips_enabled?: boolean | null;
  ips_license_series_6_63?: boolean | null;
  ips_license_variable_products?: boolean | null;
  ips_license_advisory_65?: boolean | null;
  ips_roam_credit_multiplier?: number | string | null;
  ips_commission_config?: unknown;
}

export interface IpsLicensing {
  enabled: boolean;
  /** Brokerage, IRAs & 529s (Series 6 / 63). */
  series663: boolean;
  /** Variable Life & Annuities. */
  variableProducts: boolean;
  /** Fee-Based Advisory (Series 65 / IAR). */
  advisory65: boolean;
  /** IPS Production tab: master on and at least one license. */
  productionUnlocked: boolean;
  /** VUL target / excess commission in Life. */
  vulSplit: boolean;
  /** Decimal Roam Credits per $1 of eligible IPS New Money (0 when IPS is off). */
  roamMultiplier: number;
}

export const DEFAULT_IPS_ROAM_MULTIPLIER = 0.03;

export function resolveIpsLicensing(agency: IpsAgencySettings | null | undefined): IpsLicensing {
  const enabled = agency?.ips_enabled === true;
  const series663 = enabled && agency?.ips_license_series_6_63 === true;
  const variableProducts = enabled && agency?.ips_license_variable_products === true;
  const advisory65 = enabled && agency?.ips_license_advisory_65 === true;
  const productionUnlocked = series663 || variableProducts || advisory65;
  const rawMultiplier = agency?.ips_roam_credit_multiplier;
  const multiplier = rawMultiplier === null || rawMultiplier === undefined || rawMultiplier === "" ? DEFAULT_IPS_ROAM_MULTIPLIER : clamp(num(rawMultiplier), 0, 1);
  return {
    enabled,
    series663,
    variableProducts,
    advisory65,
    productionUnlocked,
    vulSplit: variableProducts,
    roamMultiplier: productionUnlocked ? multiplier : 0,
  };
}

// ---- schedules --------------------------------------------------------------------------------------

export const IPS_COMP_SCHEDULES = [
  "retail_fund_breakpoints",
  "education_529_breakpoints",
  "trail_only_12b1",
  "annuity_upfront",
  "advisory_aum",
  "zero_comp",
] as const;
export type IpsCompSchedule = (typeof IPS_COMP_SCHEDULES)[number];

export const IPS_COMP_SCHEDULE_LABELS: Record<IpsCompSchedule, string> = {
  retail_fund_breakpoints: "Retail Fund Breakpoints",
  education_529_breakpoints: "529 Breakpoints",
  trail_only_12b1: "Trail Only (12b-1)",
  annuity_upfront: "Annuity Upfront",
  advisory_aum: "Advisory AUM Fee",
  zero_comp: "No Commission (Cash / NAV)",
};

export function isCompSchedule(v: unknown): v is IpsCompSchedule {
  return (IPS_COMP_SCHEDULES as readonly string[]).includes(v as string);
}

export function defaultCompScheduleFor(accountType: IpsAccountType | string): IpsCompSchedule {
  switch (accountType) {
    case "education_529":
      return "education_529_breakpoints";
    case "plan_401k":
      return "trail_only_12b1";
    case "variable_annuity":
      return "annuity_upfront";
    case "advisory_brokerage":
      return "advisory_aum";
    default:
      return "retail_fund_breakpoints";
  }
}

/** Schedules an account type may use (mirrors ips_comp_schedule_allowed in the database). */
export function compSchedulesForAccountType(accountType: IpsAccountType | string): IpsCompSchedule[] {
  switch (accountType) {
    case "variable_annuity":
      return ["annuity_upfront", "zero_comp"];
    case "advisory_brokerage":
      return ["advisory_aum", "zero_comp"];
    case "education_529":
      return ["education_529_breakpoints", "trail_only_12b1", "zero_comp"];
    case "plan_401k":
      return ["trail_only_12b1", "retail_fund_breakpoints", "zero_comp"];
    default:
      return ["retail_fund_breakpoints", "trail_only_12b1", "advisory_aum", "zero_comp"];
  }
}

/** Account types the agency's licenses allow, in display order. */
export function accountTypesForLicensing(licensing: IpsLicensing, all: readonly (IpsAccountType | string)[]): (IpsAccountType | string)[] {
  return all.filter((t) => {
    if (t === "variable_annuity") return licensing.variableProducts;
    if (t === "advisory_brokerage") return licensing.advisory65;
    return licensing.series663;
  });
}

/** Schedules selectable for an account type under the agency's licenses. */
export function compSchedulesForLicensing(accountType: IpsAccountType | string, licensing: IpsLicensing): IpsCompSchedule[] {
  return compSchedulesForAccountType(accountType).filter((s) => {
    if (s === "advisory_aum") return licensing.advisory65;
    if (s === "annuity_upfront") return licensing.variableProducts;
    return true;
  });
}

// ---- configuration ----------------------------------------------------------------------------------

export interface IpsTier {
  min: number;
  rate: number;
  /** Advisory only: a flat annual fee for this tier instead of the % rate. */
  flat_annual?: number | null;
}

export interface IpsCommissionConfig {
  retail_fund_breakpoints: { upfront_tiers: IpsTier[]; trail_rate: number };
  education_529_breakpoints: { upfront_tiers: IpsTier[]; trail_rate: number };
  trail_only_12b1: { upfront_rate: number; trail_rate: number };
  annuity_upfront: { upfront_rate: number; trail_rate: number };
  advisory_aum: { fee_tiers: IpsTier[] };
  vul: { target_rate: number; excess_rate: number };
}

export const DEFAULT_IPS_COMMISSION_CONFIG: IpsCommissionConfig = {
  retail_fund_breakpoints: {
    upfront_tiers: [
      { min: 0, rate: 2.25 },
      { min: 25000, rate: 2.03 },
      { min: 50000, rate: 1.69 },
      { min: 100000, rate: 1.24 },
      { min: 250000, rate: 1.01 },
      { min: 500000, rate: 0.79 },
      { min: 750000, rate: 0.56 },
      { min: 1000000, rate: 0.45 },
    ],
    trail_rate: 0.15,
  },
  education_529_breakpoints: {
    upfront_tiers: [
      { min: 0, rate: 2.25 },
      { min: 25000, rate: 2.03 },
      { min: 50000, rate: 1.69 },
      { min: 100000, rate: 1.24 },
      { min: 250000, rate: 1.01 },
      { min: 500000, rate: 0 },
    ],
    trail_rate: 0.15,
  },
  trail_only_12b1: { upfront_rate: 0, trail_rate: 0.15 },
  annuity_upfront: { upfront_rate: 3, trail_rate: 0 },
  advisory_aum: {
    fee_tiers: [
      { min: 0, rate: 0, flat_annual: 63 },
      { min: 15000, rate: 0.4375 },
      { min: 100000, rate: 0.4 },
      { min: 500000, rate: 0.3375 },
      { min: 1000000, rate: 0.25 },
    ],
  },
  vul: { target_rate: 30, excess_rate: 4 },
};

const pct = (v: unknown, fallback: number) => {
  if (v === null || v === undefined || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, 0, 100) : fallback;
};

/** Sorted by min, distinct mins (last one wins), first tier starts at $0. Falls back when nothing valid remains. */
export function normalizeTiers(raw: unknown, fallback: IpsTier[], allowFlat: boolean): IpsTier[] {
  if (!Array.isArray(raw)) return fallback.map((t) => ({ ...t }));
  const byMin = new Map<number, IpsTier>();
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const r = t as Record<string, unknown>;
    const min = Number(r.min);
    const rate = Number(r.rate ?? 0);
    if (!Number.isFinite(min) || min < 0 || !Number.isFinite(rate)) continue;
    const tier: IpsTier = { min, rate: clamp(rate, 0, 100) };
    if (allowFlat && r.flat_annual !== null && r.flat_annual !== undefined && r.flat_annual !== "") {
      const flat = Number(r.flat_annual);
      if (Number.isFinite(flat) && flat >= 0) tier.flat_annual = flat;
    }
    byMin.set(min, tier);
  }
  const tiers = [...byMin.values()].sort((a, b) => a.min - b.min);
  if (!tiers.length) return fallback.map((t) => ({ ...t }));
  tiers[0] = { ...tiers[0], min: 0 };
  return tiers;
}

export function normalizeIpsCommissionConfig(raw: unknown): IpsCommissionConfig {
  const src = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, Record<string, unknown> | undefined>;
  const d = DEFAULT_IPS_COMMISSION_CONFIG;
  const obj = (k: string) => (src[k] && typeof src[k] === "object" ? (src[k] as Record<string, unknown>) : {});
  const retail = obj("retail_fund_breakpoints");
  const edu = obj("education_529_breakpoints");
  const trailOnly = obj("trail_only_12b1");
  const annuity = obj("annuity_upfront");
  const advisory = obj("advisory_aum");
  const vul = obj("vul");
  return {
    retail_fund_breakpoints: {
      upfront_tiers: normalizeTiers(retail.upfront_tiers, d.retail_fund_breakpoints.upfront_tiers, false),
      trail_rate: pct(retail.trail_rate, d.retail_fund_breakpoints.trail_rate),
    },
    education_529_breakpoints: {
      upfront_tiers: normalizeTiers(edu.upfront_tiers, d.education_529_breakpoints.upfront_tiers, false),
      trail_rate: pct(edu.trail_rate, d.education_529_breakpoints.trail_rate),
    },
    trail_only_12b1: {
      upfront_rate: pct(trailOnly.upfront_rate, d.trail_only_12b1.upfront_rate),
      trail_rate: pct(trailOnly.trail_rate, d.trail_only_12b1.trail_rate),
    },
    annuity_upfront: {
      upfront_rate: pct(annuity.upfront_rate, d.annuity_upfront.upfront_rate),
      trail_rate: pct(annuity.trail_rate, d.annuity_upfront.trail_rate),
    },
    advisory_aum: { fee_tiers: normalizeTiers(advisory.fee_tiers, d.advisory_aum.fee_tiers, true) },
    vul: {
      target_rate: pct(vul.target_rate, d.vul.target_rate),
      excess_rate: pct(vul.excess_rate, d.vul.excess_rate),
    },
  };
}

/** Cliff lookup: the highest tier whose min the amount reaches. */
export function tierFor(tiers: IpsTier[], amount: number): IpsTier {
  let hit = tiers[0] ?? { min: 0, rate: 0 };
  for (const t of tiers) if (amount >= t.min) hit = t;
  return hit;
}

/** Schedule upfront % for one purchase of `grossAmount` (no overrides). */
export function scheduleUpfrontRate(schedule: IpsCompSchedule | string, grossAmount: number, config: IpsCommissionConfig): number {
  switch (schedule) {
    case "retail_fund_breakpoints":
      return tierFor(config.retail_fund_breakpoints.upfront_tiers, grossAmount).rate;
    case "education_529_breakpoints":
      return tierFor(config.education_529_breakpoints.upfront_tiers, grossAmount).rate;
    case "trail_only_12b1":
      return config.trail_only_12b1.upfront_rate;
    case "annuity_upfront":
      return config.annuity_upfront.upfront_rate;
    default:
      return 0;
  }
}

/** Schedule annual trail % (advisory fees are separate; see advisoryAnnualFee). */
export function scheduleTrailRate(schedule: IpsCompSchedule | string, config: IpsCommissionConfig): number {
  switch (schedule) {
    case "retail_fund_breakpoints":
      return config.retail_fund_breakpoints.trail_rate;
    case "education_529_breakpoints":
      return config.education_529_breakpoints.trail_rate;
    case "trail_only_12b1":
      return config.trail_only_12b1.trail_rate;
    case "annuity_upfront":
      return config.annuity_upfront.trail_rate;
    default:
      return 0;
  }
}

const isSet = (v: unknown) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));

/** Upfront % for a purchase: deposit override > account override > schedule tier for the purchase's gross amount. */
export function upfrontRateFor(
  account: Pick<IpsAccount, "comp_schedule" | "account_type" | "custom_upfront_rate">,
  grossAmount: number,
  config: IpsCommissionConfig,
  depositOverride?: number | string | null
): number {
  if (isSet(depositOverride)) return clamp(num(depositOverride), 0, 100);
  if (isSet(account.custom_upfront_rate)) return clamp(num(account.custom_upfront_rate), 0, 100);
  return scheduleUpfrontRate(compScheduleOf(account), grossAmount, config);
}

/** Annual trail % on a non-advisory account: account override > schedule. */
export function annualTrailRateFor(account: Pick<IpsAccount, "comp_schedule" | "account_type" | "custom_annual_trail_rate">, config: IpsCommissionConfig): number {
  const schedule = compScheduleOf(account);
  if (schedule === "advisory_aum") return 0;
  if (isSet(account.custom_annual_trail_rate)) return clamp(num(account.custom_annual_trail_rate), 0, 100);
  return scheduleTrailRate(schedule, config);
}

/** Annual advisory fee ($) on `balance`: account override % > tier (flat or %). */
export function advisoryAnnualFee(
  balance: number,
  config: IpsCommissionConfig,
  account?: Pick<IpsAccount, "custom_annual_trail_rate"> | null
): number {
  if (!(balance > 0)) return 0;
  if (account && isSet(account.custom_annual_trail_rate)) return (balance * clamp(num(account.custom_annual_trail_rate), 0, 100)) / 100;
  const tier = tierFor(config.advisory_aum.fee_tiers, balance);
  if (tier.flat_annual !== null && tier.flat_annual !== undefined) return tier.flat_annual;
  return (balance * tier.rate) / 100;
}

export function compScheduleOf(account: Pick<IpsAccount, "comp_schedule" | "account_type">): IpsCompSchedule {
  return isCompSchedule(account.comp_schedule) ? account.comp_schedule : defaultCompScheduleFor(account.account_type);
}

// ---- purchases --------------------------------------------------------------------------------------

export interface IpsMoneyEvent {
  accountId: string;
  producerId: string;
  officeId: string | null;
  schedule: IpsCompSchedule;
  accountType: string;
  kind: "lump" | "draft";
  /** 'YYYY-MM-DD' (a draft is dated the 1st of its month). */
  date: string;
  month: number;
  gross: number;
  eligible: number;
  upfrontRate: number;
  upfront: number;
}

const group = <T extends { account_id: string }>(rows: T[]) => {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const list = m.get(r.account_id);
    if (list) list.push(r);
    else m.set(r.account_id, [r]);
  }
  return m;
};

const monthStart = (m: number) => `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}-01`;

/** Every purchase in the window with its eligible dollars and upfront commission. */
export function ipsMoneyEvents(data: IpsData, config: IpsCommissionConfig, w: IpsWindow): IpsMoneyEvent[] {
  const eligible = eligibleDepositAmounts(data);
  const accountsById = new Map(data.accounts.map((a) => [a.id, a]));
  const schedulesByAccount = group(data.schedules);
  const out: IpsMoneyEvent[] = [];
  const push = (a: IpsAccount, kind: "lump" | "draft", date: string, gross: number, elig: number, override?: number | string | null) => {
    const upfrontRate = upfrontRateFor(a, gross, config, override);
    out.push({
      accountId: a.id,
      producerId: a.producer_id,
      officeId: a.office_id,
      schedule: compScheduleOf(a),
      accountType: String(a.account_type),
      kind,
      date,
      month: monthIndexOf(date),
      gross,
      eligible: elig,
      upfrontRate,
      upfront: (elig * upfrontRate) / 100,
    });
  };
  for (const d of data.deposits) {
    if (d.funded_date < w.fromDate || d.funded_date > w.toDate) continue;
    const a = accountsById.get(d.account_id);
    if (!a) continue;
    push(a, "lump", d.funded_date, Math.max(0, num(d.amount)), eligible.get(d.id) ?? 0, d.custom_upfront_rate);
  }
  for (const a of data.accounts) {
    const sched = schedulesByAccount.get(a.id);
    if (!sched) continue;
    for (let m = w.firstMonth; m <= w.lastMonth; m++) {
      const draft = accountDraftForMonth(a, sched, m);
      if (draft > 0) push(a, "draft", monthStart(m), draft, draft);
    }
  }
  return out;
}

// ---- balances, trails, advisory ---------------------------------------------------------------------

/** Eligible dollars invested in the account through `throughDate` ('YYYY-MM-DD'; a month's draft lands on the 1st). */
export function accountBalanceThrough(
  account: IpsAccount,
  deposits: IpsDeposit[],
  schedules: IpsSchedule[],
  eligible: Map<string, number>,
  throughDate: string
): number {
  let total = 0;
  for (const d of deposits) if (d.account_id === account.id && d.funded_date <= throughDate) total += eligible.get(d.id) ?? 0;
  const last = monthIndexOf(throughDate);
  for (let m = monthIndexOf(account.opened_date); m <= last; m++) total += accountDraftForMonth(account, schedules, m);
  return total;
}

const dayNumber = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
};
export const daysInMonth = (m: number) => new Date(Date.UTC(Math.floor(m / 12), (m % 12) + 1, 0)).getUTCDate();
const monthEnd = (m: number) => `${monthStart(m).slice(0, 8)}${String(daysInMonth(m)).padStart(2, "0")}`;

export interface IpsQuarter {
  year: number;
  quarter: 1 | 2 | 3 | 4;
  start: string;
  end: string;
}

export function quarterOf(year: number, quarter: 1 | 2 | 3 | 4): IpsQuarter {
  const first = monthIndex(year, quarter * 3 - 2);
  return { year, quarter, start: monthStart(first), end: monthEnd(first + 2) };
}

/**
 * One quarter's advisory fee for an advisory_aum account, pro-rated by the days it was active up to `cutoff`
 * (defaults to the quarter end). The balance is taken at the end of the active span.
 */
export function advisoryQuarterFee(
  account: IpsAccount,
  deposits: IpsDeposit[],
  schedules: IpsSchedule[],
  eligible: Map<string, number>,
  config: IpsCommissionConfig,
  q: IpsQuarter,
  cutoff?: string
): { fee: number; balance: number; daysActive: number; daysInQuarter: number } {
  const daysInQuarter = dayNumber(q.end) - dayNumber(q.start) + 1;
  const zero = { fee: 0, balance: 0, daysActive: 0, daysInQuarter };
  if (compScheduleOf(account) !== "advisory_aum") return zero;
  const from = account.opened_date > q.start ? account.opened_date : q.start;
  let to = q.end;
  if (cutoff && cutoff < to) to = cutoff;
  if (account.closed_date && account.closed_date < to) to = account.closed_date;
  if (to < from) return zero;
  const daysActive = dayNumber(to) - dayNumber(from) + 1;
  const balance = accountBalanceThrough(account, deposits, schedules, eligible, to);
  const fee = (advisoryAnnualFee(balance, config, account) / 4) * (daysActive / daysInQuarter);
  return { fee, balance, daysActive, daysInQuarter };
}

/** One month's trail on a non-advisory account (balance at month end x annual % / 12), x `fraction` of the month. */
export function trailForMonth(
  account: IpsAccount,
  deposits: IpsDeposit[],
  schedules: IpsSchedule[],
  eligible: Map<string, number>,
  config: IpsCommissionConfig,
  m: number,
  fraction = 1
): { trail: number; balance: number } {
  const rate = annualTrailRateFor(account, config);
  if (!(rate > 0) || !accountOpenInMonth(account, m)) return { trail: 0, balance: 0 };
  const balance = accountBalanceThrough(account, deposits, schedules, eligible, monthEnd(m));
  return { trail: ((balance * rate) / 100 / 12) * fraction, balance };
}

// ---- agency revenue ---------------------------------------------------------------------------------

export interface IpsOfficeBooks {
  id?: string;
  ips_existing_trail_book?: number | string | null;
  ips_existing_trail_rate?: number | string | null;
  ips_existing_annuity_trail_book?: number | string | null;
  ips_existing_annuity_trail_rate?: number | string | null;
  ips_existing_advisory_aum_book?: number | string | null;
  ips_existing_advisory_blended_rate?: number | string | null;
}

export const DEFAULT_EXISTING_TRAIL_RATE = 0.0015;
export const DEFAULT_EXISTING_ANNUITY_TRAIL_RATE = 0.0015;
export const DEFAULT_EXISTING_ADVISORY_RATE = 0.004;

const rateOr = (v: unknown, fallback: number) => (isSet(v) ? clamp(num(v), 0, 1) : fallback);

export interface ExistingBookRevenue {
  trail: number;
  annuityTrail: number;
  advisory: number;
  total: number;
}

/** Annual revenue from the offices' existing books, counting only the books the agency's licenses cover. */
export function existingBookRevenue(offices: IpsOfficeBooks[], licensing: IpsLicensing): ExistingBookRevenue {
  let trail = 0;
  let annuityTrail = 0;
  let advisory = 0;
  for (const o of offices) {
    if (licensing.series663) trail += Math.max(0, num(o.ips_existing_trail_book)) * rateOr(o.ips_existing_trail_rate, DEFAULT_EXISTING_TRAIL_RATE);
    if (licensing.variableProducts)
      annuityTrail += Math.max(0, num(o.ips_existing_annuity_trail_book)) * rateOr(o.ips_existing_annuity_trail_rate, DEFAULT_EXISTING_ANNUITY_TRAIL_RATE);
    if (licensing.advisory65)
      advisory += Math.max(0, num(o.ips_existing_advisory_aum_book)) * rateOr(o.ips_existing_advisory_blended_rate, DEFAULT_EXISTING_ADVISORY_RATE);
  }
  return { trail, annuityTrail, advisory, total: trail + annuityTrail + advisory };
}

export interface IpsRevenueSummary {
  /** Upfront commission on purchases Jan 1 .. asOf. */
  upfront: number;
  /** New-account trails Jan 1 .. asOf (current month pro-rated by day). */
  trails: number;
  /** Advisory fees Jan 1 .. asOf (current quarter pro-rated by day). */
  advisory: number;
  /** trails + advisory. */
  ongoing: number;
  existingBook: ExistingBookRevenue;
  /** upfront + ongoing + existing book (annual). */
  total: number;
  byAccount: Map<string, { upfront: number; trails: number; advisory: number; total: number }>;
}

/**
 * The agency's IPS revenue for `year` as of `asOf`. New-account money is year-to-date; the existing books are
 * annual (like renewal revenue). Advisory and trail lines only count when their license is on.
 */
export function computeIpsRevenue(input: {
  data: IpsData;
  config: IpsCommissionConfig;
  licensing: IpsLicensing;
  offices: IpsOfficeBooks[];
  year: number;
  asOf: Date;
}): IpsRevenueSummary {
  const { data, config, licensing, year, asOf } = input;
  const empty: IpsRevenueSummary = {
    upfront: 0,
    trails: 0,
    advisory: 0,
    ongoing: 0,
    existingBook: { trail: 0, annuityTrail: 0, advisory: 0, total: 0 },
    total: 0,
    byAccount: new Map(),
  };
  if (!licensing.productionUnlocked) return empty;

  const w = ytdWindow(year, asOf);
  const byAccount = new Map<string, { upfront: number; trails: number; advisory: number; total: number }>();
  const bump = (id: string, k: "upfront" | "trails" | "advisory", v: number) => {
    const row = byAccount.get(id) ?? { upfront: 0, trails: 0, advisory: 0, total: 0 };
    row[k] += v;
    row.total += v;
    byAccount.set(id, row);
  };

  let upfront = 0;
  for (const e of ipsMoneyEvents(data, config, w)) {
    upfront += e.upfront;
    bump(e.accountId, "upfront", e.upfront);
  }

  const eligible = eligibleDepositAmounts(data);
  const depsBy = group(data.deposits);
  const schBy = group(data.schedules);
  const asOfIso = w.toDate;
  const asOfMonth = w.lastMonth;
  let trails = 0;
  let advisory = 0;
  for (const a of data.accounts) {
    const deps = depsBy.get(a.id) ?? [];
    const sch = schBy.get(a.id) ?? [];
    if (compScheduleOf(a) === "advisory_aum") {
      if (!licensing.advisory65) continue;
      for (const qn of [1, 2, 3, 4] as const) {
        const q = quarterOf(year, qn);
        if (q.start > asOfIso) break;
        const fee = advisoryQuarterFee(a, deps, sch, eligible, config, q, asOfIso).fee;
        advisory += fee;
        bump(a.id, "advisory", fee);
      }
      continue;
    }
    for (let m = w.firstMonth; m <= w.lastMonth; m++) {
      const fraction = m === asOfMonth && asOfIso < monthEnd(m) ? Number(asOfIso.slice(8, 10)) / daysInMonth(m) : 1;
      const t = trailForMonth(a, deps, sch, eligible, config, m, fraction).trail;
      trails += t;
      if (t) bump(a.id, "trails", t);
    }
  }

  const existingBook = existingBookRevenue(input.offices, licensing);
  return {
    upfront,
    trails,
    advisory,
    ongoing: trails + advisory,
    existingBook,
    total: upfront + trails + advisory + existingBook.total,
    byAccount,
  };
}

/** Schedules that pay nothing upfront, so their commission reads as an ongoing run-rate first. */
export const ZERO_UPFRONT_SCHEDULES: readonly IpsCompSchedule[] = ["advisory_aum", "trail_only_12b1"];
export const isZeroUpfrontSchedule = (schedule: IpsCompSchedule | string) => (ZERO_UPFRONT_SCHEDULES as readonly string[]).includes(schedule);

export interface IpsRunRate {
  schedule: IpsCompSchedule;
  /** Eligible balance at the as-of date. */
  balance: number;
  /** Ongoing $/yr at today's balance: advisory fee (tiered) or trail (balance x annual %). 0 once closed. */
  annual: number;
  quarterly: number;
}

export interface IpsRunRateSummary {
  byAccount: Map<string, IpsRunRate>;
  advisoryAnnual: number;
  trailAnnual: number;
  /** advisoryAnnual + trailAnnual. */
  annual: number;
}

/**
 * Forward-looking ongoing commission at the as-of balance (the year's last day for a past year). Advisory
 * only counts with the Series 65 license, mirroring computeIpsRevenue.
 */
export function computeIpsRunRates(input: { data: IpsData; config: IpsCommissionConfig; licensing: IpsLicensing; year: number; asOf: Date }): IpsRunRateSummary {
  const { data, config, licensing, year, asOf } = input;
  const byAccount = new Map<string, IpsRunRate>();
  let advisoryAnnual = 0;
  let trailAnnual = 0;
  if (!licensing.productionUnlocked) return { byAccount, advisoryAnnual, trailAnnual, annual: 0 };

  const asOfIso = ytdWindow(year, asOf).toDate;
  const eligible = eligibleDepositAmounts(data);
  const depsBy = group(data.deposits);
  const schBy = group(data.schedules);
  for (const a of data.accounts) {
    const schedule = compScheduleOf(a);
    const terminal = a.closed_date ? a.closed_date <= asOfIso : a.status === "closed" || a.status === "transferred";
    const open = a.opened_date <= asOfIso && !terminal;
    const balance = open ? accountBalanceThrough(a, depsBy.get(a.id) ?? [], schBy.get(a.id) ?? [], eligible, asOfIso) : 0;
    let annual = 0;
    if (schedule === "advisory_aum") {
      if (licensing.advisory65) annual = advisoryAnnualFee(balance, config, a);
      advisoryAnnual += annual;
    } else {
      annual = (balance * annualTrailRateFor(a, config)) / 100;
      trailAnnual += annual;
    }
    byAccount.set(a.id, { schedule, balance, annual, quarterly: annual / 4 });
  }
  return { byAccount, advisoryAnnual, trailAnnual, annual: advisoryAnnual + trailAnnual };
}

// ---- Roam Credits -----------------------------------------------------------------------------------

export interface IpsRoamCredits {
  ytdNewMoney: number;
  fullYearNewMoney: number;
  /** Earned through asOf. */
  earned: number;
  /** Projected full year (scheduled drafts through Dec 31). */
  projected: number;
  /** projected - earned. */
  remaining: number;
  multiplier: number;
}

export const ipsRoamCreditsFor = (eligibleNewMoney: number, multiplier: number) => Math.max(0, eligibleNewMoney) * Math.max(0, multiplier);

/** IPS Roam Credits: eligible IPS New Money x multiplier, no caps. All zero when IPS is off. */
export function computeIpsRoamCredits(data: IpsData, licensing: IpsLicensing, year: number, asOf: Date = new Date()): IpsRoamCredits {
  const multiplier = licensing.roamMultiplier;
  if (!licensing.productionUnlocked || !(multiplier > 0)) {
    return { ytdNewMoney: 0, fullYearNewMoney: 0, earned: 0, projected: 0, remaining: 0, multiplier: 0 };
  }
  const ytdNewMoney = newMoneyInWindow(data, ytdWindow(year, asOf)).total;
  const fullYearNewMoney = newMoneyInWindow(data, fullYearWindow(year)).total;
  const earned = ipsRoamCreditsFor(ytdNewMoney, multiplier);
  const projected = ipsRoamCreditsFor(fullYearNewMoney, multiplier);
  return { ytdNewMoney, fullYearNewMoney, earned, projected, remaining: Math.max(0, projected - earned), multiplier };
}

// ---- VUL --------------------------------------------------------------------------------------------

export interface VulPolicyRow {
  id?: string | null;
  user_id?: string | null;
  office_id?: string | null;
  status?: string | null;
  product_line?: string | null;
  premium_amount?: number | string | null;
  billing_frequency?: string | null;
  payment_cycle?: string | null;
  issued_at?: string | null;
  vul_target_premium?: number | string | null;
  vul_non_commissionable_transfer?: number | string | null;
}

export interface VulInstallment {
  month: number;
  /** Commissionable premium collected this installment. */
  collected: number;
  atTarget: number;
  excess: number;
  commission: number;
}

const INSTALLMENTS: Record<BillingFrequency, number> = { monthly: 12, quarterly: 4, semi_annual: 2, annual: 1 };

/** First-policy-year installments of an issued VUL policy, with the target / excess split. */
export function vulInstallments(policy: VulPolicyRow, rates: IpsCommissionConfig["vul"]): VulInstallment[] {
  if (policy.status && policy.status !== "issued") return [];
  if (!policy.issued_at) return [];
  const ym = issueYearMonth(policy.issued_at);
  if (!ym) return [];
  const commissionable = Math.max(0, num(policy.premium_amount) - Math.max(0, num(policy.vul_non_commissionable_transfer)));
  if (!(commissionable > 0)) return [];
  const target = isSet(policy.vul_target_premium) ? Math.min(commissionable, Math.max(0, num(policy.vul_target_premium))) : commissionable;
  const n = INSTALLMENTS[resolveLifeBillingFrequency(policy)];
  const step = 12 / n;
  const each = commissionable / n;
  const first = monthIndex(ym.year, ym.month);
  const out: VulInstallment[] = [];
  let filled = 0;
  for (let i = 0; i < n; i++) {
    const atTarget = Math.max(0, Math.min(each, target - filled));
    filled += atTarget;
    const excess = each - atTarget;
    out.push({
      month: first + i * step,
      collected: each,
      atTarget,
      excess,
      commission: (atTarget * rates.target_rate) / 100 + (excess * rates.excess_rate) / 100,
    });
  }
  return out;
}

export interface VulTotals {
  collected: number;
  commission: number;
}

/** VUL premium collected and gross commission in months [firstMonth, lastMonth]. */
export function vulTotalsInMonths(
  policies: VulPolicyRow[],
  rates: IpsCommissionConfig["vul"],
  firstMonth: number,
  lastMonth: number,
  filter?: (p: VulPolicyRow) => boolean
): VulTotals {
  let collected = 0;
  let commission = 0;
  for (const p of policies) {
    if (filter && !filter(p)) continue;
    for (const inst of vulInstallments(p, rates)) {
      if (inst.month < firstMonth || inst.month > lastMonth) continue;
      collected += inst.collected;
      commission += inst.commission;
    }
  }
  return { collected, commission };
}

// ---- rep payouts ------------------------------------------------------------------------------------

export const REP_COMP_BUCKETS = ["funds", "annuities", "vul", "advisory", "trails"] as const;
export type RepCompBucket = (typeof REP_COMP_BUCKETS)[number];

export const REP_COMP_BUCKET_LABELS: Record<RepCompBucket, string> = {
  funds: "Mutual Funds / 529 / Brokerage",
  annuities: "Variable Annuities",
  vul: "Variable Universal Life",
  advisory: "Advisory AUM",
  trails: "Ongoing 12b-1 Trails",
};

export type RepCompMode = "split" | "flat";
export interface RepBucketPlan {
  mode: RepCompMode;
  rate: number;
}
export type RepCompPlan = Record<RepCompBucket, RepBucketPlan>;

export const DEFAULT_REP_COMP_PLAN: RepCompPlan = {
  funds: { mode: "split", rate: 50 },
  annuities: { mode: "split", rate: 50 },
  vul: { mode: "split", rate: 50 },
  advisory: { mode: "split", rate: 50 },
  trails: { mode: "split", rate: 50 },
};

export function normalizeRepCompPlan(raw: unknown): RepCompPlan {
  const src = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out = {} as RepCompPlan;
  for (const b of REP_COMP_BUCKETS) {
    const v = (src[b] && typeof src[b] === "object" ? src[b] : {}) as Record<string, unknown>;
    const mode: RepCompMode = v.mode === "flat" ? "flat" : "split";
    out[b] = { mode, rate: pct(v.rate, DEFAULT_REP_COMP_PLAN[b].rate) };
  }
  return out;
}

export interface IpsRepMember {
  id: string;
  role?: string | null;
  is_registered_rep?: boolean | null;
  is_iar_authorized?: boolean | null;
  is_archived?: boolean | null;
}

export const isIpsOwner = (m: Pick<IpsRepMember, "role">) => m.role === "owner";

/** Owner or an active, non-bookkeeper Registered Rep: the only people IPS / VUL can be credited to. */
export function isIpsEligibleRep(m: IpsRepMember | null | undefined): boolean {
  if (!m || m.is_archived) return false;
  return m.role === "owner" || (m.is_registered_rep === true && m.role !== "bookkeeper");
}

/** IAR authorization only counts for a Registered Rep at an agency with the advisory license. */
export function isIarAuthorized(m: IpsRepMember | null | undefined, licensing: IpsLicensing): boolean {
  return !!m && licensing.advisory65 && isIpsEligibleRep(m) && (m.role === "owner" || m.is_iar_authorized === true);
}

/** Which payout buckets a member can earn under the agency's licenses. */
export function repBucketAccess(m: IpsRepMember | null | undefined, licensing: IpsLicensing): Record<RepCompBucket, boolean> {
  const ok = licensing.enabled && isIpsEligibleRep(m);
  const iar = ok && isIarAuthorized(m, licensing);
  const owner = ok && m?.role === "owner";
  return {
    funds: ok && licensing.series663,
    annuities: ok && licensing.variableProducts,
    vul: ok && licensing.vulSplit,
    advisory: ok && licensing.advisory65 && iar,
    trails: ok && (owner ? licensing.series663 || licensing.variableProducts : iar && (licensing.series663 || licensing.variableProducts)),
  };
}

export interface RepPayoutLine {
  bucket: RepCompBucket;
  /** Agency commission on this rep's business in the bucket for the period. */
  agencyCommission: number;
  /** Funded new money (funds / annuities), commissionable premium (VUL) or average balance (advisory / trails). */
  base: number;
  payout: number;
  mode: RepCompMode;
  rate: number;
  allowed: boolean;
}

export interface RepPayout {
  memberId: string;
  isOwner: boolean;
  /** No plan configured (non-owner): payouts are $0 until an owner/admin sets one. */
  missingPlan: boolean;
  /** Not the owner and not an active Registered Rep: everything is $0. */
  unlicensed: boolean;
  lines: RepPayoutLine[];
  agencyCommission: number;
  payout: number;
}

/**
 * One member's IPS & Securities payout for calendar month `month` (1-12) of `year`.
 *   upfront (funds / annuities)  purchases funded in the month (lump sums on funded_date, drafts in their month)
 *   advisory                     the quarter's pro-rated fee, landing in the quarter's last month
 *   trails                       the month's trail accrual
 *   VUL                          installments collected in the month
 * split = rate % of the agency commission; flat = rate % of funded new money / collected premium, or an annual
 * rate % of the balance for advisory (/4 per quarter, pro-rated) and trails (/12 per month).
 * The owner's figures are their own production (agency revenue), never payroll.
 */
export function computeRepIpsPayout(input: {
  member: IpsRepMember;
  plan: RepCompPlan | null;
  licensing: IpsLicensing;
  config: IpsCommissionConfig;
  data: IpsData;
  vulPolicies: VulPolicyRow[];
  year: number;
  month: number;
}): RepPayout {
  const { member, licensing, config, year, month } = input;
  const isOwner = member.role === "owner";
  const access = repBucketAccess(member, licensing);
  const unlicensed = !isIpsEligibleRep(member);
  const plan = isOwner ? null : input.plan;
  const missingPlan = !isOwner && !plan;

  const m = monthIndex(year, month);
  const mine: IpsData = (() => {
    const accounts = input.data.accounts.filter((a) => a.producer_id === member.id);
    const ids = new Set(accounts.map((a) => a.id));
    return { accounts, deposits: input.data.deposits.filter((d) => ids.has(d.account_id)), schedules: input.data.schedules.filter((s) => ids.has(s.account_id)) };
  })();
  const eligibleAll = eligibleDepositAmounts(input.data);
  const depsBy = group(mine.deposits);
  const schBy = group(mine.schedules);
  const monthWindow: IpsWindow = { firstMonth: m, lastMonth: m, fromDate: monthStart(m), toDate: monthEnd(m) };

  const sums: Record<RepCompBucket, { agency: number; base: number; flatPayout: number }> = {
    funds: { agency: 0, base: 0, flatPayout: 0 },
    annuities: { agency: 0, base: 0, flatPayout: 0 },
    vul: { agency: 0, base: 0, flatPayout: 0 },
    advisory: { agency: 0, base: 0, flatPayout: 0 },
    trails: { agency: 0, base: 0, flatPayout: 0 },
  };
  const flatRate = (b: RepCompBucket) => (plan && plan[b].mode === "flat" ? plan[b].rate : 0);

  for (const e of ipsMoneyEvents(mine, config, monthWindow)) {
    if (e.schedule === "advisory_aum") continue;
    const b: RepCompBucket = e.accountType === "variable_annuity" ? "annuities" : "funds";
    sums[b].agency += e.upfront;
    sums[b].base += e.eligible;
    sums[b].flatPayout += (e.eligible * flatRate(b)) / 100;
  }

  const quarterEndMonth = month % 3 === 0;
  for (const a of mine.accounts) {
    const deps = depsBy.get(a.id) ?? [];
    const sch = schBy.get(a.id) ?? [];
    if (compScheduleOf(a) === "advisory_aum") {
      if (!quarterEndMonth) continue;
      const q = quarterOf(year, (month / 3) as 1 | 2 | 3 | 4);
      const r = advisoryQuarterFee(a, deps, sch, eligibleAll, config, q);
      sums.advisory.agency += r.fee;
      sums.advisory.base += r.balance;
      sums.advisory.flatPayout += ((r.balance * flatRate("advisory")) / 100 / 4) * (r.daysInQuarter ? r.daysActive / r.daysInQuarter : 0);
      continue;
    }
    const t = trailForMonth(a, deps, sch, eligibleAll, config, m);
    sums.trails.agency += t.trail;
    if (accountOpenInMonth(a, m)) {
      const balance = t.balance || accountBalanceThrough(a, deps, sch, eligibleAll, monthEnd(m));
      sums.trails.base += balance;
      sums.trails.flatPayout += (balance * flatRate("trails")) / 100 / 12;
    }
  }

  for (const p of input.vulPolicies) {
    if (p.user_id !== member.id) continue;
    for (const inst of vulInstallments(p, config.vul)) {
      if (inst.month !== m) continue;
      sums.vul.agency += inst.commission;
      sums.vul.base += inst.collected;
      sums.vul.flatPayout += (inst.collected * flatRate("vul")) / 100;
    }
  }

  const lines: RepPayoutLine[] = REP_COMP_BUCKETS.map((b) => {
    const allowed = access[b];
    const s = sums[b];
    const mode: RepCompMode = plan ? plan[b].mode : "split";
    const rate = isOwner ? 100 : plan ? plan[b].rate : 0;
    let payout = 0;
    if (allowed && !unlicensed) {
      if (isOwner) payout = s.agency;
      else if (plan) payout = mode === "flat" ? s.flatPayout : (s.agency * plan[b].rate) / 100;
    }
    return { bucket: b, agencyCommission: allowed ? s.agency : 0, base: s.base, payout: round2(payout), mode, rate, allowed };
  });
  const agencyCommission = lines.reduce((t, l) => t + l.agencyCommission, 0);
  return {
    memberId: member.id,
    isOwner,
    missingPlan,
    unlicensed,
    lines,
    agencyCommission,
    payout: round2(lines.reduce((t, l) => t + l.payout, 0)),
  };
}

/** Staff IPS payroll vs the owner's own IPS production (kept out of payroll). */
export function summarizeIpsPayroll(payouts: RepPayout[]): { staffPayroll: number; ownerProduction: number } {
  let staffPayroll = 0;
  let ownerProduction = 0;
  for (const p of payouts) {
    if (p.isOwner) ownerProduction += p.payout;
    else staffPayroll += p.payout;
  }
  return { staffPayroll: round2(staffPayroll), ownerProduction: round2(ownerProduction) };
}
