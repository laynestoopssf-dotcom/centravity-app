"use client";

import { useState } from "react";
import { CheckCircle2, CreditCard, Loader2, Users } from "lucide-react";
import { supabase } from "../../utils/supabase";
import { createCheckoutSession } from "../../app/actions/billing";
import { joinWaitlist } from "../../app/actions/waitlist";
import { currentOffer, type BillingInterval } from "../../utils/billingPlans";
import FoundingOfferCard from "./FoundingOfferCard";
import { useBeta2Availability } from "./useBeta2Availability";

/**
 * Founding offer + "Start Free Trial" for an owner whose agency has no subscription yet. The server decides the
 * actual offer; a COHORT_FULL answer (or a full cohort with the waitlist overflow) switches to the waitlist.
 */
export default function StartTrialPanel({ officeCount = 1 }: { officeCount?: number }) {
  const [refresh, setRefresh] = useState(0);
  const availability = useBeta2Availability(refresh);
  const [interval, setBillingInterval] = useState<BillingInterval>("month");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cohortFull, setCohortFull] = useState(false);
  const [waitlist, setWaitlist] = useState<"idle" | "busy" | "joined">("idle");

  const offer = cohortFull ? "waitlist" : currentOffer(availability);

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
        billingInterval: interval,
        officeCount,
        successUrl: `${window.location.origin}/dashboard?checkout=success`,
        cancelUrl: `${window.location.origin}/dashboard?checkout=cancelled`,
      });
      if (result.success) {
        window.location.href = result.url;
        return;
      }
      if (result.code === "COHORT_FULL") {
        setCohortFull(true);
        setRefresh((n) => n + 1);
      }
      setError(result.error);
    } catch (err: unknown) {
      console.error("[StartTrialPanel] checkout failed", err);
      setError("Couldn't start checkout. Please try again or contact support.");
    } finally {
      setBusy(false);
    }
  };

  const joinList = async () => {
    setWaitlist("busy");
    setError(null);
    const { data: { session } } = await supabase.auth.getSession();
    const result = await joinWaitlist(session?.user?.email || "");
    if (result.success) setWaitlist("joined");
    else {
      setWaitlist("idle");
      setError(result.error || "Couldn't join the waitlist. Please try again.");
    }
  };

  if (offer === "waitlist") {
    return (
      <div className="rounded-2xl border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 p-5 text-left">
        <div className="flex items-center gap-2 mb-2">
          <Users size={18} className="text-amber-700 dark:text-amber-300" aria-hidden />
          <p className="font-bold text-amber-900 dark:text-amber-200">All founding spots are claimed</p>
        </div>
        <p className="text-sm text-amber-800 dark:text-amber-200 mb-4">
          Every Beta 2.0 founding seat has been claimed. Join the waitlist and we&apos;ll email you the moment a spot opens.
        </p>
        {waitlist === "joined" ? (
          <p className="flex items-center gap-2 text-sm font-bold text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 size={16} aria-hidden /> You&apos;re on the waitlist.
          </p>
        ) : (
          <button
            type="button"
            onClick={joinList}
            disabled={waitlist === "busy"}
            className="w-full bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white px-5 py-3 rounded-xl font-bold transition-colors flex items-center justify-center gap-2"
          >
            {waitlist === "busy" ? <Loader2 size={18} className="animate-spin" /> : <Users size={18} />}
            Join the Waitlist
          </button>
        )}
        {error && waitlist !== "joined" && <p className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
      </div>
    );
  }

  const trialDays = availability?.trial_days ?? 60;
  return (
    <div className="space-y-4 text-left">
      <FoundingOfferCard availability={availability} interval={interval} onIntervalChange={setBillingInterval} />
      {error && <p className="text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
      <button
        type="button"
        onClick={start}
        disabled={busy}
        className="w-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed text-white px-6 py-3 rounded-xl font-bold transition-colors flex items-center justify-center gap-2 shadow-sm"
      >
        {busy ? <Loader2 size={18} className="animate-spin" /> : <CreditCard size={18} />}
        {busy ? "Redirecting to Checkout..." : offer === "beta_2" && trialDays > 0 ? `Start My ${trialDays}-Day Free Trial` : "Subscribe Now"}
      </button>
      {offer === "beta_2" && trialDays > 0 && (
        <p className="text-xs text-center text-gray-500 dark:text-slate-400">$0 due today. Cancel anytime before your trial ends.</p>
      )}
    </div>
  );
}
