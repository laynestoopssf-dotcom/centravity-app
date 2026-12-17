"use client";

import React from "react";
import { Layers } from "lucide-react";
import { formatMoney, type GoalBar, type LineMixRow } from "../../utils/gameplanMath";
import { CARD, CARD_TITLE, MUTED, GoalRow, NeutralRow } from "./gameplanUi";

export default function LineGoals({ bars, mix, hasLines, workdays }: { bars: GoalBar[]; mix: LineMixRow[]; hasLines: boolean; workdays: number }) {
  return (
    <section aria-label="Goals by line" className={`${CARD} p-5 space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers size={16} className="text-indigo-600 dark:text-indigo-400" aria-hidden />
          <h3 className={CARD_TITLE}>Goals by Line</h3>
        </div>
        <span className={`text-[11px] font-semibold ${MUTED}`}>Bound new business • items</span>
      </div>
      {!hasLines ? (
        <p className={`text-sm font-semibold ${MUTED}`}>No product lines are configured for this agency yet.</p>
      ) : bars.length === 0 && mix.length === 0 ? (
        <p className={`text-sm font-semibold ${MUTED}`}>No line quotas set and no bound production yet this month.</p>
      ) : (
        <div className="space-y-4">
          {bars.map((bar) => (
            <GoalRow key={bar.key} bar={bar} workdays={workdays} />
          ))}
          {mix.length > 0 && (
            <div className="space-y-3">
              <p className={`text-[10px] font-black uppercase tracking-wider ${MUTED}`}>MTD Production Mix</p>
              {mix.map((row) => (
                <NeutralRow
                  key={row.key}
                  label={row.label}
                  value={`${row.apps} bound ${row.apps === 1 ? "item" : "items"} • ${formatMoney(row.premium)}`}
                  pill="No line quota"
                />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
