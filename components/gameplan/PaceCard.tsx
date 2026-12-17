"use client";

import React from "react";
import { Gauge } from "lucide-react";
import { benchmarkLabel, formatGoalValue, type GoalBar, type GoalStatus, type OverallProgress, type WorkdayPace } from "../../utils/gameplanMath";
import { CARD, CardHeader, EYEBROW, MUTED, STATUS_STROKE, BenchmarkLegend, GoalRow, OpenTrackRow, StatusPill } from "./gameplanUi";

export interface FunnelRow {
  key: string;
  label: string;
  unit: "count" | "currency";
  current: number;
  /** null = no target for this metric. */
  bar: GoalBar | null;
  sub?: string;
}

const BASIS_COPY: Record<NonNullable<OverallProgress["basis"]>, string> = {
  items_and_premium: "Bound items + premium attainment",
  items: "Bound items attainment",
  premium: "Bound premium attainment",
};

const runRate = (current: number, pace: WorkdayPace) => {
  const days = pace.isFutureMonth ? 0 : pace.elapsedWorkdays;
  return days > 0 ? `${formatGoalValue("count", Math.round((current / days) * 10) / 10)}/workday run-rate` : null;
};

// Full circle starting at 12 o'clock, clockwise; `pct` 0-100 maps around it.
const C = 100;
const R = 82;
const CIRCUMFERENCE = 2 * Math.PI * R;
const clampPct = (pct: number) => Math.min(100, Math.max(0, pct));
const pointAt = (pct: number) => {
  const a = (clampPct(pct) / 100) * 2 * Math.PI;
  return { x: C + R * Math.sin(a), y: C - R * Math.cos(a) };
};

function PaceRing({ pct, benchmarkPct, status, hasTarget, benchmark }: { pct: number; benchmarkPct: number; status: GoalStatus; hasTarget: boolean; benchmark: string }) {
  const shown = hasTarget ? clampPct(pct) : 0;
  const dot = pointAt(benchmarkPct);
  const showDot = hasTarget && benchmarkPct > 0 && benchmarkPct < 100;
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[200px]">
      <svg viewBox="0 0 200 200" className="h-full w-full" role="img" aria-label={hasTarget ? `${Math.round(pct)}% of goal; ${benchmark}` : "No production target set"}>
        <circle cx={C} cy={C} r={R} fill="none" strokeWidth={16} className="stroke-gray-100 dark:stroke-slate-800" />
        {shown > 0 && (
          <circle
            cx={C}
            cy={C}
            r={R}
            fill="none"
            strokeWidth={16}
            strokeLinecap="round"
            strokeDasharray={`${(shown / 100) * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
            transform={`rotate(-90 ${C} ${C})`}
            className={`${STATUS_STROKE[status]} transition-all`}
          />
        )}
        {showDot && (
          <circle cx={dot.x} cy={dot.y} r={7} strokeWidth={3} className="fill-indigo-700 dark:fill-indigo-300 stroke-white dark:stroke-slate-900">
            <title>{benchmark}</title>
          </circle>
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-5xl font-black tracking-tight tabular-nums text-gray-900 dark:text-slate-100">{hasTarget ? `${Math.round(pct)}%` : "—"}</span>
        <span className={`mt-1 ${EYEBROW} ${MUTED}`}>{hasTarget ? "Of Goal" : "No Target"}</span>
      </div>
    </div>
  );
}

export default function PaceCard({
  overall,
  rows,
  pace,
  conversion,
  subjectLabel,
}: {
  overall: OverallProgress;
  rows: FunnelRow[];
  pace: WorkdayPace;
  conversion: { rate: number | null; lagging: boolean };
  /** "Your" / "Alex's" */
  subjectLabel: string;
}) {
  const benchmark = benchmarkLabel(pace);
  const workdayCopy = pace.isFutureMonth
    ? `${pace.totalWorkdays} workdays this month`
    : pace.isPastMonth
      ? `Month closed • ${pace.totalWorkdays} workdays`
      : `Workday ${pace.elapsedWorkdays} of ${pace.totalWorkdays} • ${pace.catchUpWorkdays} left`;
  const hasTarget = !!overall.basis;

  return (
    <section aria-label={`${subjectLabel} Pace`} className={`${CARD} p-5 flex flex-col gap-5`}>
      <CardHeader icon={<Gauge size={16} className="text-emerald-600 dark:text-emerald-400" aria-hidden />} title={`${subjectLabel} Pace`}>
        <span className={`text-[11px] font-semibold ${MUTED}`}>{workdayCopy}</span>
      </CardHeader>

      <div className="grid flex-1 grid-cols-1 items-center gap-6 md:grid-cols-[minmax(0,200px)_minmax(0,1fr)]">
        <div className="flex flex-col items-center gap-2">
          <PaceRing pct={overall.pct} benchmarkPct={pace.expectedPacePct} status={overall.status} hasTarget={hasTarget} benchmark={benchmark} />
          {hasTarget ? (
            <>
              <p className="flex items-center gap-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-indigo-700 dark:bg-indigo-300" aria-hidden /> {benchmark}
              </p>
              <StatusPill status={overall.status} />
              <p className={`text-[11px] font-semibold text-center ${MUTED}`}>{BASIS_COPY[overall.basis!]}</p>
            </>
          ) : (
            <p className={`text-[11px] font-semibold text-center ${MUTED}`}>Set bound items or premium in Customize Targets to pace this month.</p>
          )}
        </div>

        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`${EYEBROW} ${MUTED}`}>Activity-to-Bind Funnel</p>
            {conversion.rate !== null && (
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                  conversion.lagging
                    ? "bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-300"
                    : "bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                }`}
              >
                {Math.round(conversion.rate * 100)}% quote-to-bind
              </span>
            )}
          </div>
          {rows.map((row) => {
            const sub = row.sub ?? runRate(row.current, pace) ?? undefined;
            return row.bar ? (
              <GoalRow key={row.key} bar={{ ...row.bar, label: row.label }} workdays={pace.catchUpWorkdays} benchmark={benchmark} sub={sub} />
            ) : (
              <OpenTrackRow key={row.key} label={row.label} value={formatGoalValue(row.unit, row.current)} fillPct={0} pill="No target set" sub={sub} />
            );
          })}
          {rows.some((row) => row.bar) && <BenchmarkLegend label={benchmark} />}
        </div>
      </div>
    </section>
  );
}
