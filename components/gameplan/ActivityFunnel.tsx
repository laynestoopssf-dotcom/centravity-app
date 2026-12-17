"use client";

import React from "react";
import { Filter } from "lucide-react";
import { benchmarkLabel, formatGoalValue, type GoalBar, type WorkdayPace } from "../../utils/gameplanMath";
import { CARD, CARD_TITLE, BenchmarkLegend, GoalRow, OpenTrackRow } from "./gameplanUi";

export interface FunnelRow {
  key: string;
  label: string;
  unit: "count" | "currency";
  current: number;
  /** null = no target for this metric. */
  bar: GoalBar | null;
  sub?: string;
}

const runRate = (current: number, pace: WorkdayPace) => {
  const days = pace.isFutureMonth ? 0 : pace.elapsedWorkdays;
  return days > 0 ? `${formatGoalValue("count", Math.round((current / days) * 10) / 10)}/workday run-rate` : null;
};

export default function ActivityFunnel({ rows, pace, conversion }: { rows: FunnelRow[]; pace: WorkdayPace; conversion: { rate: number | null; lagging: boolean } }) {
  const benchmark = benchmarkLabel(pace);
  return (
    <section aria-label="Activity-to-Bind Funnel" className={`${CARD} p-5 space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Filter size={16} className="text-emerald-600 dark:text-emerald-400" aria-hidden />
          <h3 className={CARD_TITLE}>Activity-to-Bind Funnel</h3>
        </div>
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
      <div className="space-y-4">
        {rows.map((row) => {
          const sub = row.sub ?? runRate(row.current, pace) ?? undefined;
          return row.bar ? (
            <GoalRow key={row.key} bar={{ ...row.bar, label: row.label }} workdays={pace.catchUpWorkdays} benchmark={benchmark} sub={sub} />
          ) : (
            <OpenTrackRow key={row.key} label={row.label} value={formatGoalValue(row.unit, row.current)} fillPct={0} pill="No target set" sub={sub} />
          );
        })}
      </div>
      {rows.some((row) => row.bar) && <BenchmarkLegend label={benchmark} />}
    </section>
  );
}
