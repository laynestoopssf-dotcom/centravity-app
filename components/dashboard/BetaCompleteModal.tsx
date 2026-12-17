"use client";

import { useState } from "react";
import { CreditCard, Loader2, LogOut } from "lucide-react";
import { supabase } from "../../utils/supabase";
import { signOutOptions } from "../../utils/publicDemoMode";
import type { BillingGate } from "../../utils/billing";
import StartTrialPanel from "../billing/StartTrialPanel";
import Beta1ConvertPanel from "../billing/Beta1ConvertPanel";
import ManageBillingButton from "../billing/ManageBillingButton";

// =============================================================================
// Full-screen, non-dismissable billing gate.
// -----------------------------------------------------------------------------
// Rendered from app/dashboard/layout.tsx in place of every other route this
// layout wraps (sidebar, header, page content, AI chat widget — none of it)
// the moment utils/billing.ts's billingGate locks the signed-in user's agency.
// There is deliberately no close button and no click-outside-to-dismiss.
//
//   subscribe      new Beta 2.0 / Retail agency without a subscription: the
//                  founding offer + "Start Free Trial" (or the waitlist when
//                  every founding seat is claimed)
//   payment_issue  past_due / unpaid / paused: Stripe Customer Portal
//   beta_ended     a legacy beta agency whose beta date passed: a Beta 1.0
//                  (beta_1) owner can start their $50/mo plan; internal /
//                  VIP agencies are handled by Centravity
//
// Only the agency OWNER can start checkout or open the portal — see
// app/actions/stripeAdmin.ts's resolveBillingContext — so teammates see an
// "ask your owner" message instead.
// =============================================================================

type LockedReason = Extract<BillingGate, { locked: true }>["reason"];

const TITLES: Record<LockedReason, string> = {
  subscribe: "Activate Your Centravity Account",
  payment_issue: "Update Your Payment Method",
  beta_ended: "Your Beta Access Has Ended",
};

export default function BetaCompleteModal({
  isOwner,
  reason = "beta_ended",
  officeCount = 1,
  cohortTier = null,
  confirming = false,
}: {
  isOwner: boolean;
  reason?: LockedReason;
  officeCount?: number;
  cohortTier?: string | null;
  confirming?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);

  const handleSignOut = async () => {
    await supabase.auth.signOut(signOutOptions());
    window.location.href = "/";
  };

  return (
    <div className="fixed inset-0 z-[999] bg-gray-900/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="max-h-full max-w-md w-full overflow-y-auto rounded-2xl">
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-md w-full p-8 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-indigo-100 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
            {confirming ? <Loader2 size={26} className="animate-spin" /> : <CreditCard size={26} />}
          </div>
          <h2 className="text-2xl font-bold text-gray-900 dark:text-slate-100 mb-2">{confirming ? "Finalizing Your Trial..." : TITLES[reason]}</h2>

          {confirming ? (
            <p className="text-sm text-gray-500 dark:text-slate-400 mb-6">Confirming your subscription with Stripe. This only takes a few seconds.</p>
          ) : !isOwner ? (
            <p className="text-sm text-gray-500 dark:text-slate-400 mb-6">
              {reason === "subscribe"
                ? "Your agency's Centravity subscription hasn't been started yet. Ask your agency owner to start it to unlock the dashboard for the whole team."
                : reason === "payment_issue"
                ? "There's a problem with your agency's payment method. Ask your agency owner to update it to restore access for the whole team."
                : "Your agency's beta access has ended. Ask your agency owner to contact Centravity to restore access for the whole team."}
            </p>
          ) : reason === "subscribe" ? (
            <>
              <p className="text-sm text-gray-500 dark:text-slate-400 mb-5">
                Your dashboard is ready. Start your subscription to unlock it for your whole team.
              </p>
              <StartTrialPanel officeCount={officeCount} />
            </>
          ) : reason === "payment_issue" ? (
            <>
              <p className="text-sm text-gray-500 dark:text-slate-400 mb-6">
                Your last payment didn&apos;t go through (or your trial ended without a card on file). Update your payment
                method to restore access — nothing about your data has changed.
              </p>
              {error && <p className="text-sm text-red-600 dark:text-red-400 font-semibold mb-4">{error}</p>}
              <ManageBillingButton className="w-full" onError={setError} />
            </>
          ) : cohortTier === "beta_1" ? (
            <>
              <p className="text-sm text-gray-500 dark:text-slate-400 mb-5">
                Thanks for being one of our beta partners! Start your founding plan to unlock the dashboard for your
                whole team — nothing about your data has changed.
              </p>
              <Beta1ConvertPanel officeCount={officeCount} />
            </>
          ) : (
            <p className="text-sm text-gray-500 dark:text-slate-400 mb-6">
              Thanks for being one of our beta partners! Your founding plan is managed by Centravity — contact
              support to restore access. Nothing about your data has changed.
            </p>
          )}

          <button
            onClick={handleSignOut}
            className="mt-4 w-full flex items-center justify-center gap-2 text-xs font-bold text-gray-400 hover:text-gray-600 dark:hover:text-slate-400 transition-colors"
          >
            <LogOut size={14} /> Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}
