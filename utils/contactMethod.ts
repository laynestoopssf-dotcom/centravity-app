// Contact Method on quotes / binds (policies.contact_method, migration 20261216000000).
//
// How the client was worked for this quote or bind: phone, text, email or other. Optional at log
// time; NULL means "not tracked" (every row logged before the column existed, or a quote saved
// without a pick). Separate from quote_origin / bound_origin, which record how the lead arrived.

export const CONTACT_METHODS = ["phone", "text", "email", "other"] as const;
export type ContactMethod = (typeof CONTACT_METHODS)[number];

export const CONTACT_METHOD_LABELS: Record<ContactMethod, string> = {
  phone: "Phone",
  text: "Text",
  email: "Email",
  other: "Other",
};

export function isContactMethod(v: unknown): v is ContactMethod {
  return typeof v === "string" && (CONTACT_METHODS as readonly string[]).includes(v);
}

/** Anything outside the four values (legacy text, '', undefined) reads as untracked. */
export function normalizeContactMethod(v: unknown): ContactMethod | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return isContactMethod(s) ? s : null;
}

/**
 * The method saved on a Quote -> Bound conversion: an explicit pick wins (the one-tap override),
 * otherwise the quote's own saved method carries forward. `undefined` = the user never touched the
 * pills; `null` = they cleared the pick on purpose.
 */
export function resolveBoundContactMethod(picked: ContactMethod | null | undefined, saved: unknown): ContactMethod | null {
  if (picked !== undefined) return picked;
  return normalizeContactMethod(saved);
}

// PostgREST "column does not exist" (42703) / "column not in schema cache" (PGRST204): the app can
// ship before migration 20261216000000 is applied, so every contact_method read and write degrades
// to the pre-column behaviour instead of failing the load or the log.
export function isMissingContactMethodColumn(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  const msg = error.message || "";
  return (error.code === "42703" || error.code === "PGRST204" || /column/i.test(msg)) && /contact_method/i.test(msg);
}

/** Drops contact_method from insert/update payloads for the pre-migration retry. */
export function withoutContactMethod<T extends Record<string, unknown>>(row: T): Omit<T, "contact_method"> {
  const { contact_method: _drop, ...rest } = row;
  return rest;
}

/** `row` as-is, or without contact_method on the pre-migration retry. */
export const contactPayload = <T extends Record<string, unknown>>(row: T, strip: boolean) => (strip ? withoutContactMethod(row) : row);

/** Runs a policies write; if the database doesn't have the column yet, retries once without it. */
export async function writeWithContactFallback<R extends { error: any }>(run: (strip: boolean) => PromiseLike<R>): Promise<R> {
  const first = await run(false);
  if (first.error && isMissingContactMethodColumn(first.error)) return run(true);
  return first;
}

// ---------------------------------------------------------------------------------------------------
// Reports: "Quotes & Binds by Contact Method"
// ---------------------------------------------------------------------------------------------------

export interface ContactMethodRow {
  status?: string | null;
  premium_amount?: number | string | null;
  contact_method?: string | null;
  /** true = this row is counted as a quote provided in the range. */
  quoted?: boolean;
  /** true = this row is counted as a bind in the range. */
  bound?: boolean;
}

export interface ContactMethodBucket {
  method: ContactMethod;
  label: string;
  quotes: number;
  /** % of tracked quotes (0 when nothing is tracked). */
  quoteShare: number;
  apps: number;
  premium: number;
  /** % of tracked binds. */
  bindShare: number;
  /** Bound / Quoted for this method (0 on a zero denominator, capped at 100). */
  closeRate: number;
}

export interface ContactMethodBreakdown {
  buckets: ContactMethodBucket[];
  trackedQuotes: number;
  trackedApps: number;
  trackedPremium: number;
  untrackedQuotes: number;
  untrackedApps: number;
  /** Bound / Quoted across tracked rows. */
  overallCloseRate: number;
}

const pct = (n: number, d: number) => (d > 0 ? (n / d) * 100 : 0);

export function contactMethodBreakdown(rows: readonly ContactMethodRow[]): ContactMethodBreakdown {
  const acc = Object.fromEntries(CONTACT_METHODS.map((m) => [m, { quotes: 0, apps: 0, premium: 0 }])) as Record<ContactMethod, { quotes: number; apps: number; premium: number }>;
  let untrackedQuotes = 0, untrackedApps = 0;
  for (const row of rows) {
    const method = normalizeContactMethod(row.contact_method);
    if (row.quoted) {
      if (method) acc[method].quotes++;
      else untrackedQuotes++;
    }
    if (row.bound) {
      if (method) {
        acc[method].apps++;
        acc[method].premium += Number(row.premium_amount) || 0;
      } else untrackedApps++;
    }
  }
  const trackedQuotes = CONTACT_METHODS.reduce((s, m) => s + acc[m].quotes, 0);
  const trackedApps = CONTACT_METHODS.reduce((s, m) => s + acc[m].apps, 0);
  const trackedPremium = CONTACT_METHODS.reduce((s, m) => s + acc[m].premium, 0);
  return {
    buckets: CONTACT_METHODS.map((method) => ({
      method,
      label: CONTACT_METHOD_LABELS[method],
      quotes: acc[method].quotes,
      quoteShare: pct(acc[method].quotes, trackedQuotes),
      apps: acc[method].apps,
      premium: acc[method].premium,
      bindShare: pct(acc[method].apps, trackedApps),
      closeRate: Math.min(100, pct(acc[method].apps, acc[method].quotes)),
    })),
    trackedQuotes,
    trackedApps,
    trackedPremium,
    untrackedQuotes,
    untrackedApps,
    overallCloseRate: Math.min(100, pct(trackedApps, trackedQuotes)),
  };
}

export interface ContactMethodQuery {
  agencyId: string;
  startIso: string;
  endIso: string;
  /** 'all' or a producer id. */
  userId: string;
  /** 'all' or an office id (filters on the policy's office). */
  officeId: string;
}

const isNewBusiness = (p: { product_line?: string | null; is_renewal?: boolean | null }) =>
  !p.is_renewal && p.product_line !== "Complex Resolution";

/**
 * Rows for contactMethodBreakdown over a date range: quotes provided = new-business policy rows
 * written in the range; binds = bound/issued new business whose bound_at is in the range. A policy
 * quoted and bound inside the same range counts once in each.
 */
export async function loadContactMethodRows(
  client: { from: (table: string) => any },
  q: ContactMethodQuery
): Promise<{ rows: ContactMethodRow[] } | { unavailable: true } | { error: string }> {
  const scoped = (query: any) => {
    let next = query.eq("agency_id", q.agencyId);
    if (q.userId !== "all") next = next.eq("user_id", q.userId);
    if (q.officeId !== "all") next = next.eq("office_id", q.officeId);
    return next;
  };
  const cols = "status, premium_amount, product_line, is_renewal, contact_method";
  const [quotes, binds] = await Promise.all([
    scoped(client.from("policies").select(cols)).gte("written_at", q.startIso).lte("written_at", q.endIso).limit(20000),
    scoped(client.from("policies").select(cols)).in("status", ["bound", "issued"]).gte("bound_at", q.startIso).lte("bound_at", q.endIso).limit(20000),
  ]);
  const error = quotes.error || binds.error;
  if (error) return isMissingContactMethodColumn(error) ? { unavailable: true } : { error: error.message || "Failed to load contact methods." };
  return {
    rows: [
      ...(quotes.data || []).filter(isNewBusiness).map((r: ContactMethodRow) => ({ ...r, quoted: true })),
      ...(binds.data || []).filter(isNewBusiness).map((r: ContactMethodRow) => ({ ...r, bound: true })),
    ],
  };
}
