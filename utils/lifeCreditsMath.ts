// =============================================================================
// Life Premium Credits (AEC 2.0) - pure, no I/O.
// -----------------------------------------------------------------------------
// A Life policy's annualized premium P is credited as it is COLLECTED, so how the client pays
// (policies.billing_frequency) decides how much of the first policy year lands in the issue year and how
// much spills into the next one. Issue month m: 1 = Jan .. 12 = Dec.
//
//   annual       100% in year, 0 carryover
//   semi_annual  m <= 6: 100% / 0;  m >= 7: 50% / 50%
//   quarterly    q = ceil((13 - m) / 3) quarters in year -> (q / 4) * P, carryover ((4 - q) / 4) * P
//   monthly      ((13 - m) / 12) * P in year, carryover ((m - 1) / 12) * P
//
// Total Life Premium Credits for `year` =
//     tracked carryover from Life policies issued in year - 1
//   + manual priorYearCarryoverAdjustment (for business that predates billing_frequency tracking - pre-migration
//     rows default to 'annual' precisely so they never double-count against this adjustment)
//   + the in-year portion of Life policies issued in `year`.
// =============================================================================

export const BILLING_FREQUENCIES = ["monthly", "quarterly", "semi_annual", "annual"] as const;
export type BillingFrequency = (typeof BILLING_FREQUENCIES)[number];

export const BILLING_FREQUENCY_OPTIONS: { value: BillingFrequency; label: string }[] = [
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "semi_annual", label: "Semi-Annual" },
  { value: "annual", label: "Annual" },
];

/** Default for NEW Life entries in the logging UI. (The DB default, 'annual', is only for legacy rows.) */
export const DEFAULT_NEW_LIFE_BILLING_FREQUENCY: BillingFrequency = "monthly";

export function normalizeBillingFrequency(v: unknown): BillingFrequency {
  return (BILLING_FREQUENCIES as readonly string[]).includes(v as string) ? (v as BillingFrequency) : "annual";
}

/**
 * A Life row's billing mode, reconciling the legacy payment_cycle toggle exactly like the
 * policies_sync_life_billing trigger: the column default 'annual' next to payment_cycle 'monthly' is a row
 * written before billing_frequency existed (or before the backfill ran), so it bills monthly.
 */
export function resolveLifeBillingFrequency(row: { billing_frequency?: string | null; payment_cycle?: string | null }): BillingFrequency {
  if ((BILLING_FREQUENCIES as readonly string[]).includes(row.billing_frequency as string)) {
    return row.billing_frequency === "annual" && row.payment_cycle === "monthly" ? "monthly" : (row.billing_frequency as BillingFrequency);
  }
  return row.payment_cycle === "monthly" ? "monthly" : "annual";
}

/** payment_cycle mirror of a Life billing mode: paid in full ('annual') vs installments ('monthly'). */
export function paymentCycleForBilling(frequency: BillingFrequency): "annual" | "monthly" {
  return frequency === "annual" ? "annual" : "monthly";
}

export interface FirstYearSplit {
  /** Premium collected (credited) in the issue year. */
  inYear: number;
  /** Remainder of the first policy year, collected in issue year + 1. */
  carryover: number;
}

/** First policy-year split of annualized premium P issued in month m (1-12). inYear + carryover === P. */
export function splitFirstYearPremium(annualizedPremium: number, issueMonth: number, frequency: BillingFrequency): FirstYearSplit {
  const P = Number.isFinite(annualizedPremium) && annualizedPremium > 0 ? annualizedPremium : 0;
  const m = Math.min(12, Math.max(1, Math.trunc(issueMonth) || 1));
  // Multiply before dividing so whole-dollar premiums stay exact (e.g. 1200 * 7 / 12 === 700).
  switch (frequency) {
    case "monthly":
      return { inYear: (P * (13 - m)) / 12, carryover: (P * (m - 1)) / 12 };
    case "quarterly": {
      const q = Math.ceil((13 - m) / 3);
      return { inYear: (P * q) / 4, carryover: (P * (4 - q)) / 4 };
    }
    case "semi_annual":
      return m <= 6 ? { inYear: P, carryover: 0 } : { inYear: P / 2, carryover: P / 2 };
    case "annual":
    default:
      return { inYear: P, carryover: 0 };
  }
}

export interface LifeCreditPolicy {
  premium_amount: number | string | null;
  billing_frequency?: string | null;
  /** policies.issued_at - only issued policies earn credits. */
  issued_at?: string | null;
  product_line?: string | null;
}

export interface LifeCreditsResult {
  year: number;
  /** Tracked carryover from Life policies issued in year - 1. */
  carryoverIntoYear: number;
  priorYearCarryoverAdjustment: number;
  /** In-year portion of Life policies issued in `year`. */
  collectedInYear: number;
  total: number;
  /** What this year's issues will carry into year + 1. */
  carryoverIntoNextYear: number;
  issuedPolicyCount: number;
}

/** Calendar year + month (1-12) of an issued_at timestamp, in the viewer's local time like the rest of the app. */
export function issueYearMonth(issuedAt: string): { year: number; month: number } | null {
  const d = new Date(issuedAt);
  if (Number.isNaN(d.getTime())) return null;
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

/**
 * @param isLife  decides the Life product category, e.g. (line) => resolveParentLine(line, lines) === "Life".
 *                Policies that aren't Life, or have no issued_at, are ignored.
 */
export function computeLifePremiumCredits(input: {
  policies: LifeCreditPolicy[];
  year: number;
  isLife: (productLine: string) => boolean;
  priorYearCarryoverAdjustment?: number;
}): LifeCreditsResult {
  const { year } = input;
  let carryoverIntoYear = 0;
  let collectedInYear = 0;
  let carryoverIntoNextYear = 0;
  let issuedPolicyCount = 0;

  for (const p of input.policies) {
    if (!p.issued_at || !input.isLife(p.product_line || "")) continue;
    const ym = issueYearMonth(p.issued_at);
    if (!ym || (ym.year !== year && ym.year !== year - 1)) continue;
    const split = splitFirstYearPremium(Number(p.premium_amount) || 0, ym.month, normalizeBillingFrequency(p.billing_frequency));
    if (ym.year === year - 1) {
      carryoverIntoYear += split.carryover;
    } else {
      collectedInYear += split.inYear;
      carryoverIntoNextYear += split.carryover;
      issuedPolicyCount++;
    }
  }

  const adj = Number(input.priorYearCarryoverAdjustment) || 0;
  return {
    year,
    carryoverIntoYear,
    priorYearCarryoverAdjustment: adj,
    collectedInYear,
    total: carryoverIntoYear + adj + collectedInYear,
    carryoverIntoNextYear,
    issuedPolicyCount,
  };
}

export interface LifeCreditPolicyRow extends LifeCreditPolicy {
  id?: string | null;
  status?: string | null;
  payment_cycle?: string | null;
  bound_at?: string | null;
  written_at?: string | null;
  logged_at?: string | null;
}

export interface LifeCreditSummary extends LifeCreditsResult {
  /** In-year credit if every bound/quoted Life policy issued in `asOfMonth`. */
  pendingInYear: number;
  pendingCarryover: number;
  /** Bound-only slice of pendingCarryover. */
  boundCarryover: number;
  boundCount: number;
}

/**
 * Everything the Agent Dashboard / Cockpit show about Life credits, from one policy list (duplicates by id are
 * collapsed, so a current-year fetch and an issued-since-last-year fetch can simply be concatenated).
 *   - issued rows earn by issued_at (falling back to bound/written/logged date for rows issued before
 *     issued_at was stamped) and their billing mode (resolveLifeBillingFrequency);
 *   - bound/quoted rows dated in `year` are the pipeline, priced as if they issued in `asOfMonth`.
 */
export function summarizeLifeCredits(input: {
  policies: LifeCreditPolicyRow[];
  year: number;
  /** 1-12. */
  asOfMonth: number;
  isLife: (productLine: string) => boolean;
  priorYearCarryoverAdjustment?: number;
}): LifeCreditSummary {
  const byId = new Map<string, LifeCreditPolicyRow>();
  const rows: LifeCreditPolicyRow[] = [];
  for (const p of input.policies) {
    if (p.id) byId.set(p.id, p);
    else rows.push(p);
  }
  rows.push(...byId.values());

  const issued: LifeCreditPolicy[] = [];
  let pendingInYear = 0;
  let pendingCarryover = 0;
  let boundCarryover = 0;
  let boundCount = 0;
  for (const p of rows) {
    if (!input.isLife(p.product_line || "")) continue;
    const frequency = resolveLifeBillingFrequency(p);
    const activityDate = p.bound_at || p.written_at || p.logged_at || null;
    if (p.status === "issued") {
      const issuedAt = p.issued_at || activityDate;
      if (issuedAt) issued.push({ premium_amount: p.premium_amount, billing_frequency: frequency, issued_at: issuedAt, product_line: p.product_line });
    } else if ((p.status === "bound" || p.status === "quoted") && activityDate && issueYearMonth(activityDate)?.year === input.year) {
      const split = splitFirstYearPremium(Number(p.premium_amount) || 0, input.asOfMonth, frequency);
      pendingInYear += split.inYear;
      pendingCarryover += split.carryover;
      if (p.status === "bound") {
        boundCarryover += split.carryover;
        boundCount++;
      }
    }
  }

  const credits = computeLifePremiumCredits({
    policies: issued,
    year: input.year,
    isLife: () => true,
    priorYearCarryoverAdjustment: input.priorYearCarryoverAdjustment,
  });
  return { ...credits, pendingInYear, pendingCarryover, boundCarryover, boundCount };
}
