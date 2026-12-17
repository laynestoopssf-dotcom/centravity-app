"use client";

import React from "react";
import { EyeOff, Trophy } from "lucide-react";
import { formatCompactMoney, formatMoney, type FloorStandings as Standings } from "../../utils/gameplanMath";
import { CARD, CardHeader, MUTED } from "./gameplanUi";

export default function FloorStandings({ standings, officeLabel }: { standings: Standings; officeLabel: string }) {
  const { rows, totalApps, totalPremium, otherShare } = standings;
  const maxApps = Math.max(1, ...rows.map((r) => r.apps));

  return (
    <section aria-label="Floor Standings" className={`${CARD} p-5 space-y-3`}>
      <CardHeader icon={<Trophy size={16} className="text-amber-600 dark:text-amber-400" aria-hidden />} title="Floor Standings">
        <span className={`text-[11px] font-semibold ${MUTED}`}>Bound items this month</span>
      </CardHeader>

      {standings.chase && (
        <p className="rounded-full border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50 dark:bg-indigo-500/10 px-3 py-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300">
          {standings.chase}
        </p>
      )}

      {rows.length === 0 ? (
        <p className={`text-sm font-semibold ${MUTED}`}>No teammates in this Location yet.</p>
      ) : (
        <ol className="space-y-1.5">
          {rows.map((r) => (
            <li key={r.id} className={`rounded-xl px-2 py-1.5 ${r.isFocus ? "bg-emerald-50 dark:bg-emerald-500/10" : ""}`}>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-2 min-w-0">
                  <span className={`w-7 shrink-0 text-right font-black tabular-nums ${r.rank === 1 ? "text-amber-600 dark:text-amber-400" : MUTED}`}>{r.rank !== null ? `#${r.rank}` : "—"}</span>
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
                  <span className="font-black text-gray-900 dark:text-slate-100">{r.apps} {r.apps === 1 ? "item" : "items"}</span> • {formatCompactMoney(r.premium)}
                </span>
              </div>
              <div className="ml-9 mt-1.5 h-2 rounded-full bg-gray-100 dark:bg-slate-800">
                <div
                  className={`h-full rounded-full ${r.isFocus ? "bg-emerald-500" : r.isOwner ? "bg-slate-400" : "bg-indigo-400"}`}
                  style={{ width: `${(r.apps / maxApps) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ol>
      )}

      <div className={`space-y-1 border-t border-gray-200 dark:border-slate-800 pt-2 text-[11px] font-semibold ${MUTED}`}>
        {otherShare.items > 0 && <p>Others (not shown on leaderboards): {Math.round(otherShare.items)}% of office items</p>}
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
