// =============================================================================
// Shared Beta Conversion Gate logic — pure, isomorphic (no "server-only" /
// "use client" import, no secrets touched), so the exact same lock rule runs
// in app/dashboard/layout.tsx (client component, drives the "Beta Complete"
// paywall modal) as could ever be reused server-side later. Keeping this in
// one place means the UI's lockout decision can never drift from any other
// consumer's idea of "is this agency locked."
// =============================================================================
import { hasSubscriptionAccess } from "./billingPlans";

export interface AgencyBetaFields {
  beta_expires_at?: string | null;
  subscription_status?: string | null;
  cohort_tier?: string | null;
}

// An agency is locked out of the dashboard once its beta period has ended
// AND it hasn't converted to a paid (or trialing) subscription. `beta_expires_at`
// being NULL (the default for every agency — see the
// 20260828000000_add_beta_billing_columns.sql migration) means "no beta
// expiration has been set," which always resolves to NOT locked — locking
// someone out is an explicit, opt-in action (setting a date on their
// agencies row), never an accidental side effect of this column merely
// existing.
export function isBetaAccessLocked(agency: AgencyBetaFields | null | undefined): boolean {
  if (!agency?.beta_expires_at) return false;

  const expiresAt = new Date(agency.beta_expires_at).getTime();
  if (Number.isNaN(expiresAt)) return false;

  const isExpired = expiresAt <= Date.now();
  return isExpired && !hasSubscriptionAccess(agency.subscription_status);
}

export type BillingGate =
  | { locked: false }
  | { locked: true; reason: "beta_ended" | "subscribe" | "payment_issue" };

// Every billing guard in one place. internal / beta_1 / vip_comp agencies (and any agency read before the
// cohort_tier column exists) keep the original beta-expiry rule; beta_2 / retail agencies need a trialing or
// active subscription.
export function billingGate(agency: AgencyBetaFields | null | undefined): BillingGate {
  if (!agency) return { locked: false };
  if (hasSubscriptionAccess(agency.subscription_status)) return { locked: false };
  const tier = agency.cohort_tier;
  if (tier !== "beta_2" && tier !== "retail") {
    return isBetaAccessLocked(agency) ? { locked: true, reason: "beta_ended" } : { locked: false };
  }
  const status = agency.subscription_status;
  return {
    locked: true,
    reason: status === "past_due" || status === "unpaid" || status === "paused" || status === "incomplete" ? "payment_issue" : "subscribe",
  };
}
