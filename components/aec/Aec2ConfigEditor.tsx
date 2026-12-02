"use client";

import React, { useEffect, useState } from "react";
import InfoTooltip from "../ui/InfoTooltip";
import { formatDollars } from "../../utils/formatNumber";
import { resolveParentLine } from "../../utils/productLines";
import { fetchTrackedLifeCarryover } from "../../utils/aec2Api";
import { AEC2_ROWS, type Aec2Benchmark, type Aec2Config, type Aec2RowKey } from "../../utils/aec2Math";

const toText = (v: number | null | undefined) => (v == null ? "" : String(v));

/**
 * Blank stays null (an unconfigured threshold, never 0); allows a leading "-" when `allowNegative`.
 * Keeps the raw text while it's mid-edit ("-", "1.") so typing isn't fought by re-formatting.
 */
export function NullableNumberInput({
  value,
  onChange,
  allowNegative = false,
  integer = false,
  placeholder = "-",
  disabled = false,
  className = "",
  ariaLabel,
}: {
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  allowNegative?: boolean;
  integer?: boolean;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}) {
  const [text, setText] = useState(toText(value));
  const [synced, setSynced] = useState<number | null | undefined>(value);
  if (value !== synced) {
    setSynced(value);
    const parsed = text.trim() === "" ? null : Number(text);
    if (parsed !== value) setText(toText(value));
  }

  const pattern = integer ? (allowNegative ? /^-?\d*$/ : /^\d*$/) : allowNegative ? /^-?\d*\.?\d*$/ : /^\d*\.?\d*$/;
  return (
    <input
      type="text"
      inputMode={integer && !allowNegative ? "numeric" : "decimal"}
      aria-label={ariaLabel}
      value={text}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(e) => {
        const raw = e.target.value.replace(/,/g, "").trim();
        if (!pattern.test(raw)) return;
        setText(raw);
        if (raw === "") {
          setSynced(null);
          onChange(null);
          return;
        }
        if (raw === "-" || raw.endsWith(".")) return;
        const n = Number(raw);
        if (Number.isFinite(n)) {
          setSynced(n);
          onChange(n);
        }
      }}
      className={className}
    />
  );
}

const cellInput =
  "w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg text-sm font-bold text-gray-900 dark:text-slate-100 placeholder:text-gray-300 dark:placeholder:text-slate-600 outline-none focus:ring-2 focus:ring-indigo-500/30";
const naCell = "w-full p-2 rounded-lg text-xs font-bold text-center text-gray-400 dark:text-slate-400 bg-gray-100 dark:bg-slate-800/70 border border-gray-100 dark:border-slate-800 select-none";
const labelCls = "block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1";

/**
 * Section 4 "Additional Earned Comp - AEC 2.0" editor (Branch Settings for calendar 2027+, Annual Plan Editor for
 * plan_year >= 2027): Base AEC Rate, Max Total Rate Cap, Prior-Year Life Credit Carryover, and the 9-row table.
 */
export interface CarryoverSource {
  agencyId: string;
  officeId: string;
  productLines: unknown;
  soleOffice: boolean;
}

// Keyed on a serialized copy of the inputs so a new-but-equal object from the parent doesn't refetch.
function useTrackedLifeCarryover(source: CarryoverSource | undefined, year: number): number | null {
  const key = source ? JSON.stringify([source.agencyId, source.officeId, source.soleOffice, source.productLines ?? [], year]) : "";
  const [result, setResult] = useState<{ key: string; value: number | null }>({ key: "", value: null });
  useEffect(() => {
    if (!key) return;
    const [agencyId, officeId, soleOffice, lines, y] = JSON.parse(key) as [string, string, boolean, any[], number];
    let cancelled = false;
    fetchTrackedLifeCarryover(agencyId, officeId, y, (l) => resolveParentLine(l, Array.isArray(lines) ? lines : []) === "Life", soleOffice).then((value) => {
      if (!cancelled) setResult({ key, value });
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return result.key === key ? result.value : null;
}

export default function Aec2ConfigEditor({
  config,
  onChange,
  baseRate,
  onBaseRateChange,
  carryoverSource,
  carryoverYear,
}: {
  config: Aec2Config;
  onChange: (next: Aec2Config) => void;
  baseRate: number;
  onBaseRateChange: (v: number) => void;
  /** Where to read the auto-tracked spillover from last year's issued Life policies. */
  carryoverSource?: CarryoverSource;
  /** The year the carryover flows INTO (spillover comes from carryoverYear - 1). */
  carryoverYear: number;
}) {
  const trackedCarryover = useTrackedLifeCarryover(carryoverSource, carryoverYear);
  const setRow = (key: Aec2RowKey, patch: Partial<Aec2Benchmark>) =>
    onChange({ ...config, benchmarks: { ...config.benchmarks, [key]: { ...config.benchmarks[key], ...patch } } });

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label className={labelCls}>Current Base AEC Rate (%)</label>
          <NullableNumberInput
            value={baseRate}
            onChange={(v) => onBaseRateChange(v ?? 0)}
            placeholder="0"
            className="w-full p-2.5 bg-white border border-blue-200 rounded-lg text-sm font-bold text-blue-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
          />
          <p className="text-[10px] text-gray-400 mt-1">Applied to Auto &amp; Fire base commissions in revenue estimates.</p>
        </div>
        <div>
          <label className={`${labelCls} flex items-center gap-1`}>
            Max Total Rate Cap (%)
            <InfoTooltip text="The combined AEC 2.0 rate never exceeds this, no matter how far past Max each row goes." />
          </label>
          <NullableNumberInput
            value={config.max_rate_cap}
            onChange={(v) => onChange({ ...config, max_rate_cap: v ?? 4 })}
            placeholder="4.00"
            className="w-full p-2.5 bg-white border border-gray-200 rounded-lg text-sm font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
          />
        </div>
        <div>
          <label className={`${labelCls} flex items-center gap-1`}>
            Prior-Year Life Credit Carryover ($)
            <InfoTooltip text="Manual adjustment for Life business written before billing frequency was tracked. Added on top of the spillover Centravity tracks automatically from last year's issued Life policies." />
          </label>
          <NullableNumberInput
            value={config.prior_year_life_credit_carryover}
            onChange={(v) => onChange({ ...config, prior_year_life_credit_carryover: v ?? 0 })}
            allowNegative
            placeholder="0"
            className="w-full p-2.5 bg-white border border-gray-200 rounded-lg text-sm font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
          />
          <p className="text-[10px] text-gray-400 mt-1">
            Auto-tracked spillover from {carryoverYear - 1} Life policies:{" "}
            <span className="font-bold text-gray-600 dark:text-slate-300">
              {trackedCarryover == null ? "unavailable" : formatDollars(trackedCarryover)}
            </span>
          </p>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-slate-800">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 dark:bg-slate-900">
            <tr className="text-left text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400">
              <th className="p-3">Metric</th>
              <th className="p-3 w-32">Min</th>
              <th className="p-3 w-32">Target</th>
              <th className="p-3 w-32">Max</th>
              <th className="p-3 w-32">Available Rate (%)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-slate-800 bg-white dark:bg-slate-950">
            {AEC2_ROWS.map((spec) => {
              const b = config.benchmarks[spec.key];
              const integer = spec.unit === "count";
              const thresholdProps = { allowNegative: spec.allowNegative, integer, className: cellInput };
              return (
                <tr key={spec.key} className={spec.key === "fs_pc_production" ? "bg-amber-50/40 dark:bg-amber-900/10" : undefined}>
                  <td className="p-3">
                    <p className="font-bold text-gray-900 dark:text-slate-100 flex items-center gap-1">
                      {spec.label}
                      {spec.gated && <span className="text-[9px] font-black uppercase text-amber-600 bg-amber-50 dark:bg-amber-900/30 rounded px-1">Gated</span>}
                    </p>
                    <p className="text-[10px] text-gray-400 dark:text-slate-400">
                      {spec.source}
                      {spec.unit === "dollars" ? " ($)" : ""}
                    </p>
                  </td>
                  <td className="p-2">
                    <NullableNumberInput ariaLabel={`${spec.label} min`} value={b.min} onChange={(v) => setRow(spec.key, { min: v })} {...thresholdProps} />
                  </td>
                  <td className="p-2">
                    {spec.hasTarget ? (
                      <NullableNumberInput ariaLabel={`${spec.label} target`} value={b.target} onChange={(v) => setRow(spec.key, { target: v })} {...thresholdProps} />
                    ) : (
                      <div className={naCell} aria-disabled>N/A</div>
                    )}
                  </td>
                  <td className="p-2">
                    {spec.hasMax ? (
                      <NullableNumberInput ariaLabel={`${spec.label} max`} value={b.max} onChange={(v) => setRow(spec.key, { max: v })} {...thresholdProps} />
                    ) : (
                      <div className={naCell} aria-disabled>N/A</div>
                    )}
                  </td>
                  <td className="p-2">
                    {spec.defaultRate != null ? (
                      <NullableNumberInput
                        ariaLabel={`${spec.label} available rate`}
                        value={b.available_rate ?? spec.defaultRate}
                        onChange={(v) => setRow(spec.key, { available_rate: v ?? spec.defaultRate ?? 0 })}
                        placeholder={spec.defaultRate.toFixed(2)}
                        className={cellInput}
                      />
                    ) : (
                      <div className={naCell} aria-disabled>N/A</div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[10px] text-gray-400 dark:text-slate-400">
        Leave Min or Max blank to switch a row off. Net Gain Min/Target can be negative. Each row earns linearly from Min (0%) to Max (its Available Rate); Target is a marker only. Life &amp; IPS rows pay only once the FS P&amp;C Production Min is met.
      </p>
    </div>
  );
}
