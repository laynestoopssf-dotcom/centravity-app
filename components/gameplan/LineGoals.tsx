"use client";

import React from "react";
import { Layers } from "lucide-react";
import type { GoalBar } from "../../utils/gameplanMath";
import { CARD, CARD_TITLE, MUTED, GoalRow } from "./gameplanUi";

export default function LineGoals({ bars, workdays }: { bars: GoalBar[]; workdays: number }) {
  return (
    <section aria-label="Goals by line" className={`${CARD} p-5 space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers size={16} className="text-indigo-600 dark:text-indigo-400" aria-hidden />
          <h3 className={CARD_TITLE}>Goals by Line</h3>
        </div>
        <span className={`text-[11px] font-semibold ${MUTED}`}>Bound new business • items</span>
      </div>
      {bars.length === 0 ? (
        <p className={`text-sm font-semibold ${MUTED}`}>No product lines are configured for this agency yet.</p>
      ) : (
        <div className="space-y-4">
          {bars.map((bar) => (
            <GoalRow key={bar.key} bar={bar} workdays={workdays} />
          ))}
        </div>
      )}
    </section>
  );
}
