// Dashboard boot loads (app/dashboard/page.tsx fetchDashboardData).
//
// The boot feed is the largest read the app makes: every activity and policy the agency logged this
// year. Only the columns the Scoreboard math reads are selected here. Ledger columns (ids, office_id,
// pivoted_to_line, logged_by, the E2EE client identifier ciphertext/IV/hash) are loaded by the Data
// Ledger's own query when that tab opens, and the issued-this-month commission query keeps the
// identifier columns CommissionTab decrypts for its statement.

export const DASHBOARD_ACTIVITY_COLUMNS = "user_id, activity_type, communication_method, logged_at";

export const DASHBOARD_POLICY_COLUMNS =
  "user_id, status, premium_amount, product_line, logged_at, written_at, bound_at, is_renewal";

export const DASHBOARD_ISSUED_POLICY_COLUMNS =
  "id, user_id, office_id, status, premium_amount, payment_cycle, product_line, logged_at, written_at, bound_at, issued_at, effective_date, client_identifier_hash, client_identifier_ciphertext, client_identifier_iv, is_renewal";

// Active Pipeline + Issued Archive rows (fetchPipeline): every column the pipeline's consumers read
// (DashboardTab incl. its client-side trigram search, Coaching, LogActivityModal's household bind, the
// Life pipeline, the bind tracker). Not agency_id / logged_by / customer_name / is_cross_sell.
// verify:phase10 checks this list against every field those consumers reference.
export const PIPELINE_POLICY_COLUMNS =
  "id, user_id, office_id, product_line, premium_amount, payment_cycle, status, logged_at, written_at, bound_at, issued_at, effective_date, is_renewal, notes, quote_origin, bound_origin, contact_method, billing_frequency, vul_target_premium, vul_non_commissionable_transfer, client_identifier_hash, client_identifier_trigrams, client_identifier_ciphertext, client_identifier_iv";

// Data Ledger: every column (the edit modal and "Logged by" chip read most of them) except the trigram
// search index, which only the Active Pipeline's search reads and is ~45% of a policy row.
export const LEDGER_POLICY_COLUMNS =
  "id, agency_id, user_id, office_id, customer_name, product_line, premium_amount, payment_cycle, is_cross_sell, status, logged_at, written_at, bound_at, issued_at, effective_date, is_renewal, notes, quote_origin, bound_origin, contact_method, billing_frequency, vul_target_premium, vul_non_commissionable_transfer, logged_by, client_identifier_hash, client_identifier_ciphertext, client_identifier_iv";
export const LEDGER_ACTIVITY_COLUMNS =
  "id, agency_id, user_id, office_id, activity_type, communication_method, pivoted_to_line, quote_origin, bound_origin, logged_at, logged_by, client_identifier_hash, client_identifier_ciphertext, client_identifier_iv";

type LoadError = { code?: string | null; message?: string | null; status?: number } | null | undefined;
type LoadResult<T> = { data: T | null; error: LoadError };

/** activities, production policies, issued policies, manual bonuses - in that order. */
export type DashboardLoadResults = [LoadResult<any[]>, LoadResult<any[]>, LoadResult<any[]>, LoadResult<any[]>];

export const DASHBOARD_LOAD_REUSE_MS = 15_000;

/** `YYYY-MM` in the browser's local calendar (the same month the MTD math uses for `new Date()`). */
export function localMonthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// 57014 = statement_timeout (the `authenticated` role is capped at 8s), PGRST003 = PostgREST timed
// out waiting for a pool connection, and supabase-js reports dropped connections as a plain
// "Failed to fetch" / "fetch failed" message with no code. Anything else (RLS, bad column) is not
// worth repeating.
export function isTransientLoadError(error: LoadError): boolean {
  if (!error) return false;
  if (error.code === "57014" || error.code === "PGRST003") return true;
  if (typeof error.status === "number" && error.status >= 500) return true;
  return /statement timeout|canceling statement|failed to fetch|fetch failed|network|timed out|load failed/i.test(error.message || "");
}

export async function loadWithRetry<T>(
  run: () => PromiseLike<LoadResult<T>>,
  { retries = 1, delayMs = 750 }: { retries?: number; delayMs?: number } = {},
): Promise<LoadResult<T>> {
  let result = await run();
  for (let attempt = 0; attempt < retries && isTransientLoadError(result.error); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
    result = await run();
  }
  return result;
}

// PostgREST serves every request from a small shared connection pool, so a burst of per-producer
// background requests on boot queues the Scoreboard's own loads behind it.
export async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}

// Scoreboard counters that come from `activities` only. Everything else in the stats object is
// derived from `policies` (or the onboarding baseline), so a failed activities load can keep the
// last good activity counters without touching premium/apps, and vice versa.
export const ACTIVITY_STAT_KEYS = [
  "todayTouches", "weekTouches", "monthTouches", "qtdTouches", "ytdTouches",
  "todayQuotes", "weekQuotes", "monthQuotes", "qtdQuotes", "ytdQuotes",
  "todayTexts", "weekTexts", "monthTexts",
  "todayInbound", "weekInbound", "monthInbound",
  "todayContacts", "weekContacts", "monthContacts", "qtdContacts", "ytdContacts",
  "todayCrossSell", "weekCrossSell", "monthCrossSell",
  "todayPivots", "monthPivots", "todayReviews", "monthReviews",
] as const;

export const AGENCY_ACTIVITY_STAT_KEYS = ["monthQuotes"] as const;

export function mergePartialLoad<T extends object>(
  prev: T,
  next: T,
  activityKeys: readonly string[],
  failed: { activities: boolean; policies: boolean },
): T {
  if (failed.activities && failed.policies) return prev;
  if (!failed.activities && !failed.policies) return next;
  const fromActivities = failed.activities ? prev : next;
  const fromPolicies = failed.policies ? prev : next;
  const merged: Record<string, unknown> = { ...(fromPolicies as Record<string, unknown>) };
  for (const key of activityKeys) {
    if (key in (fromActivities as object)) merged[key] = (fromActivities as Record<string, unknown>)[key];
  }
  return merged as T;
}
