"use client";

import { useState } from "react";
import { CreditCard, Loader2 } from "lucide-react";
import { supabase } from "../../utils/supabase";
import { createCheckoutSession } from "../../app/actions/billing";

/**
 * Starts Stripe Checkout for an agency with no Stripe customer yet. The server picks the offer and price from the
 * stored cohort_tier ($50/mo Beta 1.0, Beta 2.0 founding or Retail), so nothing here names a price.
 */
export default function SetUpBillingButton({ officeCount = 1, className = "", onError }: { officeCount?: number; className?: string; onError?: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const start = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        onError?.("Your session expired — please refresh and try again.");
        return;
      }
      const result = await createCheckoutSession({
        accessToken: session.access_token,
        officeCount,
        successUrl: `${window.location.origin}/dashboard?checkout=success`,
        cancelUrl: `${window.location.origin}/dashboard?checkout=cancelled`,
      });
      if (!result.success) {
        onError?.(result.error);
        return;
      }
      window.location.href = result.url;
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      onClick={start}
      disabled={busy}
      className={`inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-60 transition-colors ${className}`}
    >
      {busy ? <Loader2 size={16} className="animate-spin" /> : <CreditCard size={16} />}
      {busy ? "Redirecting..." : "Set Up Billing"}
    </button>
  );
}
