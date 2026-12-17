"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Eye, Sparkles, X } from "lucide-react";
import { supabase } from "../../utils/supabase";
import { currentOffer } from "../../utils/billingPlans";
import { useBeta2Availability } from "../billing/useBeta2Availability";
import {
  DEMO_READ_ONLY_TOAST,
  PUBLIC_DEMO_BLOCKED_EVENT,
  isPublicDemoMode,
  subscribePublicDemoMode,
} from "../../utils/publicDemoMode";

// Pinned across /dashboard while the public read-only demo login is signed in. Both exits sign out locally
// only (the viewer login is shared by every visitor) before leaving the dashboard.

async function leaveDemo(to: "/signup" | "/") {
  try {
    await supabase.auth.signOut({ scope: "local" });
  } finally {
    window.location.href = to;
  }
}

function DemoBannerContent() {
  const availability = useBeta2Availability();
  const [toastVisible, setToastVisible] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const offer = currentOffer(availability);
  const trialDays = availability?.trial_days || 60;

  useEffect(() => {
    let timer: number | undefined;
    const show = () => {
      setToastVisible(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setToastVisible(false), 6000);
    };
    window.addEventListener(PUBLIC_DEMO_BLOCKED_EVENT, show);
    return () => {
      window.removeEventListener(PUBLIC_DEMO_BLOCKED_EVENT, show);
      window.clearTimeout(timer);
    };
  }, []);

  const exit = (to: "/signup" | "/") => {
    setLeaving(true);
    void leaveDemo(to);
  };

  const spots = !availability
    ? null
    : offer === "beta_2"
      ? `${availability.remaining} of ${availability.cap} Beta 2.0 founding spots left`
      : offer === "retail"
        ? "Founding cohort full: standard pricing"
        : "Beta 2.0 cohort full: next-cohort waitlist open";

  return (
    <>
      <div className="sticky top-0 z-40 bg-white dark:bg-slate-900">
        <div
          role="region"
          aria-label="Live demo mode"
          className="flex flex-col gap-3 border-b border-indigo-200 dark:border-indigo-500/30 bg-indigo-50 dark:bg-indigo-500/15 px-4 py-2.5 text-indigo-900 dark:text-indigo-100 sm:flex-row sm:items-center sm:justify-between md:px-6"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <Eye className="h-4 w-4 shrink-0 text-indigo-700 dark:text-indigo-300" aria-hidden />
            <p className="text-sm font-semibold">Exploring Live Demo Agency (Read-Only)</p>
            {spots ? (
              <span className="hidden rounded-full border border-indigo-200 dark:border-indigo-500/30 bg-white dark:bg-slate-900 px-2.5 py-0.5 text-xs font-medium text-indigo-700 dark:text-indigo-300 lg:inline">
                {spots}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={leaving}
              onClick={() => exit("/signup")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-purple-700 disabled:opacity-60 sm:text-sm"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden />
              {offer === "waitlist" ? "Join the Next Cohort Waitlist" : offer === "retail" ? "Start Your Agency" : `Start ${trialDays}-Day Free Trial ($0 Today)`}
            </button>
            <button
              type="button"
              disabled={leaving}
              onClick={() => exit("/")}
              className="rounded-lg border border-indigo-200 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-indigo-700 dark:text-slate-100 transition hover:bg-indigo-50 dark:hover:bg-slate-700 disabled:opacity-60 sm:text-sm"
            >
              Exit Demo
            </button>
          </div>
        </div>
      </div>

      {toastVisible ? (
        <div role="status" aria-live="polite" className="fixed inset-x-0 bottom-6 z-[60] flex justify-center px-4">
          <div className="flex max-w-lg items-start gap-3 rounded-xl border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-slate-100 shadow-2xl shadow-black/40">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-purple-300" aria-hidden />
            <div className="min-w-0">
              <p>{DEMO_READ_ONLY_TOAST}</p>
              <button type="button" onClick={() => exit("/signup")} className="mt-1.5 font-semibold text-purple-300 transition hover:text-purple-200">
                {offer === "beta_2" ? `Start your ${trialDays}-day free trial` : "Create your agency"} →
              </button>
            </div>
            <button type="button" onClick={() => setToastVisible(false)} aria-label="Dismiss" className="text-slate-400 transition hover:text-slate-200">
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}

export default function DemoModeBanner() {
  const demo = useSyncExternalStore(subscribePublicDemoMode, isPublicDemoMode, () => false);
  return demo ? <DemoBannerContent /> : null;
}
