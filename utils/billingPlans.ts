// Beta 2.0 / Retail checkout planning. Pure: price ids come from the env object passed in, so the server
// (app/actions/stripeAdmin.ts) and scripts/verify/verify-beta2-cohorts.mts share the exact same rules.
import type Stripe from "stripe";

export type CohortTier = "internal" | "beta_1" | "beta_2" | "retail" | "vip_comp";
export type BillingInterval = "month" | "year";
/** beta_1 is only ever chosen by the server, from a database-verified cohort_tier = 'beta_1'. */
export type CheckoutOffer = "beta_2" | "retail" | "beta_1";

export const COHORT_TIERS: readonly CohortTier[] = ["internal", "beta_1", "beta_2", "retail", "vip_comp"];

/** Tiers the Beta 2.0 / Retail offer never applies to; their cohort is never changed by a subscription. */
export const LEGACY_TIERS: readonly CohortTier[] = ["internal", "beta_1", "vip_comp"];

export const COHORT_LABELS: Record<CohortTier, string> = {
  internal: "Internal",
  beta_1: "Beta 1.0 ($50)",
  beta_2: "Beta 2.0 ($79)",
  retail: "Retail ($129)",
  vip_comp: "VIP Comp ($0)",
};

/** Display copy only; Stripe charges whatever the configured Price ids say. */
export const OFFER_DISPLAY = {
  beta2Monthly: 79,
  beta2Annual: 790,
  retailMonthly: 129,
  retailSetup: 199,
  officeMonthly: 39,
  officeAnnual: 390,
} as const;

/** Beta 1.0 founders' plan. Kept out of OFFER_DISPLAY, which the public /api/cohort-status serves. */
export const BETA1_MONTHLY_DISPLAY = 50;

export const PRICE_ENV = {
  beta2Monthly: "STRIPE_PRICE_BETA2_MONTHLY",
  beta2Annual: "STRIPE_PRICE_BETA2_ANNUAL",
  officeMonthly: "STRIPE_PRICE_OFFICE_ADDON_MONTHLY",
  officeAnnual: "STRIPE_PRICE_OFFICE_ADDON_ANNUAL",
  retailMonthly: "STRIPE_PRICE_RETAIL_MONTHLY",
  retailSetup: "STRIPE_PRICE_RETAIL_SETUP",
  beta1Monthly: "STRIPE_PRICE_BETA1_MONTHLY",
} as const;

/** Pre-cohort price env vars: recognized on existing subscriptions, never used for a new checkout. */
export const LEGACY_PRICE_ENV = ["NEXT_PUBLIC_STRIPE_BETA_PRICE_ID", "NEXT_PUBLIC_STRIPE_STANDARD_PRICE_ID", "NEXT_PUBLIC_STRIPE_PRICE_ID", "STRIPE_PRICE_ID"] as const;

type Env = Record<string, string | undefined>;
export type PriceKey = keyof typeof PRICE_ENV;
export type PriceConfig = Record<PriceKey, string>;

export function readPriceConfig(env: Env): PriceConfig {
  const out = {} as PriceConfig;
  for (const key of Object.keys(PRICE_ENV) as PriceKey[]) out[key] = (env[PRICE_ENV[key]] || "").trim();
  return out;
}

export function legacyPriceIds(env: Env): string[] {
  return LEGACY_PRICE_ENV.map((name) => (env[name] || "").trim()).filter(Boolean);
}

/**
 * Every Price id a client payload may name without being rejected. Legacy ids and the Beta 1.0 $50 price are
 * excluded even if they're also set here: the $50 price is only ever chosen server-side for a beta_1 agency.
 */
export function checkoutPriceAllowlist(env: Env): Set<string> {
  const config = readPriceConfig(env);
  const blocked = new Set([...legacyPriceIds(env), config.beta1Monthly].filter(Boolean));
  return new Set(Object.values(config).filter((id) => id && !blocked.has(id)));
}

export function normalizeInterval(value: unknown): BillingInterval {
  return value === "year" ? "year" : "month";
}

/** Extra offices billed as add-ons: one office is included. Clamped so a bad payload can't create huge quantities. */
export function extraOfficeCount(officeCount: unknown): number {
  const n = Math.floor(Number(officeCount));
  if (!Number.isFinite(n)) return 0;
  return Math.min(Math.max(n - 1, 0), 99);
}

export function linePriceKeys(offer: CheckoutOffer, interval: BillingInterval, extraOffices: number): PriceKey[] {
  const keys: PriceKey[] =
    offer === "beta_2" ? [interval === "year" ? "beta2Annual" : "beta2Monthly"]
    : offer === "beta_1" ? ["beta1Monthly"]
    : ["retailMonthly", "retailSetup"];
  const officeInterval: BillingInterval = offer === "beta_2" ? interval : "month";
  if (extraOffices > 0) keys.push(officeInterval === "year" ? "officeAnnual" : "officeMonthly");
  return keys;
}

/** Env var names a checkout for this offer needs but doesn't have (names only, never values). */
export function missingPriceEnv(env: Env, offer: CheckoutOffer, interval: BillingInterval, extraOffices: number): string[] {
  const config = readPriceConfig(env);
  const legacy = new Set(legacyPriceIds(env));
  return linePriceKeys(offer, interval, extraOffices)
    .filter((key) => !config[key] || (key !== "beta1Monthly" && legacy.has(config[key])))
    .map((key) => PRICE_ENV[key]);
}

/** Full diagnostics for the super-admin card. */
export function billingEnvDiagnostics(env: Env) {
  const config = readPriceConfig(env);
  const legacy = new Set(legacyPriceIds(env));
  return {
    stripeSecretKey: Boolean((env.STRIPE_SECRET_KEY || "").trim()),
    webhookSecret: Boolean((env.STRIPE_WEBHOOK_SECRET || "").trim()),
    prices: (Object.keys(PRICE_ENV) as PriceKey[]).map((key) => ({
      env: PRICE_ENV[key],
      configured: Boolean(config[key]),
      reusesLegacyPrice: key !== "beta1Monthly" && Boolean(config[key]) && legacy.has(config[key]),
    })),
  };
}

const PRICE_FIELDS = ["priceId", "price", "price_id", "prices", "lineItems", "line_items", "plan", "planId", "plan_id"];

/**
 * The server decides every price. A payload that names a price outside the active allowlist (e.g. the Beta 1.0
 * $50 id) is rejected outright rather than silently ignored.
 */
export function rejectedClientPrices(body: unknown, env: Env): string[] {
  if (!body || typeof body !== "object") return [];
  const allow = checkoutPriceAllowlist(env);
  const found: string[] = [];
  const collect = (v: unknown) => {
    if (typeof v === "string") found.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      collect(o.price ?? o.priceId ?? o.price_id ?? o.id);
    }
  };
  const present = PRICE_FIELDS.filter((f) => (body as Record<string, unknown>)[f] != null);
  for (const field of present) collect((body as Record<string, unknown>)[field]);
  if (present.length > 0 && found.length === 0) return ["(unrecognized price payload)"];
  return found.filter((id) => !allow.has(id));
}

export interface CheckoutPlanInput {
  offer: CheckoutOffer;
  interval: BillingInterval;
  extraOffices: number;
  trialDays: number;
  requireCardUpfront: boolean;
  agencyId: string;
  customerId: string;
  successUrl: string;
  cancelUrl: string;
  /** Unix seconds. Stripe requires 30 min - 24 h from now. */
  expiresAt: number;
  /** beta_1 only: unix seconds of a still-running beta window, so the first charge waits until it ends. */
  trialEnd?: number | null;
  prices: PriceConfig;
}

export function buildCheckoutSessionParams(p: CheckoutPlanInput): Stripe.Checkout.SessionCreateParams {
  const keys = linePriceKeys(p.offer, p.interval, p.extraOffices);
  const line_items = keys.map((key) => ({
    price: p.prices[key],
    quantity: key === "officeMonthly" || key === "officeAnnual" ? p.extraOffices : 1,
  }));
  const metadata = { agency_id: p.agencyId, cohort_tier: p.offer };
  const params: Stripe.Checkout.SessionCreateParams = {
    mode: "subscription",
    customer: p.customerId,
    line_items,
    success_url: p.successUrl,
    cancel_url: p.cancelUrl,
    expires_at: p.expiresAt,
    metadata,
    subscription_data: { metadata },
  };
  if (p.offer === "beta_2" && p.trialDays > 0) {
    params.subscription_data!.trial_period_days = p.trialDays;
    if (p.requireCardUpfront) {
      params.payment_method_collection = "always";
    } else {
      params.payment_method_collection = "if_required";
      params.subscription_data!.trial_settings = { end_behavior: { missing_payment_method: "pause" } };
    }
  }
  if (p.offer === "beta_1") {
    params.payment_method_collection = "always";
    if (p.trialEnd) params.subscription_data!.trial_end = p.trialEnd;
  }
  return params;
}

/**
 * The cohort an agency should carry after a subscription sync. Grandfathered / internal / comped agencies keep
 * their tier no matter what the subscription says; otherwise the checkout's own metadata (or its price) decides.
 */
export function cohortAfterSubscription(
  currentTier: string | null | undefined,
  subscription: { metadata?: Record<string, string> | null; priceIds: string[] },
  env: Env
): CohortTier | null {
  const current = COHORT_TIERS.includes(currentTier as CohortTier) ? (currentTier as CohortTier) : null;
  if (current && LEGACY_TIERS.includes(current)) return current;
  const meta = subscription.metadata?.cohort_tier;
  if (meta === "beta_2" || meta === "retail") return meta;
  const config = readPriceConfig(env);
  if (subscription.priceIds.some((id) => id && (id === config.beta2Monthly || id === config.beta2Annual))) return "beta_2";
  if (subscription.priceIds.some((id) => id && id === config.retailMonthly)) return "retail";
  return current;
}

/** Statuses that grant full platform access. */
export function hasSubscriptionAccess(status: string | null | undefined): boolean {
  return status === "active" || status === "trialing";
}

/** Statuses that still hold a subscription (and, for beta_2, a founding seat). */
export const LIVE_SUBSCRIPTION_STATUSES = ["trialing", "active", "past_due", "unpaid", "paused", "incomplete"] as const;

/** Centravity-managed plans: never billed through Stripe, so there is no Checkout or Customer Portal for them. */
export const BILLING_EXEMPT_TIERS: readonly CohortTier[] = ["internal", "vip_comp"];

/** A real Stripe customer id. Anything else in stripe_customer_id (blank, placeholder text) has no portal. */
export function isStripeCustomerId(value: unknown): value is string {
  return typeof value === "string" && /^cus_[A-Za-z0-9]+$/.test(value.trim());
}

/**
 * The single billing button Settings -> Billing shows:
 *   exempt   - Internal / VIP comp: no button, the "managed by Centravity" banner covers it.
 *   portal   - a real Stripe customer: Manage Billing opens the Customer Portal.
 *   checkout - no Stripe customer and no live subscription: Set Up Billing starts Checkout (the server prices it
 *              from the stored cohort_tier: $50 Beta 1.0, Beta 2.0 founding or Retail).
 *   support  - a live subscription without a usable customer id (data problem): neither flow can work.
 */
export type BillingCta = "exempt" | "portal" | "checkout" | "support";

export function billingCta(agency: { cohort_tier?: string | null; subscription_status?: string | null; stripe_customer_id?: string | null } | null | undefined): BillingCta {
  const tier = (agency?.cohort_tier || null) as CohortTier | null;
  if (tier && BILLING_EXEMPT_TIERS.includes(tier)) return "exempt";
  if (isStripeCustomerId(agency?.stripe_customer_id)) return "portal";
  const live = (LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(agency?.subscription_status || "");
  return live ? "support" : "checkout";
}

export interface Beta2Availability {
  active_cohort: "beta_2" | "retail";
  cap: number;
  claimed: number;
  remaining: number;
  is_full: boolean;
  trial_days: number;
  overflow_behavior: "waitlist" | "retail";
}

export const AVAILABILITY_KEYS = ["active_cohort", "cap", "claimed", "remaining", "is_full", "trial_days", "overflow_behavior"] as const;

/** Strips anything but the seven public keys (defense in depth for the public endpoint). */
export function publicAvailability(raw: unknown): Beta2Availability | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
  return {
    active_cohort: r.active_cohort === "retail" ? "retail" : "beta_2",
    cap: num(r.cap),
    claimed: num(r.claimed),
    remaining: num(r.remaining),
    is_full: r.is_full === true,
    trial_days: num(r.trial_days),
    overflow_behavior: r.overflow_behavior === "retail" ? "retail" : "waitlist",
  };
}

/** What a new signup would be offered right now. */
export function currentOffer(a: Beta2Availability | null): CheckoutOffer | "waitlist" {
  if (!a) return "beta_2";
  if (a.active_cohort === "retail") return "retail";
  if (!a.is_full) return "beta_2";
  return a.overflow_behavior === "retail" ? "retail" : "waitlist";
}

export type SignupGate =
  | { mode: "invite" }
  | { mode: "self_serve"; offer: "beta_2" | "retail" }
  | { mode: "cohort_full" };

/**
 * Who may create an owner account at /signup. An approved waitlist invite always may. Without one, self-serve is
 * open while Beta 2.0 seats remain, once retail is active, or when a full cohort overflows to retail. A full cohort
 * that overflows to the waitlist closes it. Seats are only ever held at checkout (reserve_beta2_checkout), so this
 * gate is about the funnel, not the cap.
 */
export function signupGate(a: Beta2Availability | null, hasValidInvite: boolean): SignupGate {
  if (hasValidInvite) return { mode: "invite" };
  const offer = currentOffer(a);
  return offer === "waitlist" ? { mode: "cohort_full" } : { mode: "self_serve", offer: offer === "retail" ? "retail" : "beta_2" };
}
