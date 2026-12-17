"use client";

import React, { useState } from "react";
import { ChevronDown, Lock, Ticket, TrendingUp } from "lucide-react";
import { formatGateCopy, formatMoney, type GameplanCommission } from "../../utils/gameplanMath";
import { CARD, CARD_TITLE, MUTED } from "./gameplanUi";

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export default function CommissionVoucherCard({
  commission,
  loading,
  restricted,
  possessive,
  monthLabel,
}: {
  commission: GameplanCommission | null;
  loading: boolean;
  /** The viewer may not see this producer's commission math. */
  restricted: boolean;
  /** "your" / "Ava's" */
  possessive: string;
  monthLabel: string;
}) {
  const [open, setOpen] = useState(false);

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <Ticket size={16} className="text-indigo-600 dark:text-indigo-400" aria-hidden />
        <h3 className={CARD_TITLE}>Commission Voucher</h3>
      </div>
      <span className={`text-[11px] font-semibold ${MUTED}`}>
        {monthLabel}
        {commission?.planName ? ` • ${commission.planName} • ${commission.tierLabel}` : ""}
      </span>
    </div>
  );

  if (restricted) {
    return (
      <section aria-label="Commission voucher" className={`${CARD} p-5 flex flex-col gap-4`}>
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
          <Lock size={20} className="text-gray-500 dark:text-slate-400" aria-hidden />
          <p className="text-sm font-semibold text-gray-700 dark:text-slate-300">Commission details are private to this producer.</p>
        </div>
      </section>
    );
  }

  if (loading || !commission) {
    return (
      <section aria-label="Commission voucher" className={`${CARD} p-5 flex flex-col gap-4`}>
        {header}
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-14 rounded-xl bg-gray-100 dark:bg-slate-800 animate-pulse" />
          ))}
        </div>
      </section>
    );
  }

  const { result, gate, momentum, changes } = commission;
  const noPlan = !commission.planName;

  return (
    <section aria-label="Commission voucher" className={`${CARD} p-5 flex flex-col gap-4`}>
      {header}

      <div className="rounded-xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 px-4 py-3">
        <p className="text-[10px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300">Earned MTD (Issued)</p>
        <p className="text-3xl font-black text-emerald-700 dark:text-emerald-300 tabular-nums">{formatMoney(commission.earned)}</p>
        <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
          {result.isLocked
            ? "Locked until the unlock gate is met"
            : result.bonusTotal > 0
              ? `Includes ${formatMoney(result.bonusTotal)} in bonuses`
              : noPlan
                ? "No comp plan assigned"
                : "Paid on policies issued this month"}
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="rounded-xl border border-dashed border-gray-300 dark:border-slate-700 px-4 py-3">
          <p className={`text-[10px] font-black uppercase tracking-wider ${MUTED}`}>90-Day Pending (Awaiting Issue)</p>
          <p className="text-xl font-black text-gray-900 dark:text-slate-100 tabular-nums">{formatMoney(commission.pending)}</p>
          <p className={`text-[11px] font-semibold ${MUTED}`}>
            {commission.pendingApps} {commission.pendingApps === 1 ? "policy" : "policies"} awaiting issue
            {commission.pendingExcludedApps > 0 ? ` • ${commission.pendingExcludedApps} older than 90 days` : ""}
          </p>
        </div>
        <div className="rounded-xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50 dark:bg-indigo-500/10 px-4 py-3">
          <p className="text-[10px] font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300">Left on the Table</p>
          <p className="text-xl font-black text-indigo-700 dark:text-indigo-300 tabular-nums">{gate ? formatMoney(gate.upside) : "$0"}</p>
          <p className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
            {gate ? formatGateCopy(gate, possessive) : noPlan ? "Assign a comp plan to see tier upside" : "Top tier reached — every gate is unlocked"}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 px-3 py-1 text-xs font-bold text-emerald-700 dark:text-emerald-300">
          <TrendingUp size={14} aria-hidden />
          {momentum.amount > 0
            ? `+${formatMoney(momentum.amount)} issued ${momentum.label}`
            : momentum.policies > 0
              ? `${momentum.policies} issued ${momentum.label} • commission still locked`
              : `No new issued commission ${momentum.label}`}
        </span>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/10"
        >
          What Changed <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
      </div>

      {open && (
        <ul className="divide-y divide-gray-200 dark:divide-slate-800 rounded-xl border border-gray-200 dark:border-slate-800">
          {changes.length === 0 ? (
            <li className={`px-3 py-3 text-xs font-semibold ${MUTED}`}>No issued or bound movements in the last 7 days.</li>
          ) : (
            changes.map((c, i) => (
              <li key={`${c.kind}-${c.at}-${i}`} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                <span className="flex items-center gap-2 min-w-0">
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-black uppercase ${
                      c.kind === "issued"
                        ? "bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                        : "bg-blue-50 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/30 text-blue-700 dark:text-blue-300"
                    }`}
                  >
                    {c.kind}
                  </span>
                  <span className="truncate font-semibold text-gray-800 dark:text-slate-200">{c.productLine || "Policy"}</span>
                  <span className={MUTED}>{shortDate(c.at)}</span>
                </span>
                <span className="shrink-0 text-right tabular-nums">
                  <span className="font-bold text-gray-900 dark:text-slate-100">{formatMoney(c.premium)}</span>
                  {c.commission > 0 && (
                    <span className={c.kind === "issued" ? "ml-2 font-bold text-emerald-700 dark:text-emerald-300" : `ml-2 font-semibold ${MUTED}`}>
                      {c.kind === "issued" ? `+${formatMoney(c.commission)}` : `~${formatMoney(c.commission)} pending`}
                    </span>
                  )}
                </span>
              </li>
            ))
          )}
        </ul>
      )}
    </section>
  );
}
