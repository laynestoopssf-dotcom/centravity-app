// =============================================================================
// IPS Production math - pure, no I/O.
// -----------------------------------------------------------------------------
// IPS New Money for a year = lump-sum deposits funded in the window
//                          + for each calendar month M in the window, the monthly_amount of every schedule
//                            active in M (start <= M and (end is null or end >= M)) on an account that was
//                            opened by M and not closed/transferred BEFORE M.
// A month's systematic draft counts from the first day of that month.
//
// This is New Money only. Nothing here reads or produces policies rows, so IPS can never touch insurance
// Bound App counts (Team Scoreboard) or commissions (Team Commissions) - a VUL's Life app is its policies row,
// its New Money is the linked ips_accounts row, and each is counted exactly once in its own engine.
//
// All dates are 'YYYY-MM-DD' strings and are compared as calendar values (no Date/timezone round-trip), so a
// draft month can never shift because of the viewer's timezone.
// =============================================================================

export const IPS_ACCOUNT_TYPES = [
  "roth_ira",
  "traditional_ira",
  "rollover_ira",
  "sep_simple_ira",
  "advisory_brokerage",
  "education_529",
  "vul",
  "other",
] as const;
export type IpsAccountType = (typeof IPS_ACCOUNT_TYPES)[number];

export const IPS_ACCOUNT_TYPE_LABELS: Record<IpsAccountType, string> = {
  roth_ira: "Roth IRA",
  traditional_ira: "Traditional IRA",
  rollover_ira: "Rollover IRA",
  sep_simple_ira: "SEP / SIMPLE IRA",
  advisory_brokerage: "Advisory / Brokerage",
  education_529: "529 Education",
  vul: "VUL",
  other: "Other",
};

export const IPS_STATUSES = ["active", "paused", "closed", "transferred"] as const;
export type IpsStatus = (typeof IPS_STATUSES)[number];

export interface IpsAccount {
  id: string;
  agency_id: string;
  office_id: string | null;
  producer_id: string;
  client_reference: string;
  account_type: IpsAccountType | string;
  status: IpsStatus | string;
  opened_date: string;
  closed_date: string | null;
  linked_policy_id: string | null;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface IpsDeposit {
  id: string;
  account_id: string;
  amount: number | string;
  funded_date: string;
  notes?: string | null;
}

export interface IpsSchedule {
  id: string;
  account_id: string;
  monthly_amount: number | string;
  effective_start_month: string;
  effective_end_month: string | null;
}

export interface IpsData {
  accounts: IpsAccount[];
  deposits: IpsDeposit[];
  schedules: IpsSchedule[];
}

// ---- calendar helpers -------------------------------------------------------------------------------

/** Months since year 0 for a 'YYYY-MM-DD' (or 'YYYY-MM') string. */
export function monthIndexOf(date: string): number {
  const [y, m] = date.slice(0, 7).split("-").map(Number);
  return y * 12 + (m - 1);
}

export const monthIndex = (year: number, month1to12: number) => year * 12 + (month1to12 - 1);

/** 'YYYY-MM-DD' for a local Date (never toISOString - that's UTC and can be tomorrow in the evening). */
export function toIsoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 'YYYY-MM' -> 'YYYY-MM-01'. */
export const firstOfMonth = (yyyyMm: string) => `${yyyyMm.slice(0, 7)}-01`;

const amt = (v: number | string | null | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// ---- core rules -------------------------------------------------------------------------------------

/** True when the account can draft in month M: opened by M and not closed/transferred before M began. */
export function accountOpenInMonth(account: Pick<IpsAccount, "opened_date" | "closed_date">, m: number): boolean {
  if (monthIndexOf(account.opened_date) > m) return false;
  return !account.closed_date || monthIndexOf(account.closed_date) >= m;
}

export function scheduleActiveInMonth(s: Pick<IpsSchedule, "effective_start_month" | "effective_end_month">, m: number): boolean {
  return monthIndexOf(s.effective_start_month) <= m && (s.effective_end_month == null || monthIndexOf(s.effective_end_month) >= m);
}

/** Systematic draft collected for one account in month M. */
export function accountDraftForMonth(account: IpsAccount, schedules: IpsSchedule[], m: number): number {
  if (!accountOpenInMonth(account, m)) return 0;
  let total = 0;
  for (const s of schedules) if (s.account_id === account.id && scheduleActiveInMonth(s, m)) total += amt(s.monthly_amount);
  return total;
}

// ---- windows ----------------------------------------------------------------------------------------

export interface IpsWindow {
  /** Inclusive month-index range; empty when lastMonth < firstMonth. */
  firstMonth: number;
  lastMonth: number;
  /** Inclusive 'YYYY-MM-DD' range for deposits / opened dates. */
  fromDate: string;
  toDate: string;
}

export function fullYearWindow(year: number): IpsWindow {
  return { firstMonth: monthIndex(year, 1), lastMonth: monthIndex(year, 12), fromDate: `${year}-01-01`, toDate: `${year}-12-31` };
}

/** Jan 1 .. asOf, clipped to `year` (a past year is the full year; a future year is empty). */
export function ytdWindow(year: number, asOf: Date): IpsWindow {
  const full = fullYearWindow(year);
  const asOfIso = toIsoDate(asOf);
  if (asOf.getFullYear() > year) return full;
  if (asOf.getFullYear() < year) return { ...full, lastMonth: full.firstMonth - 1, toDate: `${year - 1}-12-31` };
  return { ...full, lastMonth: monthIndex(year, asOf.getMonth() + 1), toDate: asOfIso };
}

/** Month used for "current" run-rate: asOf's month in the current year, Dec of a past year, Jan of a future year. */
export function referenceMonth(year: number, asOf: Date): number {
  if (asOf.getFullYear() > year) return monthIndex(year, 12);
  if (asOf.getFullYear() < year) return monthIndex(year, 1);
  return monthIndex(year, asOf.getMonth() + 1);
}

export interface NewMoneyBreakdown {
  lumpSum: number;
  systematic: number;
  total: number;
}

export function newMoneyInWindow(data: IpsData, w: IpsWindow): NewMoneyBreakdown {
  let lumpSum = 0;
  for (const d of data.deposits) if (d.funded_date >= w.fromDate && d.funded_date <= w.toDate) lumpSum += amt(d.amount);

  const schedulesByAccount = groupByAccount(data.schedules);
  let systematic = 0;
  for (const a of data.accounts) {
    const sched = schedulesByAccount.get(a.id);
    if (!sched) continue;
    for (let m = w.firstMonth; m <= w.lastMonth; m++) systematic += accountDraftForMonth(a, sched, m);
  }
  return { lumpSum, systematic, total: lumpSum + systematic };
}

/** Sum of active monthly drafts in month M across accounts open in M ($/mo). */
export function monthlyRunRate(data: IpsData, m: number): number {
  const schedulesByAccount = groupByAccount(data.schedules);
  let rate = 0;
  for (const a of data.accounts) {
    const sched = schedulesByAccount.get(a.id);
    if (sched) rate += accountDraftForMonth(a, sched, m);
  }
  return rate;
}

function groupByAccount<T extends { account_id: string }>(rows: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(r.account_id);
    if (list) list.push(r);
    else out.set(r.account_id, [r]);
  }
  return out;
}

// ---- KPI summary ------------------------------------------------------------------------------------

export interface IpsKpis {
  year: number;
  ytd: NewMoneyBreakdown;
  fullYear: NewMoneyBreakdown;
  /** Full-year minus YTD: drafts still scheduled (plus any future-dated deposits) through Dec 31. */
  remainingProjected: number;
  /** Accounts with opened_date in Jan 1 .. asOf of `year`. */
  accountsOpenedYtd: number;
  accountsOpenedFullYear: number;
  /** $/mo active in the reference month (see referenceMonth). */
  activeMonthlyRunRate: number;
  /** activeMonthlyRunRate * 12 - the annualized carryover preview into year + 1. */
  nextYearAnnualizedCarryover: number;
  /** Exact drafts scheduled for year + 1 from today's schedules (differs from the preview when a future rate change exists). */
  nextYearScheduled: number;
}

export function computeIpsKpis(data: IpsData, year: number, asOf: Date = new Date()): IpsKpis {
  const ytdW = ytdWindow(year, asOf);
  const fullW = fullYearWindow(year);
  const ytd = newMoneyInWindow(data, ytdW);
  const fullYear = newMoneyInWindow(data, fullW);
  const runRate = monthlyRunRate(data, referenceMonth(year, asOf));
  const nextYearScheduled = newMoneyInWindow({ ...data, deposits: [] }, fullYearWindow(year + 1)).systematic;
  const openedIn = (w: IpsWindow) => data.accounts.filter((a) => a.opened_date >= w.fromDate && a.opened_date <= w.toDate).length;
  return {
    year,
    ytd,
    fullYear,
    remainingProjected: fullYear.total - ytd.total,
    accountsOpenedYtd: openedIn(ytdW),
    accountsOpenedFullYear: openedIn(fullW),
    activeMonthlyRunRate: runRate,
    nextYearAnnualizedCarryover: runRate * 12,
    nextYearScheduled,
  };
}

// ---- filtering & per-account rows -------------------------------------------------------------------

/** Narrows accounts (and their deposits/schedules) by office and/or credited rep. 'all' / null = no filter. */
export function filterIpsData(data: IpsData, filter: { officeId?: string | null; producerId?: string | null }): IpsData {
  const office = filter.officeId && filter.officeId !== "all" ? filter.officeId : null;
  const producer = filter.producerId && filter.producerId !== "all" ? filter.producerId : null;
  if (!office && !producer) return data;
  const accounts = data.accounts.filter((a) => (!office || a.office_id === office) && (!producer || a.producer_id === producer));
  const ids = new Set(accounts.map((a) => a.id));
  return {
    accounts,
    deposits: data.deposits.filter((d) => ids.has(d.account_id)),
    schedules: data.schedules.filter((s) => ids.has(s.account_id)),
  };
}

export interface IpsAccountRow {
  account: IpsAccount;
  /** $/mo active in the reference month. */
  currentMonthly: number;
  /** Open-ended (or latest) schedule's rate and start, for the "Update Monthly Contribution" default. */
  latestSchedule: IpsSchedule | null;
  yearLumpSumYtd: number;
  yearSystematicYtd: number;
  yearTotalYtd: number;
  lifetimeDeposits: number;
}

export function summarizeAccounts(data: IpsData, year: number, asOf: Date = new Date()): IpsAccountRow[] {
  const ytdW = ytdWindow(year, asOf);
  const fullW = fullYearWindow(year);
  const ref = referenceMonth(year, asOf);
  const depByAcct = groupByAccount(data.deposits);
  const schByAcct = groupByAccount(data.schedules);
  return data.accounts.map((account) => {
    const deps = depByAcct.get(account.id) || [];
    const sched = schByAcct.get(account.id) || [];
    let yearLumpSumYtd = 0;
    let lifetimeDeposits = 0;
    for (const d of deps) {
      lifetimeDeposits += amt(d.amount);
      if (d.funded_date >= fullW.fromDate && d.funded_date <= ytdW.toDate) yearLumpSumYtd += amt(d.amount);
    }
    let yearSystematicYtd = 0;
    for (let m = ytdW.firstMonth; m <= ytdW.lastMonth; m++) yearSystematicYtd += accountDraftForMonth(account, sched, m);
    const latestSchedule = sched.length
      ? sched.reduce((best, s) => (monthIndexOf(s.effective_start_month) > monthIndexOf(best.effective_start_month) ? s : best))
      : null;
    return {
      account,
      currentMonthly: accountDraftForMonth(account, sched, ref),
      latestSchedule,
      yearLumpSumYtd,
      yearSystematicYtd,
      yearTotalYtd: yearLumpSumYtd + yearSystematicYtd,
      lifetimeDeposits,
    };
  });
}

/** Accounts worth listing for `year`: opened on/before Dec 31 and not closed before Jan 1. */
export function accountRelevantToYear(account: IpsAccount, year: number): boolean {
  if (account.opened_date > `${year}-12-31`) return false;
  return !account.closed_date || account.closed_date >= `${year}-01-01`;
}
