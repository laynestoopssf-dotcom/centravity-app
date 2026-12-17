"use client";

import React, { useState } from "react";
import { EyeOff, Trophy } from "lucide-react";
import { formatCompactMoney, formatMoney, type FloorStandings as Standings } from "../../utils/gameplanMath";
import { CARD, CARD_TITLE, MUTED } from "./gameplanUi";

type Basis = "items" | "premium";

export default function FloorStandings({ standings, officeLabel }: { standings: Standings; officeLabel: string }) {
  const [basis, setBasis] = useState<Basis>("items");
  const { rows, totalApps, totalPremium, otherShare } = standings;
  const other = basis === "items" ? otherShare.items : otherShare.premium;

  return (
    <section aria-label="Floor Standings & Office Share" className={`${CARD} p-5 space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Trophy size={16} className="text-amber-600 dark:text-amber-400" aria-hidden />
          <h3 className={CARD_TITLE}>Floor Standings &amp; Office Share</h3>
        </div>
        <div role="group" aria-label="Office share basis" className="flex bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 p-0.5 rounded-lg">
          {(["items", "premium"] as const).map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={basis === b}
              onClick={() => setBasis(b)}
              className={`px-2.5 py-0.5 text-[11px] font-bold rounded-md transition-colors ${basis === b ? "bg-white dark:bg-slate-900 shadow-sm text-emerald-700 dark:text-emerald-300" : "text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200"}`}
            >
              {b === "items" ? "Items" : "Premium"}
            </button>
          ))}
        </div>
      </div>

      {standings.chase && (
        <p className="rounded-xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50 dark:bg-indigo-500/10 px-3 py-2 text-xs font-bold text-indigo-700 dark:text-indigo-300">
          {standings.chase}
        </p>
      )}

      {rows.length === 0 ? (
        <p className={`text-sm font-semibold ${MUTED}`}>No teammates in this Location yet.</p>
      ) : (
        <ol className="space-y-1">
          <li className={`grid grid-cols-[2rem_minmax(0,1fr)_auto] gap-2 px-2 text-[10px] font-black uppercase tracking-wider ${MUTED}`} aria-hidden>
            <span className="text-right">#</span>
            <span>Producer • Office share</span>
            <span className="text-right">Bound</span>
          </li>
          {rows.map((r) => {
            const share = basis === "items" ? r.itemShare : r.premiumShare;
            return (
              <li key={r.id} className={`grid grid-cols-[2rem_minmax(0,1fr)_auto] items-start gap-2 rounded-xl px-2 py-2 ${r.isFocus ? "bg-emerald-50 dark:bg-emerald-500/10" : ""}`}>
                <span className={`pt-0.5 text-right text-sm font-black tabular-nums ${r.rank === 1 ? "text-amber-600 dark:text-amber-400" : MUTED}`}>{r.rank !== null ? `#${r.rank}` : "—"}</span>
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={`truncate text-xs ${r.isFocus ? "font-black text-emerald-700 dark:text-emerald-300" : "font-semibold text-gray-800 dark:text-slate-200"}`}>
                      {r.isViewer ? `${r.name} (You)` : r.name}
                    </span>
                    {r.isOwner && (
                      <span className="shrink-0 rounded-full border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-1.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                        Owner
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 flex-1 rounded-full bg-gray-100 dark:bg-slate-800">
                      <div className={`h-full rounded-full ${r.isFocus ? "bg-emerald-500" : "bg-indigo-400"}`} style={{ width: `${Math.min(100, share)}%` }} />
                    </div>
                    <span className={`w-9 shrink-0 text-right text-[11px] font-bold tabular-nums ${MUTED}`}>{Math.round(share)}%</span>
                  </div>
                  {r.gap && (
                    <p className={`text-[11px] font-bold ${r.rank === 1 ? "text-emerald-700 dark:text-emerald-300" : "text-indigo-700 dark:text-indigo-300"}`}>{r.gap}</p>
                  )}
                </div>
                <span className="pt-0.5 text-right text-xs tabular-nums">
                  <span className="block font-black text-gray-900 dark:text-slate-100">
                    {r.apps} {r.apps === 1 ? "item" : "items"}
                  </span>
                  <span className={`block font-semibold ${MUTED}`}>{formatCompactMoney(r.premium)}</span>
                </span>
              </li>
            );
          })}
        </ol>
      )}

      <div className={`space-y-1 border-t border-gray-200 dark:border-slate-800 pt-2 text-[11px] font-semibold ${MUTED}`}>
        {other > 0 && <p>Others (not shown on leaderboards): {Math.round(other)}% of office {basis}</p>}
        <p>
          {officeLabel} • {totalApps} bound {totalApps === 1 ? "item" : "items"} • {formatMoney(totalPremium)} premium
        </p>
        {standings.stealth && (
          <p className="flex items-center gap-1.5">
            <EyeOff size={12} aria-hidden /> Stealth Mode is on — teammates are anonymized.
          </p>
        )}
      </div>
    </section>
  );
}
