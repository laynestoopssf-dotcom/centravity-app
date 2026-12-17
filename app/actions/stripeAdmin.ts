import "server-only";
import Stripe from "stripe";
import { supabaseAdmin } from "./supabaseAdmin";
import { publicError, sameOriginUrl } from "./actionSafety";
import type { CheckoutResult, CheckoutRequestBody } from "./billing.types";
import {
  billingCta,
  buildCheckoutSessionParams,
  cohortAfterSubscription,
  extraOfficeCount,
  isStripeCustomerId,
  LIVE_SUBSCRIPTION_STATUSES,
  missingPriceEnv,
  normalizeInterval,
  readPriceConfig,
  rejectedClientPrices,
  type CheckoutOffer,
} from "../../utils/billingPlans";
import { DEMO_READ_ONLY_MESSAGE, isPublicDemoViewer } from "./publicDemo";

// =============================================================================
// Shared Stripe billing core (server-only). Deliberately NOT marked
// "use server" — same reasoning as supabaseAdmin.ts/email.ts: this module
// exports plain helper functions and a client instance, imported by both
// app/actions/billing.ts (the Server Action the dashboard's Settings/Billing
// UI actually calls) and app/api/stripe/checkout/route.ts (a plain HTTP
// route wrapping the exact same core logic), so the checkout-session-creation
// rules live in exactly one place regardless of which caller triggers it.
//
// LAZY CLIENT — same load-bearing reason as every other admin client in this
// app (supabaseAdmin.ts, coaching.ts, email.ts): constructing eagerly at
// module load time means a missing STRIPE_SECRET_KEY throws before any
// caller's own try/catch has started, crossing the Server Action/Route
// Handler boundary uncaught.
//
// PRICING: every new Checkout Session is planned by utils/billingPlans.ts from
// the agency's cohort and the atomic seat reservation
// (public.reserve_beta2_checkout, migration 20261216020000). The Beta 1.0 $50
// price is only ever offered to an agency whose stored cohort_tier is beta_1
// (checked in the database and again here); existing $50 subscriptions keep
// syncing through syncSubscriptionToAgency below.
// =============================================================================

let cachedStripe: Stripe | null = null;

function getStripe(): Stripe {
  if (cachedStripe) return cachedStripe;

  const secretKey = process.env.STRIPE_SECRET_KEY || "";
  if (!secretKey) {
    console.error("[stripe] missing STRIPE_SECRET_KEY");
    throw new Error("Billing is misconfigured: missing Stripe credentials. Please contact support.");
  }

  // No explicit apiVersion pin — let the installed SDK use the version it
  // shipped against (Stripe's own default behavior), rather than hardcoding
  // a version string here that could silently drift out of sync with
  // whatever `stripe` package version package.json ends up on after a
  // future `npm update`.
  cachedStripe = new Stripe(secretKey);
  return cachedStripe;
}

/** Seat hold length; always longer than the Checkout Session it guards. */
export const CHECKOUT_HOLD_MINUTES = 35;
/** Stripe's minimum Checkout Session lifetime is 30 minutes. */
export const CHECKOUT_SESSION_SECONDS = 31 * 60;

// Builds default Checkout redirect URLs from NEXT_PUBLIC_APP_URL when a
// caller doesn't supply its own successUrl/cancelUrl. Settings is a tab
// inside /dashboard (there is no /dashboard/settings route).
export function resolveDefaultRedirectUrls(): { successUrl: string; cancelUrl: string } | null {
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "").trim().replace(/\/+$/, "");
  if (!appUrl) return null;
  return {
    successUrl: `${appUrl}/dashboard?checkout=success`,
    cancelUrl: `${appUrl}/dashboard?checkout=cancelled`,
  };
}

export interface BillingContext {
  ok: true;
  ownerId: string;
  email: string | null;
  agencyId: string;
  agencyName: string;
  stripeCustomerId: string | null;
  officeCount: number;
  openCheckoutSessionId: string | null;
  cohortTier: string | null;
  betaExpiresAt: string | null;
}

export type BillingContextResult = BillingContext | { ok: false; error: string };

// Re-derives the caller's identity + agency from their own session, mirroring
// the same "never trust a client-supplied id" rule as onboarding.ts's
// authenticateCaller/getCallerAgencyContext. Shared by both the Server Action
// and the plain HTTP routes so a client can never request a checkout session
// (or a plan change) on behalf of an agency it doesn't actually own.
export async function resolveBillingContext(
  accessToken: string | undefined
): Promise<BillingContextResult> {
  if (!accessToken) return { ok: false, error: "Unauthorized: missing session." };

  const { data: authUser, error: authError } = await supabaseAdmin.auth.getUser(accessToken);
  if (authError || !authUser?.user) {
    console.error("[stripe] failed to authenticate caller", authError);
    return { ok: false, error: "Unauthorized: invalid session." };
  }
  if (await isPublicDemoViewer(authUser.user)) {
    return { ok: false, error: DEMO_READ_ONLY_MESSAGE };
  }

  const { data: profile, error: profileError } = await supabaseAdmin
    .from("profiles")
    .select("agency_id, role, is_archived")
    .eq("id", authUser.user.id)
    .maybeSingle();

  if (profileError) {
    console.error("[stripe] failed to look up caller profile", profileError);
    return { ok: false, error: publicError("stripeAdmin", profileError, "Could not load your account.") };
  }

  if (!profile?.agency_id) {
    return { ok: false, error: "No agency found for this account yet — finish onboarding first." };
  }

  if (profile.is_archived) {
    return { ok: false, error: "Your agency account access has been deactivated." };
  }

  // Billing is deliberately owner-only — a producer or manager hitting this
  // (e.g. by guessing the route) must never be able to change the agency's
  // subscription.
  if (profile.role !== "owner") {
    return { ok: false, error: "Only the agency owner can manage billing." };
  }

  // "*" so Manage Billing keeps working on a database that predates checkout_session_id (20261216020000).
  const { data: agency, error: agencyError } = await supabaseAdmin
    .from("agencies")
    .select("*")
    .eq("id", profile.agency_id)
    .maybeSingle();

  if (agencyError || !agency) {
    console.error("[stripe] failed to look up agency", agencyError);
    return { ok: false, error: agencyError ? publicError("stripeAdmin", agencyError, "Could not load your agency.") : "Agency not found." };
  }

  const { count: officeCount } = await supabaseAdmin
    .from("offices")
    .select("id", { count: "exact", head: true })
    .eq("agency_id", agency.id);

  return {
    ok: true,
    ownerId: authUser.user.id,
    email: authUser.user.email ?? null,
    agencyId: agency.id as string,
    agencyName: (agency.name as string) || "your agency",
    stripeCustomerId: (agency.stripe_customer_id as string) || null,
    officeCount: Math.max(officeCount ?? 1, 1),
    openCheckoutSessionId: (agency.checkout_session_id as string) || null,
    cohortTier: (agency.cohort_tier as string) || null,
    betaExpiresAt: (agency.beta_expires_at as string) || null,
  };
}

// Creates a Stripe Customer on first checkout attempt only — every later
// call reuses the id already persisted on `agencies.stripe_customer_id`
// (see scripts/add_stripe_billing_columns.sql's unique index, which backs
// this up at the database level too).
export async function ensureStripeCustomer({
  agencyId,
  agencyName,
  email,
  existingCustomerId,
}: {
  agencyId: string;
  agencyName: string;
  email: string | null;
  existingCustomerId: string | null;
}): Promise<string> {
  if (isStripeCustomerId(existingCustomerId)) return existingCustomerId.trim();

  const stripe = getStripe();
  const customer = await stripe.customers.create({
    name: agencyName,
    email: email || undefined,
    metadata: { agency_id: agencyId },
  });

  const { error } = await supabaseAdmin
    .from("agencies")
    .update({ stripe_customer_id: customer.id })
    .eq("id", agencyId);

  if (error) {
    // Not fatal to checkout itself — the customer already exists in Stripe
    // regardless of whether this write lands. Logged loudly because a
    // persistent failure here means every future checkout attempt will
    // mint a brand-new duplicate Stripe customer for the same agency.
    console.error("[stripe] failed to persist stripe_customer_id", error);
  }

  return customer.id;
}

const fail = (code: Extract<CheckoutResult, { success: false }>["code"], error: string, status: number) =>
  ({ result: { success: false, code, error } as CheckoutResult, status });

/** Stripe substitutes {CHECKOUT_SESSION_ID} itself, so it must stay unencoded. */
function withSessionId(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}session_id={CHECKOUT_SESSION_ID}`;
}

/** Stripe needs a trial_end at least 48 hours out; a beta window ending sooner (or never set) bills right away. */
export function beta1TrialEnd(betaExpiresAt: string | null, now = Date.now()): number | null {
  const ends = betaExpiresAt ? Date.parse(betaExpiresAt) : NaN;
  return Number.isFinite(ends) && ends > now + 48 * 3600 * 1000 ? Math.floor(ends / 1000) : null;
}

async function releaseHold(agencyId: string) {
  const { error } = await supabaseAdmin.rpc("release_beta2_checkout", { p_agency_id: agencyId, p_session_id: null });
  if (error) console.error("[stripe] failed to release checkout hold", error);
}

/**
 * Starts a Checkout Session for the caller's agency. Beta 2.0 seats are reserved atomically in the database
 * before Stripe is called; the reservation is released if anything after it fails.
 */
export async function startAgencyCheckout(
  context: BillingContext,
  input: { billingInterval?: unknown; officeCount?: unknown; successUrl: string; cancelUrl: string }
): Promise<{ result: CheckoutResult; status: number }> {
  const { data: reservation, error: reserveError } = await supabaseAdmin.rpc("reserve_beta2_checkout", {
    p_agency_id: context.agencyId,
    p_hold_minutes: CHECKOUT_HOLD_MINUTES,
  });
  if (reserveError || !reservation) {
    publicError("stripeAdmin", reserveError, "");
    return fail("FAILED", "Couldn't start checkout. Please try again or contact support.", 500);
  }

  const r = reservation as { offer: string; trial_days: number; require_card_upfront: boolean };
  if (r.offer === "full") {
    return fail("COHORT_FULL", "All Beta 2.0 founding spots are claimed. Join the waitlist and we'll reach out when a spot opens.", 409);
  }
  if (r.offer === "legacy" || (r.offer === "beta_1" && context.cohortTier !== "beta_1")) {
    return fail("LEGACY_PLAN", "Your plan is managed by Centravity. Use Manage Billing or contact support to make changes.", 409);
  }
  if (r.offer === "subscribed") {
    return fail("ALREADY_SUBSCRIBED", "Your agency already has a subscription. Use Manage Billing to make changes.", 409);
  }

  const offer = r.offer as CheckoutOffer;
  const interval = offer === "beta_2" ? normalizeInterval(input.billingInterval) : "month";
  const requestedOffices = Number(input.officeCount);
  const extraOffices = extraOfficeCount(Math.max(context.officeCount, Number.isFinite(requestedOffices) ? requestedOffices : 0));

  const missing = missingPriceEnv(process.env, offer, interval, extraOffices);
  if (missing.length || !process.env.STRIPE_SECRET_KEY) {
    console.error("[stripe] checkout blocked, billing env not configured:", [...missing, ...(process.env.STRIPE_SECRET_KEY ? [] : ["STRIPE_SECRET_KEY"])].join(", "));
    if (offer === "beta_2") await releaseHold(context.agencyId);
    return fail("BILLING_NOT_CONFIGURED", "Billing isn't set up yet. Please contact support.", 503);
  }

  try {
    const stripe = getStripe();
    const customerId = await ensureStripeCustomer({
      agencyId: context.agencyId,
      agencyName: context.agencyName,
      email: context.email,
      existingCustomerId: context.stripeCustomerId,
    });
    const session = await stripe.checkout.sessions.create(
      buildCheckoutSessionParams({
        offer,
        interval,
        extraOffices,
        trialDays: Number(r.trial_days) || 0,
        requireCardUpfront: r.require_card_upfront !== false,
        agencyId: context.agencyId,
        customerId,
        successUrl: withSessionId(input.successUrl),
        cancelUrl: input.cancelUrl,
        expiresAt: Math.floor(Date.now() / 1000) + CHECKOUT_SESSION_SECONDS,
        trialEnd: offer === "beta_1" ? beta1TrialEnd(context.betaExpiresAt) : null,
        prices: readPriceConfig(process.env),
      })
    );
    if (!session.url) throw new Error("Stripe did not return a checkout URL.");

    if (offer === "beta_2" || offer === "beta_1") {
      const { error } = await supabaseAdmin.from("agencies").update({ checkout_session_id: session.id }).eq("id", context.agencyId);
      if (error) console.error("[stripe] failed to record checkout session on the seat hold", error);
    }
    // A second tab's older session must not be able to complete into a duplicate subscription.
    if (context.openCheckoutSessionId && context.openCheckoutSessionId !== session.id) {
      await stripe.checkout.sessions.expire(context.openCheckoutSessionId).catch(() => undefined);
    }
    return { result: { success: true, url: session.url, offer }, status: 200 };
  } catch (err) {
    if (offer === "beta_2") await releaseHold(context.agencyId);
    publicError("stripeAdmin", err, "");
    return fail("FAILED", "Couldn't start checkout. Please try again or contact support.", 500);
  }
}

/** The whole checkout request path shared by the Server Action and both HTTP routes. */
export async function handleCheckoutRequest(
  body: CheckoutRequestBody | null,
  origins: string[]
): Promise<{ result: CheckoutResult; status: number }> {
  const rejected = rejectedClientPrices(body, process.env);
  if (rejected.length) {
    console.warn("[stripe] rejected a client-supplied price override");
    return fail("PRICE_NOT_ALLOWED", "That plan isn't available. Please refresh and try again.", 400);
  }

  const context = await resolveBillingContext(body?.accessToken);
  if (!context.ok) return fail("UNAUTHORIZED", context.error, 401);

  const defaults = resolveDefaultRedirectUrls();
  const successUrl = sameOriginUrl(body?.successUrl, origins, defaults?.successUrl);
  const cancelUrl = sameOriginUrl(body?.cancelUrl, origins, defaults?.cancelUrl);
  if (!successUrl || !cancelUrl) {
    return fail("BAD_REQUEST", "Missing successUrl/cancelUrl and NEXT_PUBLIC_APP_URL is not configured.", 400);
  }

  return startAgencyCheckout(context, {
    billingInterval: body?.billingInterval,
    officeCount: body?.officeCount,
    successUrl,
    cancelUrl,
  });
}

// Shared by the webhook route to resolve which agencies row a given
// customer.subscription.* event belongs to. Subscriptions created by this app
// carry agency_id in their metadata; older ones fall back to the customer id.
export function agencyIdFromSubscription(subscription: Stripe.Subscription): string | null {
  return (subscription.metadata?.agency_id as string) || null;
}

const customerIdOf = (subscription: Stripe.Subscription): string | null =>
  typeof subscription.customer === "string" ? subscription.customer : subscription.customer?.id ?? null;

/**
 * Copies the authoritative Subscription onto the agency. Idempotent: callers pass the subscription as it is
 * right now (retrieved from Stripe), so replays and out-of-order deliveries all converge on the same row.
 * Beta 1.0 / internal / VIP agencies keep their cohort; Beta 2.0 checkouts lock in beta_2.
 */
export async function syncSubscriptionToAgency(subscription: Stripe.Subscription): Promise<void> {
  let agencyId = agencyIdFromSubscription(subscription);
  const customerId = customerIdOf(subscription);
  if (!agencyId && customerId) {
    const { data } = await supabaseAdmin.from("agencies").select("id").eq("stripe_customer_id", customerId).maybeSingle();
    agencyId = (data?.id as string) || null;
  }
  if (!agencyId) {
    console.error("[stripe:webhook] subscription has no agency_id metadata or known customer", subscription.id);
    return;
  }

  const { data: agency, error: readError } = await supabaseAdmin.from("agencies").select("*").eq("id", agencyId).maybeSingle();
  if (readError) throw readError;
  if (!agency) {
    console.error("[stripe:webhook] agency not found for subscription", subscription.id);
    return;
  }

  const live = (LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(subscription.status);
  // An old, dead subscription must never overwrite the agency's current one.
  if (agency.stripe_subscription_id && agency.stripe_subscription_id !== subscription.id && !live) return;

  const priceIds = subscription.items.data.map((item) => item.price?.id).filter((id): id is string => Boolean(id));
  const update: Record<string, unknown> = {
    stripe_subscription_id: subscription.id,
    subscription_status: subscription.status,
    plan_id: priceIds[0] || null,
  };

  // Columns from migration 20261216020000; skipped until it's applied so renewals keep syncing.
  if ("cohort_tier" in agency) {
    const tier = cohortAfterSubscription(agency.cohort_tier as string, { metadata: subscription.metadata, priceIds }, process.env);
    if (tier) update.cohort_tier = tier;
    if (tier === "beta_2" && live && !agency.cohort_locked_at) update.cohort_locked_at = new Date().toISOString();
    update.trial_ends_at = subscription.trial_end ? new Date(subscription.trial_end * 1000).toISOString() : null;
    if (live) {
      update.checkout_reserved_until = null;
      update.checkout_session_id = null;
    }
  }

  const { error } = await supabaseAdmin.from("agencies").update(update).eq("id", agencyId);
  if (error) throw error;
}

/** checkout.session.expired: frees the seat that session was holding (only if it's still that session's hold). */
export async function releaseExpiredCheckout(session: Stripe.Checkout.Session): Promise<void> {
  const agencyId = (session.metadata?.agency_id as string) || null;
  const { error } = await supabaseAdmin.rpc("release_beta2_checkout", { p_agency_id: agencyId, p_session_id: session.id });
  if (error) throw error;
}

export async function retrieveSubscription(id: string): Promise<Stripe.Subscription> {
  return getStripe().subscriptions.retrieve(id);
}

/**
 * Return leg of Checkout: syncs immediately so the owner isn't left on the paywall waiting for the webhook.
 * The session must belong to the caller's own agency.
 */
export async function confirmAgencyCheckout(context: BillingContext, sessionId: string): Promise<string | null> {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return null;
  const session = await getStripe().checkout.sessions.retrieve(sessionId);
  if (session.metadata?.agency_id !== context.agencyId || !session.subscription) return null;
  const subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
  const subscription = await retrieveSubscription(subscriptionId);
  if (agencyIdFromSubscription(subscription) !== context.agencyId) return null;
  await syncSubscriptionToAgency(subscription);
  return subscription.status;
}

export type PortalSessionResult =
  | { ok: true; url: string }
  | { ok: false; status: 400; code: "BILLING_EXEMPT" | "NO_STRIPE_CUSTOMER"; error: string };

/** Customer Portal for the caller's agency. Never calls Stripe without a real cus_ id (400 instead). */
export async function createPortalSession(context: BillingContext, returnUrl: string): Promise<PortalSessionResult> {
  const cta = billingCta({ cohort_tier: context.cohortTier, stripe_customer_id: context.stripeCustomerId });
  if (cta === "exempt") {
    return { ok: false, status: 400, code: "BILLING_EXEMPT", error: "Your plan is managed by Centravity. Contact support for any billing changes." };
  }
  if (!isStripeCustomerId(context.stripeCustomerId)) {
    return { ok: false, status: 400, code: "NO_STRIPE_CUSTOMER", error: "No billing account yet. Use Set Up Billing to start your subscription." };
  }
  const session = await getStripe().billingPortal.sessions.create({ customer: context.stripeCustomerId.trim(), return_url: returnUrl });
  return { ok: true, url: session.url };
}

export { getStripe };
