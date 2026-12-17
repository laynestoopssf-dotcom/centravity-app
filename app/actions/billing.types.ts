// =============================================================================
// Plain type-only module — deliberately NOT marked "use server" (see
// waitlist.types.ts): a "use server" file may only export async functions.
// =============================================================================
import type { BillingInterval, CheckoutOffer } from "../../utils/billingPlans";

export type CheckoutErrorCode =
  | "COHORT_FULL"
  | "LEGACY_PLAN"
  | "ALREADY_SUBSCRIBED"
  | "BILLING_NOT_CONFIGURED"
  | "PRICE_NOT_ALLOWED"
  | "UNAUTHORIZED"
  | "BAD_REQUEST"
  | "FAILED";

export type CheckoutResult =
  | { success: true; url: string; offer: CheckoutOffer }
  | { success: false; code: CheckoutErrorCode; error: string };

export interface CheckoutRequestBody {
  accessToken?: string;
  successUrl?: string;
  cancelUrl?: string;
  billingInterval?: BillingInterval;
  officeCount?: number;
}

export type SimpleResult = { success: true; url?: string; status?: string | null } | { success: false; error: string };

/** Customer Portal answer. A 400 code means the agency has no portal (exempt plan, or no Stripe customer yet). */
export type PortalResult =
  | { success: true; url: string }
  | { success: false; error: string; code?: "BILLING_EXEMPT" | "NO_STRIPE_CUSTOMER"; status?: number };

export interface BillingDiagnostics {
  stripeSecretKey: boolean;
  webhookSecret: boolean;
  prices: { env: string; configured: boolean; reusesLegacyPrice: boolean }[];
}
