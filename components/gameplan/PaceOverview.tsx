"use client";

import React from "react";
import { Gauge } from "lucide-react";
import { formatGoalValue, type GoalBar, type GoalStatus, type OverallProgress, type WorkdayPace } from "../../utils/gameplanMath";
import { CARD, CARD_TITLE, MUTED, GoalRow, NeutralRow, STATUS_STROKE, StatusPill } from "./gameplanUi";

export interface PaceRow {
  key: string;
  label: string;
  unit: "count" | "currency";
  current: number;
  /** null = no target for this metric. */
  bar: GoalBar | null;
  sub?: string;
}

const BASIS_COPY: Record<NonNullable<OverallProgress["basis"]>, string> = {
  items_and_premium: "Bound items and premium combined",
  items: "Bound items",
  premium: "Bound premium",
};

// Semicircle from 180deg (left) to 0deg (right); `pct` 0-100 maps along it.
const R = 80;
const CX = 100;
const CY = 96;
const point = (pct: number, r = R) => {
  const a = Math.PI * (1 - Math.min(100, Math.max(0, pct)) / 100);
  return { x: CX + r * Math.cos(a), y: CY - r * Math.sin(a) };
};
const arcPath = (pct: number) => {
  const end = point(pct);
  return `M ${CX - R} ${CY} A ${R} ${R} 0 0 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
};

function ArcGauge({ pct, expectedPct, status }: { pct: number; expectedPct: number; status: GoalStatus }) {
  const shown = Math.min(100, Math.max(0, pct));
  const inner = point(expectedPct, R - 12);
  const outer = point(expectedPct, R + 12);
  return (
    <svg viewBox="0 0 200 112" className="w-full max-w-[240px]" role="img" aria-label={`Overall ${Math.round(pct)}% of goal, should be ${Math.round(expectedPct)}% by now`}>
      <path d={arcPath(100)} fill="none" strokeWidth={14} strokeLinecap="round" className="stroke-gray-200 dark:stroke-slate-800" />
      {shown > 0 && <path d={arcPath(shown)} fill="none" strokeWidth={14} strokeLinecap="round" className={STATUS_STROKE[status]} />}
      {expectedPct > 0 && expectedPct < 100 && (
        <line x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} strokeWidth={3} strokeLinecap="round" className="stroke-indigo-700 dark:stroke-indigo-300" />
      )}
      <text x={CX} y={CY - 18} textAnchor="middle" className="fill-gray-900 dark:fill-slate-100 text-[28px] font-black">
        {Math.round(pct)}%
      </text>
      <text x={CX} y={CY - 2} textAnchor="middle" className="fill-gray-500 dark:fill-slate-400 text-[10px] font-bold uppercase tracking-wider">
        of goal
      </text>
    </svg>
  );
}

export default function PaceOverview({
  overall,
  rows,
  pace,
  subjectLabel,
}: {
  overall: OverallProgress;
  rows: PaceRow[];
  pace: WorkdayPace;
  subjectLabel: string;
}) {
  const workdayCopy = pace.isFutureMonth
    ? `${pace.totalWorkdays} workdays this month`
    : pace.isPastMonth
      ? `Month closed • ${pace.totalWorkdays} workdays`
      : `Workday ${pace.elapsedWorkdays} of ${pace.totalWorkdays} • ${pace.catchUpWorkdays} left`;
  return (
    <section aria-label="Pace to goal" className={`${CARD} p-5 flex flex-col gap-5`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge size={16} className="text-emerald-600 dark:text-emerald-400" aria-hidden />
          <h3 className={CARD_TITLE}>{subjectLabel} Pace</h3>
        </div>
        <span className={`text-[11px] font-semibold ${MUTED}`}>{workdayCopy}</span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,240px)_1fr] gap-5 items-center">
        {overall.basis ? (
          <div className="flex flex-col items-center gap-2">
            <ArcGauge pct={overall.pct} expectedPct={pace.expectedPacePct} status={overall.status} />
            <p className="text-sm font-bold text-gray-900 dark:text-slate-100">Overall {Math.round(overall.pct)}% of goal</p>
            <p className={`text-xs font-semibold ${MUTED}`}>Should be {Math.round(pace.expectedPacePct)}% by now</p>
            <p className={`text-[11px] font-semibold text-center ${MUTED}`}>{BASIS_COPY[overall.basis]}</p>
            <StatusPill status={overall.status} />
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1 text-center">
            <p className="text-sm font-bold text-gray-900 dark:text-slate-100">No production target set</p>
            <p className={`text-xs font-semibold ${MUTED}`}>Set bound items or premium in Customize Targets to pace this month.</p>
          </div>
        )}
        <div className="space-y-4">
          {rows.map((row) =>
            row.bar ? (
              <GoalRow key={row.key} bar={row.bar} workdays={pace.catchUpWorkdays} sub={row.sub} />
            ) : (
              <NeutralRow key={row.key} label={row.label} value={formatGoalValue(row.unit, row.current)} pill="No target set" sub={row.sub} />
            )
          )}
          {rows.some((row) => row.bar) && (
            <p className={`flex items-center gap-1.5 text-[11px] font-semibold ${MUTED}`}>
              <span className="inline-block h-3 w-0.5 rounded-full bg-indigo-700 dark:bg-indigo-300" aria-hidden /> Today&apos;s Pace
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
