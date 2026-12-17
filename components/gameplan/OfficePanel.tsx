"use client";

import React, { useState } from "react";
import { PieChart, Trophy, EyeOff } from "lucide-react";
import { formatCompactMoney, formatMoney, type ContributionSlice, type PackLeaderboard } from "../../utils/gameplanMath";
import { CARD, CARD_TITLE, MUTED } from "./gameplanUi";

// Saturated strokes/fills read on both the white and the slate-900 card.
const SLICE_STROKES = ["stroke-emerald-500", "stroke-indigo-500", "stroke-sky-500", "stroke-amber-500", "stroke-violet-500", "stroke-rose-500", "stroke-slate-400"];
const SLICE_DOTS = ["bg-emerald-500", "bg-indigo-500", "bg-sky-500", "bg-amber-500", "bg-violet-500", "bg-rose-500", "bg-slate-400"];

function Donut({ slices, total }: { slices: ContributionSlice[]; total: number }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const lens = slices.map((s) => (s.pct / 100) * c);
  const starts = lens.map((_, i) => lens.slice(0, i).reduce((a, b) => a + b, 0));
  return (
    <svg viewBox="0 0 140 140" className="h-36 w-36 shrink-0 -rotate-90" role="img" aria-label={`Office premium ${formatMoney(total)}`}>
      <circle cx={70} cy={70} r={r} fill="none" strokeWidth={18} className="stroke-gray-100 dark:stroke-slate-800" />
      {slices.map((s, i) => (
        <circle
          key={s.id}
          cx={70}
          cy={70}
          r={r}
          fill="none"
          strokeWidth={s.isFocus ? 22 : 18}
          strokeDasharray={`${Math.max(0, lens[i] - 1.5)} ${c}`}
          strokeDashoffset={-starts[i]}
          className={SLICE_STROKES[i % SLICE_STROKES.length]}
        />
      ))}
    </svg>
  );
}

export default function OfficePanel({
  byProducer,
  byLine,
  leaderboard,
  officeLabel,
}: {
  byProducer: { slices: ContributionSlice[]; total: number };
  byLine: { slices: ContributionSlice[]; total: number };
  leaderboard: PackLeaderboard;
  officeLabel: string;
}) {
  const [mode, setMode] = useState<"producer" | "line">("producer");
  const data = mode === "producer" ? byProducer : byLine;
  const maxApps = Math.max(1, ...leaderboard.rows.map((r) => r.apps));

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Office contribution" className={`${CARD} p-5 space-y-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <PieChart size={16} className="text-emerald-600 dark:text-emerald-400" aria-hidden />
            <h3 className={CARD_TITLE}>Office Contribution</h3>
          </div>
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
        </div>
        {data.total <= 0 ? (
          <p className={`text-sm font-semibold ${MUTED}`}>No bound premium in {officeLabel} this month yet.</p>
        ) : (
          <div className="flex flex-col sm:flex-row items-center gap-4">
            <Donut slices={data.slices} total={data.total} />
            <ul className="w-full space-y-1.5">
              {data.slices.map((s, i) => (
                <li key={s.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className={`flex items-center gap-2 min-w-0 ${s.isFocus ? "font-black text-gray-900 dark:text-slate-100" : "font-semibold text-gray-700 dark:text-slate-300"}`}>
                    <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${SLICE_DOTS[i % SLICE_DOTS.length]}`} />
                    <span className="truncate">{s.label}</span>
                  </span>
                  <span className={`shrink-0 tabular-nums font-semibold ${MUTED}`}>
                    {formatCompactMoney(s.value)} • {Math.round(s.pct)}%
                  </span>
                </li>
              ))}
              <li className={`pt-1 text-[11px] font-semibold ${MUTED}`}>{officeLabel} • {formatMoney(data.total)} bound premium</li>
            </ul>
          </div>
        )}
        {leaderboard.stealth && mode === "producer" && (
          <p className={`flex items-center gap-1.5 text-[11px] font-semibold ${MUTED}`}>
            <EyeOff size={12} aria-hidden /> Stealth Mode is on — teammates are grouped together.
          </p>
        )}
      </section>

      <section aria-label="Pack leaderboard" className={`${CARD} p-5 space-y-3`}>
        <div className="flex items-center gap-2">
          <Trophy size={16} className="text-amber-600 dark:text-amber-400" aria-hidden />
          <h3 className={CARD_TITLE}>Pack Leaderboard</h3>
          <span className={`text-[11px] font-semibold ${MUTED}`}>Bound items this month</span>
        </div>
        {leaderboard.chase && (
          <p className="rounded-xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50 dark:bg-indigo-500/10 px-3 py-2 text-xs font-bold text-indigo-700 dark:text-indigo-300">
            {leaderboard.chase}
          </p>
        )}
        {leaderboard.rows.length === 0 ? (
          <p className={`text-sm font-semibold ${MUTED}`}>No teammates in this Location yet.</p>
        ) : (
          <ol className="space-y-2">
            {leaderboard.rows.map((r) => (
              <li key={r.id} className={`rounded-xl px-2 py-1.5 ${r.isFocus ? "bg-emerald-50 dark:bg-emerald-500/10" : ""}`}>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-2 min-w-0">
                    <span className={`w-6 shrink-0 text-right font-black tabular-nums ${MUTED}`}>{r.rank !== null ? `#${r.rank}` : "—"}</span>
                    <span className={`truncate ${r.isFocus ? "font-black text-emerald-700 dark:text-emerald-300" : "font-semibold text-gray-800 dark:text-slate-200"}`}>
                      {r.isViewer ? `${r.name} (You)` : r.name}
                    </span>
                    {r.isOwner && (
                      <span className="shrink-0 rounded-full border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-1.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                        Owner
                      </span>
                    )}
                  </span>
                  <span className={`shrink-0 tabular-nums font-semibold ${MUTED}`}>
                    {r.apps} • {formatCompactMoney(r.premium)}
                  </span>
                </div>
                <div className="ml-8 mt-1 h-1.5 rounded-full bg-gray-100 dark:bg-slate-800">
                  <div className={`h-full rounded-full ${r.isFocus ? "bg-emerald-500" : "bg-indigo-400"}`} style={{ width: `${(r.apps / maxApps) * 100}%` }} />
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
