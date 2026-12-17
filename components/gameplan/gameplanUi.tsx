"use client";

import React from "react";
import { GOAL_SOURCE_LABEL, GOAL_STATUS_LABEL, formatGoalValue, type GoalBar, type GoalStatus } from "../../utils/gameplanMath";

export const CARD = "bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl shadow-sm";
export const CARD_TITLE = "text-xs font-black uppercase tracking-wider text-gray-800 dark:text-slate-200";
export const MUTED = "text-gray-500 dark:text-slate-400";
export const EYEBROW = "text-[10px] font-black uppercase tracking-wider";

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

export const NEUTRAL_PILL = "bg-gray-50 dark:bg-slate-800 border-gray-200 dark:border-slate-700 text-gray-600 dark:text-slate-300";
export const BONUS_PILL = "bg-violet-50 dark:bg-violet-500/10 border-violet-200 dark:border-violet-500/30 text-violet-700 dark:text-violet-300";

const PILL = "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap";

export function StatusPill({ status, className = "" }: { status: GoalStatus; className?: string }) {
  return <span className={`${PILL} ${STATUS_PILL[status]} ${className}`}>{GOAL_STATUS_LABEL[status]}</span>;
}

export function Pill({ tone, children }: { tone: string; children: React.ReactNode }) {
  return <span className={`${PILL} ${tone}`}>{children}</span>;
}

/** The vertical Day N Benchmark marker, positioned at `pct` of a relative track. */
export function BenchmarkTick({ pct, title }: { pct: number; title: string }) {
  if (!(pct > 0 && pct < 100)) return null;
  return (
    <div
      className="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-indigo-700 dark:bg-indigo-300"
      style={{ left: `calc(${Math.min(100, Math.max(0, pct))}% - 1px)` }}
      title={title}
      aria-hidden
    />
  );
}

export function CardHeader({ icon, title, children }: { icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        {icon}
        <h3 className={CARD_TITLE}>{title}</h3>
      </div>
      {children}
    </div>
  );
}

export function BenchmarkLegend({ label }: { label: string }) {
  return (
    <p className={`flex items-center gap-1.5 text-[11px] font-semibold ${MUTED}`}>
      <span className="inline-block h-3 w-0.5 rounded-full bg-indigo-700 dark:bg-indigo-300" aria-hidden /> {label}
    </p>
  );
}

/** Progress bar with the vertical Day N Benchmark tick. */
export function PaceBar({ bar, benchmark, height = "h-2.5" }: { bar: GoalBar; benchmark: string; height?: string }) {
  const fill = Math.min(100, Math.max(0, bar.pct));
  return (
    <div className={`relative w-full ${height} rounded-full bg-gray-100 dark:bg-slate-800`}>
      <div className={`absolute inset-y-0 left-0 rounded-full ${STATUS_FILL[bar.status]} transition-all`} style={{ width: `${fill}%` }} />
      <BenchmarkTick pct={bar.pacePct} title={`${benchmark}: ${formatGoalValue(bar.unit, bar.paceValue)}`} />
    </div>
  );
}

export function goalGapCopy(bar: GoalBar, workdays: number): string {
  if (bar.status === "achieved") return "Target achieved";
  if (bar.perWorkday === null) return bar.remaining > 0 ? `${formatGoalValue(bar.unit, bar.remaining, true)} short at month end` : "On target";
  const per = bar.unit === "currency" ? formatGoalValue("currency", bar.perWorkday, true) : formatGoalValue("count", Math.ceil(bar.perWorkday * 10) / 10);
  return `${per}/workday across ${workdays} ${workdays === 1 ? "workday" : "workdays"} left`;
}

export function GoalRow({ bar, workdays, benchmark, sub }: { bar: GoalBar; workdays: number; benchmark: string; sub?: string }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-sm font-bold text-gray-900 dark:text-slate-100 whitespace-nowrap">{bar.label}</span>
          <span className={`text-xs font-semibold tabular-nums truncate ${MUTED}`}>
            {formatGoalValue(bar.unit, bar.current)} of {formatGoalValue(bar.unit, bar.target)} • {Math.round(bar.pct)}%
          </span>
        </div>
        <StatusPill status={bar.status} className="shrink-0" />
      </div>
      <PaceBar bar={bar} benchmark={benchmark} />
      <div className={`flex flex-wrap justify-between gap-x-3 text-[11px] font-semibold ${MUTED}`}>
        <span>{goalGapCopy(bar, workdays)}</span>
        <span title={GOAL_SOURCE_LABEL[bar.source]}>{sub ?? GOAL_SOURCE_LABEL[bar.source]}</span>
      </div>
    </div>
  );
}

/** Production without a quota: the same track, filled against `fillPct`, a neutral pill, no tick and no status. */
export function OpenTrackRow({ label, value, fillPct, pill, pillTone = NEUTRAL_PILL, sub }: { label: string; value: string; fillPct: number; pill: string; pillTone?: string; sub?: string }) {
  const fill = Math.min(100, Math.max(0, fillPct));
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-sm font-bold text-gray-900 dark:text-slate-100 truncate">{label}</span>
          <span className={`text-xs font-semibold tabular-nums ${MUTED}`}>{value}</span>
        </div>
        <Pill tone={pillTone}>{pill}</Pill>
      </div>
      <div className="relative h-2.5 w-full rounded-full bg-gray-100 dark:bg-slate-800">
        {fill > 0 && <div className="absolute inset-y-0 left-0 rounded-full bg-violet-400 dark:bg-violet-400/70" style={{ width: `${fill}%` }} />}
      </div>
      {sub && <p className={`text-[11px] font-semibold ${MUTED}`}>{sub}</p>}
    </div>
  );
}
