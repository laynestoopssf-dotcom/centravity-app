"use server";

import { createClient } from "@supabase/supabase-js";
import {
  confirmAgencyCheckout,
  createPortalSession,
  handleCheckoutRequest,
  resolveBillingContext,
  resolveDefaultRedirectUrls,
} from "./stripeAdmin";
import { appOrigins, publicError, sameOriginUrl } from "./actionSafety";
import { billingEnvDiagnostics } from "../../utils/billingPlans";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "../../utils/supabaseEnv";
import type { BillingDiagnostics, CheckoutRequestBody, CheckoutResult, PortalResult, SimpleResult } from "./billing.types";

// Called from the dashboard's Settings/Billing UI and the subscription gate when an owner starts their trial or
// subscribes. Never touches the Stripe secret key from the client — this Server Action is the only thing that
// does, same boundary as every other privileged action in this app. The offer (Beta 2.0 founding seat, Retail,
// or the waitlist when the cohort is full) is decided server-side; see stripeAdmin.ts's startAgencyCheckout.
export async function createCheckoutSession(payload: CheckoutRequestBody): Promise<CheckoutResult> {
  try {
    return (await handleCheckoutRequest(payload, appOrigins())).result;
  } catch (err: unknown) {
    console.error("[billing] createCheckoutSession failed", err);
    return { success: false, code: "FAILED", error: "Couldn't start checkout. Please try again or contact support." };
  }
}

/** Return leg of Checkout (`?checkout=success&session_id=...`): syncs the subscription right away. */
export async function confirmCheckoutSession(payload: { accessToken: string; sessionId: string }): Promise<SimpleResult> {
  try {
    const context = await resolveBillingContext(payload.accessToken);
    if (!context.ok) return { success: false, error: context.error };
    const status = await confirmAgencyCheckout(context, String(payload.sessionId || ""));
    return status ? { success: true, status } : { success: false, error: "That checkout session isn't complete yet." };
  } catch (err: unknown) {
    return { success: false, error: publicError("billing", err, "Couldn't confirm your checkout yet. It can take a few seconds.") };
  }
}

/** Stripe Customer Portal (update card, switch interval, cancel, invoices). Owner only; 400 without a cus_ id. */
export async function createBillingPortalSession(payload: { accessToken: string; returnUrl?: string }): Promise<PortalResult> {
  try {
    const context = await resolveBillingContext(payload.accessToken);
    if (!context.ok) return { success: false, error: context.error };
    const fallback = resolveDefaultRedirectUrls()?.cancelUrl.replace("?checkout=cancelled", "");
    const returnUrl = sameOriginUrl(payload.returnUrl, appOrigins(), fallback);
    if (!returnUrl) return { success: false, error: "Missing return URL and NEXT_PUBLIC_APP_URL is not configured." };
    const portal = await createPortalSession(context, returnUrl);
    return portal.ok ? { success: true, url: portal.url } : { success: false, error: portal.error, code: portal.code, status: portal.status };
  } catch (err: unknown) {
    return { success: false, error: publicError("billing", err, "Couldn't open billing management. Please try again or contact support.") };
  }
}

/** Which billing env vars are configured (names and booleans only). Super-admins only. */
export async function getBillingDiagnostics(payload: { accessToken: string }): Promise<{ success: true; diagnostics: BillingDiagnostics } | { success: false; error: string }> {
  try {
    if (!payload.accessToken) return { success: false, error: "Unauthorized." };
    const asCaller = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${payload.accessToken}` } },
    });
    const { data: isAdmin, error } = await asCaller.rpc("is_godmode_admin");
    if (error || isAdmin !== true) return { success: false, error: "Super-admin only." };
    return { success: true, diagnostics: billingEnvDiagnostics(process.env) };
  } catch (err: unknown) {
    return { success: false, error: publicError("billing", err, "Couldn't load billing diagnostics.") };
  }
}
