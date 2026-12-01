"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { isOwnerLevelRole } from "../../utils/roles";
import { fetchAnnualPlans } from "../../utils/annualPlanApi";
import { ANNUAL_PLAN_SAVED_EVENT, getPlanReminder, type PlanReminder } from "../../utils/annualPlan";

// =============================================================================
// Sticky amber banner with two mutually-exclusive messages (getPlanReminder in utils/annualPlan.ts):
//   - "finalize": no plan row for the current year -> the dashboard is running on cloned last-year targets.
//   - "deploy":   a current-year plan row exists with is_deployed = false -> saved but never pushed live.
//
// ROLE GATING - this is what keeps it invisible to producers:
//   1. The exported <AnnualPlanBanner> is a thin gate: it returns null UNLESS
//      isOwnerLevelRole(role) (strictly 'owner' | 'admin', utils/roles.ts) AND the caller says the user
//      can open Settings (the banner's click target). It is a separate component from
//      <AnnualPlanBannerInner> on purpose: the data-fetching hooks live in the inner component, which
//      is never even mounted for a producer/manager/service/bookkeeper - so no plan query is fired for
//      them and nothing can flash on screen while loading.
//   2. Defense in depth: annual_business_plans RLS only lets owners/admins (or a role explicitly
//      granted manage_settings) read plan rows at all, so even a tampered client couldn't surface one.
//
// The role comes from app/dashboard/layout.tsx's loadShellData(), which reads profiles.role for the
// signed-in user (not client-editable state).
// =============================================================================

interface AnnualPlanBannerProps {
  role: string | null | undefined;
  agencyId: string | null | undefined;
  /** Same permission that decides whether the Settings tab renders (the banner's click target). */
  canManageSettings: boolean;
  /** Receives the plan year the banner is about, so the editor can open on it. */
  onFinalizeClick: (year: number) => void;
}

const MESSAGES: Record<"finalize" | "deploy", string> = {
  finalize: "Your current dashboard is running on cloned targets from last year. Click here to finalize your new annual plan.",
  deploy: "Your Annual Plan is ready but not deployed. Click here to push your targets to the live scoreboard.",
};

function AnnualPlanBannerInner({ agencyId, onFinalizeClick }: { agencyId: string; onFinalizeClick: (year: number) => void }) {
  const [reminder, setReminder] = useState<PlanReminder>(null);

  const check = useCallback(async () => {
    const plans = await fetchAnnualPlans(agencyId);
    setReminder(getPlanReminder(plans, new Date()));
  }, [agencyId]);

  useEffect(() => {
    // Initial check on mount + re-check right after the editor saves, so the banner clears without a reload.
    // Both go through the async `check` (state is set after the awaited fetch, never synchronously here).
    const run = () => { void check(); };
    run();
    window.addEventListener(ANNUAL_PLAN_SAVED_EVENT, run);
    return () => window.removeEventListener(ANNUAL_PLAN_SAVED_EVENT, run);
  }, [check]);

  if (!reminder) return null;

  return (
    <div role="alert" className="sticky top-0 z-40 border-b border-amber-500/40 bg-amber-500 text-amber-950 shadow-md">
      <button
        type="button"
        onClick={() => onFinalizeClick(reminder.year)}
        className="flex w-full items-center justify-center gap-2 px-4 py-2.5 text-center text-sm font-bold hover:bg-amber-400 transition-colors"
      >
        <AlertTriangle size={16} className="shrink-0" aria-hidden />
        <span>{MESSAGES[reminder.kind]}</span>
      </button>
    </div>
  );
}

export default function AnnualPlanBanner({ role, agencyId, canManageSettings, onFinalizeClick }: AnnualPlanBannerProps) {
  if (!isOwnerLevelRole(role) || !canManageSettings || !agencyId) return null;
  return <AnnualPlanBannerInner agencyId={agencyId} onFinalizeClick={onFinalizeClick} />;
}
