"use client";

import React, { useState } from "react";
import { EyeOff, PieChart } from "lucide-react";
import { formatCompactMoney, formatMoney, type ContributionSlice } from "../../utils/gameplanMath";
import { CARD, CardHeader, MUTED } from "./gameplanUi";

// Saturated fills read on both the white and the slate-900 card.
const SLICE_FILLS = ["bg-emerald-500", "bg-indigo-500", "bg-sky-500", "bg-amber-500", "bg-violet-500", "bg-rose-500", "bg-slate-400"];

type Mode = "producer" | "line";

export default function OfficeContribution({
  byProducer,
  byLine,
  stealth,
  officeLabel,
}: {
  byProducer: { slices: ContributionSlice[]; total: number };
  byLine: { slices: ContributionSlice[]; total: number };
  stealth: boolean;
  officeLabel: string;
}) {
  const [mode, setMode] = useState<Mode>("producer");
  const data = mode === "producer" ? byProducer : byLine;

  return (
    <section aria-label="Office Contribution" className={`${CARD} p-5 space-y-4`}>
      <CardHeader icon={<PieChart size={16} className="text-emerald-600 dark:text-emerald-400" aria-hidden />} title="Office Contribution">
        <div role="group" aria-label="Contribution view" className="flex bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 p-0.5 rounded-lg">
          {(["producer", "line"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={`px-3 py-1 text-[11px] font-bold rounded-md transition-colors ${mode === m ? "bg-white dark:bg-slate-900 shadow-sm text-emerald-700 dark:text-emerald-300" : "text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200"}`}
            >
              {m === "producer" ? "By Producer" : "By Line"}
            </button>
          ))}
        </div>
      </CardHeader>

      {data.total <= 0 ? (
        <p className={`text-sm font-semibold ${MUTED}`}>No bound premium in {officeLabel} this month yet.</p>
      ) : (
        <>
          <div className="flex h-3.5 w-full gap-0.5 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800" role="img" aria-label={`${officeLabel} bound premium ${formatMoney(data.total)}`}>
            {data.slices.map((s, i) => (
              <div
                key={s.id}
                className={`h-full first:rounded-l-full last:rounded-r-full ${SLICE_FILLS[i % SLICE_FILLS.length]}`}
                style={{ width: `${Math.max(0, s.pct)}%` }}
                title={`${s.label}: ${formatCompactMoney(s.value)} • ${Math.round(s.pct)}%`}
              />
            ))}
          </div>
          <ul className="space-y-1.5">
            {data.slices.map((s, i) => (
              <li key={s.id} className="flex items-center justify-between gap-2 text-xs">
                <span className={`flex items-center gap-2 min-w-0 ${s.isFocus ? "font-black text-gray-900 dark:text-slate-100" : "font-semibold text-gray-700 dark:text-slate-300"}`}>
                  <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${SLICE_FILLS[i % SLICE_FILLS.length]}`} aria-hidden />
                  <span className="truncate">{s.label}</span>
                </span>
                <span className={`shrink-0 tabular-nums font-semibold ${MUTED}`}>
                  {formatCompactMoney(s.value)} • {Math.round(s.pct)}%
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className={`space-y-1 border-t border-gray-200 dark:border-slate-800 pt-2 text-[11px] font-semibold ${MUTED}`}>
        <p>{officeLabel} • {formatMoney(data.total)} bound premium</p>
        {stealth && mode === "producer" && (
          <p className="flex items-center gap-1.5">
            <EyeOff size={12} aria-hidden /> Stealth Mode is on — teammates are grouped together.
          </p>
        )}
      </div>
    </section>
  );
}
