"use client";

import { useState } from "react";
import { BadgeCheck, CreditCard, Loader2 } from "lucide-react";
import { supabase } from "../../utils/supabase";
import { createCheckoutSession } from "../../app/actions/billing";
import { BETA1_MONTHLY_DISPLAY, OFFER_DISPLAY } from "../../utils/billingPlans";

/**
 * Beta 1.0 founders converting to their $50/mo plan. Shown only for a beta_1 agency; the server re-checks the
 * stored cohort_tier and picks the price itself, so nothing here can open a $50 checkout for anyone else.
 */
export default function Beta1ConvertPanel({ officeCount = 1, betaExpiresAt = null }: { officeCount?: number; betaExpiresAt?: string | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const extraOffices = Math.max(Math.floor(officeCount) - 1, 0);
  const monthly = BETA1_MONTHLY_DISPLAY + extraOffices * OFFER_DISPLAY.officeMonthly;
  const betaEnds = betaExpiresAt ? new Date(betaExpiresAt) : null;
  const [openedAt] = useState(() => Date.now());
  const billsLater = betaEnds && betaEnds.getTime() > openedAt + 48 * 3600 * 1000;

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        setError("Your session expired — please refresh and sign in again.");
        return;
      }
      const result = await createCheckoutSession({
        accessToken: session.access_token,
        officeCount,
        successUrl: `${window.location.origin}/dashboard?checkout=success`,
        cancelUrl: `${window.location.origin}/dashboard?checkout=cancelled`,
      });
      if (result.success) {
        window.location.href = result.url;
        return;
      }
      setError(result.error);
    } catch (err: unknown) {
      console.error("[Beta1ConvertPanel] checkout failed", err);
      setError("Couldn't start checkout. Please try again or contact support.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 text-left">
      <div className="rounded-2xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 p-5">
        <div className="flex items-center gap-2 mb-2">
          <BadgeCheck size={18} className="text-emerald-700 dark:text-emerald-300" aria-hidden />
          <p className="font-bold text-emerald-900 dark:text-emerald-200">Beta 1.0 Founders Plan</p>
        </div>
        <p className="text-3xl font-black text-gray-900 dark:text-slate-100">
          ${BETA1_MONTHLY_DISPLAY}<span className="text-base font-bold text-gray-600 dark:text-slate-300">/mo</span>
        </p>
        <ul className="mt-3 space-y-1 text-sm text-emerald-900 dark:text-emerald-200">
          <li>Your founding rate, reserved for our original beta agencies</li>
          <li>Unlimited team members</li>
          {extraOffices > 0 && (
            <li>
              +${OFFER_DISPLAY.officeMonthly}/mo for each additional office ({extraOffices}) — ${monthly}/mo total
            </li>
          )}
        </ul>
      </div>
      {error && <p className="text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
      <button
        type="button"
        onClick={start}
        disabled={busy}
        className="w-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed text-white px-6 py-3 rounded-xl font-bold transition-colors flex items-center justify-center gap-2 shadow-sm"
      >
        {busy ? <Loader2 size={18} className="animate-spin" /> : <CreditCard size={18} />}
        {busy ? "Redirecting to Checkout..." : `Subscribe at $${monthly}/mo`}
      </button>
      <p className="text-xs text-center text-gray-500 dark:text-slate-400">
        {billsLater
          ? `Your beta stays free until ${betaEnds!.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}; your first charge is on that date.`
          : "Billed monthly. Cancel anytime from Manage Billing."}
      </p>
    </div>
  );
}
