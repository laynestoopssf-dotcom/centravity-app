"use client";

import React, { useState } from "react";
import { X } from "lucide-react";
import { targetOverrideFields, type TargetDraft } from "../../utils/gameplanMath";
import { isPublicDemoMode, notifyDemoBlocked } from "../../utils/publicDemoMode";
import { MUTED } from "./gameplanUi";

const FIELD =
  "mt-1 w-full rounded-xl px-3 py-2 text-sm font-semibold bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500";

const ROWS: { key: keyof TargetDraft; label: string; hint: string; step: number }[] = [
  { key: "monthlyApps", label: "Monthly Total Apps", hint: "P&C app target splits 60% Auto / 40% Fire automatically after subtracting Monthly Life target.", step: 1 },
  { key: "monthlyPremium", label: "Monthly bound premium ($)", hint: "Drives the Workday Pace Index with Total Apps", step: 100 },
  { key: "dailyTouches", label: "Daily outbound activities", hint: "Calls + texts per workday", step: 1 },
  { key: "dailyQuotes", label: "Daily quotes", hint: "Quotes per workday", step: 1 },
  { key: "annualLifeApps", label: "Annual Life items", hint: "Monthly Life quota = annual ÷ 12", step: 1 },
];

export default function CustomizeTargetsModal({
  producerName,
  initial,
  productionDays,
  onClose,
  onSave,
}: {
  producerName: string;
  initial: TargetDraft;
  productionDays: number;
  onClose: () => void;
  onSave: (fields: Record<string, number | boolean>) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Record<keyof TargetDraft, string>>(
    () => Object.fromEntries(ROWS.map((r) => [r.key, initial[r.key] ? String(initial[r.key]) : ""])) as Record<keyof TargetDraft, string>
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (isPublicDemoMode()) {
      notifyDemoBlocked();
      return;
    }
    const parsed = targetOverrideFields(
      Object.fromEntries(ROWS.map((r) => [r.key, draft[r.key].trim() === "" ? 0 : Number(draft[r.key])])) as unknown as TargetDraft,
      productionDays
    );
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(parsed.fields);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save targets.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-labelledby="customize-targets-title">
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-gray-200 dark:border-slate-800 px-5 py-4">
          <div>
            <h2 id="customize-targets-title" className="text-base font-black text-gray-900 dark:text-slate-100">Customize Targets</h2>
            <p className={`text-xs font-semibold ${MUTED}`}>{producerName} • saved as custom goals (Settings and Coaching use the same targets)</p>
            <p className={`text-xs font-semibold ${MUTED}`}>Leave a field blank for no target. Auto and Fire pace against the 60/40 split; Commercial and Health stay Bonus / Uncapped.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-800">
            <X size={18} />
          </button>
        </div>
        <div className="space-y-3 px-5 py-4">
          {ROWS.map((r) => (
            <label key={r.key} className="block">
              <span className="text-xs font-bold text-gray-800 dark:text-slate-200">{r.label}</span>
              <input
                type="number"
                min={0}
                step={r.step}
                inputMode="decimal"
                placeholder="No target"
                value={draft[r.key]}
                onChange={(e) => setDraft((d) => ({ ...d, [r.key]: e.target.value }))}
                className={FIELD}
              />
              <span className={`text-[11px] font-semibold ${MUTED}`}>{r.hint}</span>
            </label>
          ))}
          {error && (
            <p role="alert" className="rounded-xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-3 py-2 text-xs font-bold text-red-700 dark:text-red-300">
              {error}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-gray-200 dark:border-slate-800 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-4 py-2 text-sm font-bold text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-700"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
          >
            {saving ? "Saving…" : "Save Targets"}
          </button>
        </div>
      </div>
    </div>
  );
}
