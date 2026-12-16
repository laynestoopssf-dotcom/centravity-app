"use client";

import React, { useEffect, useRef, useState } from "react";
import { DollarSign, X, TrendingUp } from "lucide-react";
import type { BindEstimateResult } from "../../utils/bindCommissionEstimate";

const usd2 = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const usd0 = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

/** Local-only card (never broadcast): the producer's estimated payout for the business they just bound. */
export default function BindCommissionPopup({ result, onClose, autoDismissMs = 15000 }: { result: BindEstimateResult | null; onClose: () => void; autoDismissMs?: number }) {
  const [paused, setPaused] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!result || paused || autoDismissMs <= 0) return;
    const t = window.setTimeout(() => closeRef.current(), autoDismissMs);
    return () => window.clearTimeout(t);
  }, [result, paused, autoDismissMs]);

  useEffect(() => {
    if (!result) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeRef.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [result]);

  if (!result) return null;
  const { estimate, forPeer, producerName } = result;

  return (
    <div
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="fixed bottom-4 right-4 z-[70] w-[min(92vw,380px)] bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl shadow-2xl p-5 animate-in slide-in-from-bottom-4 fade-in duration-300"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"><DollarSign size={18} /></div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400">Estimated Commission Earned on Issue</p>
            {forPeer && <p className="text-xs font-semibold text-gray-600 dark:text-slate-300">for {producerName}</p>}
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close commission estimate" className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors">
          <X size={16} />
        </button>
      </div>

      <p className="mt-3 text-4xl font-black tracking-tight text-emerald-600 dark:text-emerald-400">+{usd2(estimate.amount)}</p>

      <ul className="mt-3 space-y-1.5">
        {estimate.lines.map((l, i) => (
          <li key={i} className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0">
              <span className="font-bold text-gray-900 dark:text-slate-100">{l.productLine}{l.count > 1 ? ` ×${l.count}` : ""}</span>
              <span className="text-gray-500 dark:text-slate-400"> · {usd0(l.premium)} premium · {l.rateLabel}</span>
            </span>
            <span className="font-bold text-gray-900 dark:text-slate-100 shrink-0">+{usd2(l.amount)}</span>
          </li>
        ))}
      </ul>

      <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 px-3 py-2">
        <span className="text-xs font-semibold text-gray-600 dark:text-slate-300">Comp rate / current tier</span>
        <span className="text-xs font-bold text-gray-900 dark:text-slate-100 text-right">{estimate.tierLabel}{estimate.planName ? ` · ${estimate.planName}` : ""}</span>
      </div>

      {(estimate.notes.length > 0 || estimate.monthLift > 0) && (
        <ul className="mt-2 space-y-1">
          {estimate.monthLift > 0 && (
            <li className="flex gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300"><TrendingUp size={13} className="shrink-0 mt-0.5" /> Also adds +{usd2(estimate.monthLift)} to this month&apos;s earlier issues (tier applies to the whole month).</li>
          )}
          {estimate.notes.map((n, i) => (
            <li key={i} className={`text-xs font-semibold ${n.startsWith("Commission is still locked") ? "text-amber-700 dark:text-amber-300" : "text-purple-700 dark:text-purple-300"}`}>{n}</li>
          ))}
        </ul>
      )}

      <p className="mt-3 text-[11px] text-gray-500 dark:text-slate-400">Estimated based on current schedule &amp; tier upon policy issue.</p>
    </div>
  );
}
