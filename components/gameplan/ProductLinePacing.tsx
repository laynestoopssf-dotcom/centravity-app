"use client";

import React from "react";
import { Layers } from "lucide-react";
import { GOAL_SOURCE_LABEL, UNCAPPED_LINE_LABEL, benchmarkLabel, formatMoney, type LineRow, type WorkdayPace } from "../../utils/gameplanMath";
import { BONUS_PILL, CARD, CARD_TITLE, MUTED, BenchmarkLegend, GoalRow, OpenTrackRow } from "./gameplanUi";

const items = (n: number) => `${n} bound`;

export default function ProductLinePacing({ rows, pace }: { rows: LineRow[]; pace: WorkdayPace }) {
  const benchmark = benchmarkLabel(pace);
  return (
    <section aria-label="Product Line Pacing" className={`${CARD} p-5 space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers size={16} className="text-indigo-600 dark:text-indigo-400" aria-hidden />
          <h3 className={CARD_TITLE}>Product Line Pacing</h3>
        </div>
        <span className={`text-[11px] font-semibold ${MUTED}`}>Bound new business • items</span>
      </div>
      <div className="space-y-4">
        {rows.map((row) =>
          row.bar ? (
            <GoalRow key={row.key} bar={row.bar} workdays={pace.catchUpWorkdays} benchmark={benchmark} sub={`${formatMoney(row.premium)} premium • ${GOAL_SOURCE_LABEL[row.bar.source]}`} />
          ) : (
            <OpenTrackRow
              key={row.key}
              label={row.label}
              value={`${items(row.apps)} • ${formatMoney(row.premium)} premium`}
              fillPct={row.fillPct}
              pill={UNCAPPED_LINE_LABEL}
              pillTone={BONUS_PILL}
              sub="No quota • every bind counts toward the month"
            />
          )
        )}
      </div>
      {rows.some((row) => row.bar) && <BenchmarkLegend label={benchmark} />}
    </section>
  );
}
