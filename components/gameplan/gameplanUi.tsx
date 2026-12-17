"use client";

import React from "react";
import { GOAL_SOURCE_LABEL, GOAL_STATUS_LABEL, formatGoalValue, type GoalBar, type GoalStatus } from "../../utils/gameplanMath";

export const CARD = "bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl shadow-sm";
export const CARD_TITLE = "text-xs font-black uppercase tracking-wider text-gray-800 dark:text-slate-200";
export const MUTED = "text-gray-500 dark:text-slate-400";

export const STATUS_PILL: Record<GoalStatus, string> = {
  achieved: "bg-emerald-600 text-white border-transparent",
  on_track: "bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300",
  at_risk: "bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-300",
  behind: "bg-red-50 dark:bg-red-500/10 border-red-200 dark:border-red-500/30 text-red-700 dark:text-red-300",
};

export const STATUS_FILL: Record<GoalStatus, string> = {
  achieved: "bg-emerald-500",
  on_track: "bg-emerald-500",
  at_risk: "bg-amber-500",
  behind: "bg-red-500",
};

export const STATUS_STROKE: Record<GoalStatus, string> = {
  achieved: "stroke-emerald-500",
  on_track: "stroke-emerald-500",
  at_risk: "stroke-amber-500",
  behind: "stroke-red-500",
};

export function StatusPill({ status, className = "" }: { status: GoalStatus; className?: string }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap ${STATUS_PILL[status]} ${className}`}>
      {GOAL_STATUS_LABEL[status]}
    </span>
  );
}

/** Progress bar with the vertical "Today's Pace" tick. */
export function PaceBar({ bar, height = "h-2.5" }: { bar: GoalBar; height?: string }) {
  const fill = Math.min(100, Math.max(0, bar.pct));
  const tick = Math.min(100, Math.max(0, bar.pacePct));
  return (
    <div className={`relative w-full ${height} rounded-full bg-gray-100 dark:bg-slate-800`}>
      <div className={`absolute inset-y-0 left-0 rounded-full ${STATUS_FILL[bar.status]} transition-all`} style={{ width: `${fill}%` }} />
      {bar.pacePct > 0 && bar.pacePct < 100 && (
        <div
          className="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-indigo-700 dark:bg-indigo-300"
          style={{ left: `calc(${tick}% - 1px)` }}
          title={`Today's pace: ${formatGoalValue(bar.unit, bar.paceValue)}`}
          aria-hidden
        />
      )}
    </div>
  );
}

export const NEUTRAL_PILL = "bg-gray-50 dark:bg-slate-800 border-gray-200 dark:border-slate-700 text-gray-600 dark:text-slate-300";

/** Production without a target: what was done, a neutral pill, no bar and no status. */
export function NeutralRow({ label, value, pill, sub }: { label: string; value: string; pill: string; sub?: string }) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-sm font-bold text-gray-900 dark:text-slate-100 truncate">{label}</span>
          <span className={`text-xs font-semibold ${MUTED}`}>{value}</span>
        </div>
        <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap ${NEUTRAL_PILL}`}>{pill}</span>
      </div>
      {sub && <p className={`text-[11px] font-semibold ${MUTED}`}>{sub}</p>}
    </div>
  );
}

export function goalGapCopy(bar: GoalBar, workdays: number): string {
  if (bar.status === "achieved") return "Goal achieved";
  if (bar.perWorkday === null) return bar.remaining > 0 ? `${formatGoalValue(bar.unit, bar.remaining, true)} short at month end` : "On target";
  const per = bar.unit === "currency" ? formatGoalValue("currency", bar.perWorkday, true) : formatGoalValue("count", Math.ceil(bar.perWorkday * 10) / 10);
  return `${per}/workday across ${workdays} ${workdays === 1 ? "workday" : "workdays"} left`;
}

export function GoalRow({ bar, workdays, sub }: { bar: GoalBar; workdays: number; sub?: string }) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-sm font-bold text-gray-900 dark:text-slate-100 truncate">{bar.label}</span>
          <span className={`text-xs font-semibold ${MUTED}`}>
            {formatGoalValue(bar.unit, bar.current)} of {formatGoalValue(bar.unit, bar.target)} • {Math.round(bar.pct)}%
          </span>
        </div>
        <StatusPill status={bar.status} />
      </div>
      <PaceBar bar={bar} />
      <div className={`flex flex-wrap justify-between gap-x-3 text-[11px] font-semibold ${MUTED}`}>
        <span>{goalGapCopy(bar, workdays)}</span>
        <span title={GOAL_SOURCE_LABEL[bar.source]}>{sub ?? GOAL_SOURCE_LABEL[bar.source]}</span>
      </div>
    </div>
  );
}
