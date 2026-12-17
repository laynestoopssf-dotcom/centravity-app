"use client";

import React from "react";
import { Flag, Rocket, Swords, Target } from "lucide-react";
import {
  formatGateCopy,
  formatGoalValue,
  formatMoney,
  type CommissionGate,
  type FocusSummary,
  type GoalBar,
} from "../../utils/gameplanMath";
import { CARD, CARD_TITLE, MUTED, goalGapCopy } from "./gameplanUi";

const TILE = "rounded-2xl border p-4 flex flex-col gap-2";

export default function FocusToday({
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
  const parts = hasGoals
    ? [`${summary.onTrack} of ${summary.total} goals on track`, `${summary.needPush} need a push`, `${summary.closeToAchieving} close to achieving`]
    : ["No targets set yet"];
  return (
    <section aria-label="Your focus today" className={`${CARD} p-5 space-y-4`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flag size={16} className="text-emerald-600 dark:text-emerald-400" aria-hidden />
          <h3 className={CARD_TITLE}>Your Focus Today</h3>
        </div>
        <p className={`text-xs font-semibold ${MUTED}`}>{parts.join(" • ")}</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className={`${TILE} border-indigo-200 dark:border-indigo-500/30 bg-indigo-50 dark:bg-indigo-500/10`}>
          <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
            <Rocket size={13} aria-hidden /> {gate?.kind === "unlock" ? "Unlock Commission" : "Next Tier"}
          </p>
          {gateHidden ? (
            <p className="text-sm font-semibold text-indigo-700 dark:text-indigo-300">Commission tiers are private to this producer.</p>
          ) : gate ? (
            <>
              <p className="text-sm font-bold text-gray-900 dark:text-slate-100">{formatGateCopy(gate, possessive)}</p>
              <p className="text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                {gate.upside > 0 ? `+${formatMoney(gate.upside)} upside on this month's issued book` : gate.label}
              </p>
            </>
          ) : (
            <p className="text-sm font-semibold text-gray-700 dark:text-slate-300">Every commission gate is unlocked this month — keep stacking issued business.</p>
          )}
        </div>

        <div className={`${TILE} border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10`}>
          <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-amber-700 dark:text-amber-300">
            <Target size={13} aria-hidden /> Daily Catch-Up
          </p>
          {catchUp ? (
            <>
              <p className="text-sm font-bold text-gray-900 dark:text-slate-100">{catchUp.goal.label}</p>
              <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">{goalGapCopy(catchUp.goal, catchUp.workdays)}</p>
            </>
          ) : !hasGoals ? (
            <>
              <p className="text-sm font-bold text-gray-900 dark:text-slate-100">No targets to pace yet</p>
              <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">Targets set in Customize Targets show up here with daily catch-up math.</p>
            </>
          ) : (
            <>
              <p className="text-sm font-bold text-gray-900 dark:text-slate-100">Every goal is on pace</p>
              <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                {workdays > 0 ? "Hold today's cadence to stay ahead of the tick." : "The month is closed — review it and set next month's targets."}
              </p>
            </>
          )}
        </div>

        <div className={`${TILE} border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10`}>
          <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
            <Swords size={13} aria-hidden /> {conversion.lagging ? "Quote-to-Bind" : "Closest Win"}
          </p>
          {conversion.lagging && conversion.rate !== null ? (
            <p className="text-sm font-bold text-gray-900 dark:text-slate-100">
              {Math.round(conversion.rate * 100)}% of quotes are binding this month — sharpen the close.
            </p>
          ) : win ? (
            <p className="text-sm font-bold text-gray-900 dark:text-slate-100">
              {win.label}: {formatGoalValue(win.unit, win.remaining, true)} to go ({Math.round(win.pct)}% there)
            </p>
          ) : (
            <p className="text-sm font-bold text-gray-900 dark:text-slate-100">
              {hasGoals ? "Every goal is achieved — raise the bar." : "Keep binding — every item counts toward the pack."}
            </p>
          )}
          <button
            type="button"
            onClick={onSpar}
            className="mt-auto self-start rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2 dark:focus:ring-offset-slate-900"
          >
            Run 2-Min AI Spar →
          </button>
        </div>
      </div>
    </section>
  );
}
