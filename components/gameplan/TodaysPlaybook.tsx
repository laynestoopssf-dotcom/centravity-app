"use client";

import React from "react";
import { ClipboardList } from "lucide-react";
import { formatGateCopy, formatGoalValue, formatMoney, type CommissionGate, type FocusSummary, type GoalBar } from "../../utils/gameplanMath";
import { CARD, CARD_TITLE, EYEBROW, MUTED, goalGapCopy } from "./gameplanUi";

function Step({ n, title, tone, children }: { n: string; title: string; tone: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 py-3 first:pt-0 last:pb-0">
      <span className={`shrink-0 w-9 text-2xl font-black tabular-nums leading-none ${tone}`}>{n}</span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className={`${EYEBROW} ${tone}`}>{title}</p>
        {children}
      </div>
    </li>
  );
}

const HEAD = "text-sm font-bold text-gray-900 dark:text-slate-100";
const DETAIL = `text-xs font-semibold ${MUTED}`;

export default function TodaysPlaybook({
  summary,
  gate,
  gateHidden,
  catchUp,
  win,
  conversion,
  possessive,
  workdays,
  onSpar,
}: {
  summary: FocusSummary;
  gate: CommissionGate | null;
  /** Commission math isn't visible to this viewer (or still loading). */
  gateHidden: boolean;
  catchUp: { goal: GoalBar; perWorkday: number; workdays: number } | null;
  win: GoalBar | null;
  conversion: { rate: number | null; lagging: boolean };
  possessive: string;
  workdays: number;
  onSpar: () => void;
}) {
  const hasGoals = summary.total > 0;
  return (
    <section aria-label="Today's Playbook" className={`${CARD} p-5 space-y-4`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardList size={16} className="text-emerald-600 dark:text-emerald-400" aria-hidden />
          <h3 className={CARD_TITLE}>Today&apos;s Playbook</h3>
        </div>
        <p className={`text-xs font-semibold ${MUTED}`}>{hasGoals ? `${summary.onTrack} of ${summary.total} paced targets on track` : "No paced targets set yet"}</p>
      </div>

      <ol className="divide-y divide-gray-200 dark:divide-slate-800">
        <Step n="01" title={gate?.kind === "unlock" ? "Commission Unlock" : "Tier Unlock"} tone="text-indigo-700 dark:text-indigo-300">
          {gateHidden ? (
            <p className={DETAIL}>Commission tiers are private to this producer.</p>
          ) : gate ? (
            <>
              <p className={HEAD}>{formatGateCopy(gate, possessive)}</p>
              <p className={DETAIL}>{gate.upside > 0 ? `+${formatMoney(gate.upside)} upside on this month's issued book` : gate.label}</p>
            </>
          ) : (
            <p className={HEAD}>Every commission gate is unlocked this month — keep stacking issued business.</p>
          )}
        </Step>

        <Step n="02" title="Daily Pace Recovery" tone="text-amber-700 dark:text-amber-300">
          {catchUp ? (
            <>
              <p className={HEAD}>{catchUp.goal.label}</p>
              <p className={DETAIL}>{goalGapCopy(catchUp.goal, catchUp.workdays)}</p>
            </>
          ) : !hasGoals ? (
            <>
              <p className={HEAD}>No targets to pace yet</p>
              <p className={DETAIL}>Targets set in Customize Targets show up here with per-workday recovery math.</p>
            </>
          ) : (
            <>
              <p className={HEAD}>Every paced target is at or above its benchmark</p>
              <p className={DETAIL}>{workdays > 0 ? "Hold today's cadence to stay ahead of the benchmark." : "The month is closed — review it and set next month's targets."}</p>
            </>
          )}
        </Step>

        <Step n="03" title={conversion.lagging ? "Quote-to-Bind" : "Closest Target"} tone="text-emerald-700 dark:text-emerald-300">
          {conversion.lagging && conversion.rate !== null ? (
            <p className={HEAD}>{Math.round(conversion.rate * 100)}% of quotes are binding this month — sharpen the close.</p>
          ) : win ? (
            <p className={HEAD}>
              {win.label}: {formatGoalValue(win.unit, win.remaining, true)} to go ({Math.round(win.pct)}% there)
            </p>
          ) : (
            <p className={HEAD}>{hasGoals ? "Every target is achieved — raise the bar." : "Keep binding — every item counts toward the floor."}</p>
          )}
          <button
            type="button"
            onClick={onSpar}
            className="mt-1 inline-flex rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2 dark:focus:ring-offset-slate-900"
          >
            Launch 2-Min AI Spar →
          </button>
        </Step>
      </ol>
    </section>
  );
}
