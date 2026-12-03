"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Briefcase, Loader2, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import FormattedNumberInput from "../ui/FormattedNumberInput";
import InfoTooltip from "../ui/InfoTooltip";
import {
  DEFAULT_EXISTING_ADVISORY_RATE,
  DEFAULT_EXISTING_ANNUITY_TRAIL_RATE,
  DEFAULT_EXISTING_TRAIL_RATE,
  DEFAULT_IPS_COMMISSION_CONFIG,
  DEFAULT_IPS_ROAM_MULTIPLIER,
  normalizeIpsCommissionConfig,
  resolveIpsLicensing,
  type IpsCommissionConfig,
  type IpsTier,
} from "../../utils/ipsCommissionMath";
import { saveIpsAgencySettings, saveOfficeIpsBooks, type OfficeIpsBooksPatch } from "../../utils/ipsPayrollApi";

// Settings -> IPS & Securities. Owner/admin edit (the database enforces the same); everyone else sees it read-only.

const CONTROL =
  "w-full px-3 py-2 rounded-lg text-sm font-semibold outline-none bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500 disabled:opacity-60";
const PERCENT_CONTROL =
  "w-full pl-3 pr-7 py-2 rounded-lg text-sm font-semibold outline-none bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500 disabled:opacity-60";
const LABEL = "block text-[11px] font-bold text-gray-600 dark:text-slate-300 uppercase tracking-wider mb-1";

type Office = { id: string; name: string } & Record<string, unknown>;

interface Props {
  agencySettings: Record<string, any> | null;
  setAgencySettings: (next: Record<string, any>) => void;
  offices: Office[];
  setOffices?: (updater: (prev: Office[]) => Office[]) => void;
  canEdit: boolean;
  showToast: (msg: string, kind?: "success" | "error") => void;
  onSaved?: () => void;
}

function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${checked ? "bg-teal-600" : "bg-gray-300 dark:bg-slate-600"}`}
    >
      <span className={`inline-block h-5 w-5 rounded-full bg-white dark:bg-slate-900 shadow transition-transform ${checked ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  );
}

const pctText = (n: number) => String(Math.round(n * 10000) / 10000);
const toNum = (s: string) => (s.trim() === "" ? NaN : Number(s));

function PercentInput({ value, onChange, disabled, id }: { value: number; onChange: (v: number) => void; disabled?: boolean; id?: string }) {
  const [text, setText] = useState(pctText(value));
  useEffect(() => setText(pctText(value)), [value]);
  return (
    <div className="relative">
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step="0.0001"
        min={0}
        max={100}
        disabled={disabled}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const n = toNum(text);
          if (Number.isFinite(n) && n >= 0 && n <= 100) onChange(n);
          else setText(pctText(value));
        }}
        className={PERCENT_CONTROL}
      />
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-gray-500 dark:text-slate-400">%</span>
    </div>
  );
}

function TierTable({
  tiers,
  onChange,
  disabled,
  withFlat,
  rateLabel,
}: {
  tiers: IpsTier[];
  onChange: (t: IpsTier[]) => void;
  disabled?: boolean;
  withFlat?: boolean;
  rateLabel: string;
}) {
  const update = (i: number, patch: Partial<IpsTier>) => onChange(tiers.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  return (
    <div className="space-y-2">
      <div className={`grid ${withFlat ? "grid-cols-[1fr_1fr_1fr_auto]" : "grid-cols-[1fr_1fr_auto]"} gap-2 text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400`}>
        <span>Purchase / balance from</span>
        <span>{rateLabel}</span>
        {withFlat && <span>Flat annual fee</span>}
        <span className="sr-only">Remove</span>
      </div>
      {tiers.map((t, i) => (
        <div key={i} className={`grid ${withFlat ? "grid-cols-[1fr_1fr_1fr_auto]" : "grid-cols-[1fr_1fr_auto]"} gap-2 items-center`}>
          <FormattedNumberInput
            value={t.min}
            disabled={disabled || i === 0}
            onChange={(v) => update(i, { min: v === "" ? 0 : v })}
            className={CONTROL}
          />
          <PercentInput value={t.rate} disabled={disabled || (withFlat && t.flat_annual != null)} onChange={(v) => update(i, { rate: v })} />
          {withFlat && (
            <FormattedNumberInput
              value={t.flat_annual ?? ""}
              placeholder="None"
              allowDecimal
              disabled={disabled}
              onChange={(v) => update(i, { flat_annual: v === "" ? null : v })}
              className={CONTROL}
            />
          )}
          <button
            type="button"
            disabled={disabled || tiers.length <= 1 || i === 0}
            onClick={() => onChange(tiers.filter((_, j) => j !== i))}
            className="p-2 rounded-lg text-gray-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 disabled:opacity-30 disabled:cursor-not-allowed"
            aria-label="Remove tier"
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          const last = tiers[tiers.length - 1];
          onChange([...tiers, { min: (last?.min || 0) + 100000, rate: last?.rate ?? 0 }]);
        }}
        className="text-xs font-bold text-blue-700 dark:text-blue-300 hover:underline disabled:opacity-40 flex items-center gap-1"
      >
        <Plus size={12} /> Add tier
      </button>
    </div>
  );
}

const BOOK_FIELDS = [
  { book: "ips_existing_trail_book", rate: "ips_existing_trail_rate", fallback: DEFAULT_EXISTING_TRAIL_RATE, label: "12b-1 Trail Book", license: "series663" },
  { book: "ips_existing_annuity_trail_book", rate: "ips_existing_annuity_trail_rate", fallback: DEFAULT_EXISTING_ANNUITY_TRAIL_RATE, label: "Annuity Trail Book", license: "variableProducts" },
  { book: "ips_existing_advisory_aum_book", rate: "ips_existing_advisory_blended_rate", fallback: DEFAULT_EXISTING_ADVISORY_RATE, label: "Advisory AUM Book", license: "advisory65" },
] as const;

type BookDraft = Record<string, { book: number; ratePct: number }>;

const bookDraftFor = (o: Office): BookDraft =>
  Object.fromEntries(
    BOOK_FIELDS.map((f) => {
      const raw = o[f.rate];
      const rate = raw === null || raw === undefined || raw === "" ? f.fallback : Number(raw);
      return [f.book, { book: Number(o[f.book]) || 0, ratePct: (Number.isFinite(rate) ? rate : f.fallback) * 100 }];
    })
  );

export default function IpsSecuritiesSettings({ agencySettings, setAgencySettings, offices, setOffices, canEdit, showToast, onSaved }: Props) {
  const [enabled, setEnabled] = useState(false);
  const [s663, setS663] = useState(false);
  const [variable, setVariable] = useState(false);
  const [advisory, setAdvisory] = useState(false);
  const [multiplier, setMultiplier] = useState(String(DEFAULT_IPS_ROAM_MULTIPLIER));
  const [config, setConfig] = useState<IpsCommissionConfig>(DEFAULT_IPS_COMMISSION_CONFIG);
  const [books, setBooks] = useState<Record<string, BookDraft>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEnabled(agencySettings?.ips_enabled === true);
    setS663(agencySettings?.ips_license_series_6_63 === true);
    setVariable(agencySettings?.ips_license_variable_products === true);
    setAdvisory(agencySettings?.ips_license_advisory_65 === true);
    const m = agencySettings?.ips_roam_credit_multiplier;
    setMultiplier(String(m === null || m === undefined ? DEFAULT_IPS_ROAM_MULTIPLIER : Number(m)));
    setConfig(normalizeIpsCommissionConfig(agencySettings?.ips_commission_config));
  }, [agencySettings]);

  useEffect(() => {
    setBooks(Object.fromEntries((offices || []).map((o) => [o.id, bookDraftFor(o)])));
  }, [offices]);

  const licensing = useMemo(
    () => resolveIpsLicensing({ ips_enabled: enabled, ips_license_series_6_63: s663, ips_license_variable_products: variable, ips_license_advisory_65: advisory }),
    [enabled, s663, variable, advisory]
  );
  const multiplierNum = toNum(multiplier);
  const multiplierValid = Number.isFinite(multiplierNum) && multiplierNum >= 0 && multiplierNum <= 1;
  const disabled = !canEdit || saving;

  const setSection = <K extends keyof IpsCommissionConfig>(key: K, patch: Partial<IpsCommissionConfig[K]>) =>
    setConfig((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));

  const save = async () => {
    if (!agencySettings?.id || !canEdit) return;
    if (!multiplierValid) {
      showToast("Roam Credit multiplier must be between 0 and 1 (e.g. 0.03).", "error");
      return;
    }
    setSaving(true);
    try {
      const normalized = normalizeIpsCommissionConfig(config);
      const patch = {
        ips_enabled: enabled,
        ips_license_series_6_63: s663,
        ips_license_variable_products: variable,
        ips_license_advisory_65: advisory,
        ips_roam_credit_multiplier: multiplierNum,
        ips_commission_config: normalized,
      };
      await saveIpsAgencySettings(agencySettings.id, patch);
      const officePatches: [string, OfficeIpsBooksPatch][] = [];
      for (const o of offices || []) {
        const d = books[o.id];
        if (!d) continue;
        const next = Object.fromEntries(
          BOOK_FIELDS.flatMap((f) => [
            [f.book, Math.max(0, d[f.book].book || 0)],
            [f.rate, Math.min(1, Math.max(0, (d[f.book].ratePct || 0) / 100))],
          ])
        ) as OfficeIpsBooksPatch;
        const changed = BOOK_FIELDS.some((f) => Number(o[f.book] ?? 0) !== next[f.book] || Number(o[f.rate] ?? f.fallback) !== next[f.rate]);
        if (changed) officePatches.push([o.id, next]);
      }
      for (const [id, p] of officePatches) await saveOfficeIpsBooks(id, p);
      setAgencySettings({ ...agencySettings, ...patch });
      if (officePatches.length && setOffices) {
        const byId = new Map(officePatches);
        setOffices((prev) => prev.map((o) => (byId.has(o.id) ? { ...o, ...byId.get(o.id) } : o)));
      }
      setConfig(normalized);
      showToast("IPS & Securities settings saved.", "success");
      onSaved?.();
    } catch (err) {
      showToast((err instanceof Error && err.message) || "Could not save IPS & Securities settings.", "error");
    } finally {
      setSaving(false);
    }
  };

  const licenseRows = [
    {
      key: "s663",
      checked: s663,
      set: setS663,
      title: "Brokerage, IRAs & 529s (Series 6 / 63)",
      body: "Unlocks retail fund, IRA, SEP / SIMPLE, taxable brokerage, 401(k) and 529 accounts, the 12b-1 trail book and IPS Roam Credits.",
    },
    {
      key: "variable",
      checked: variable,
      set: setVariable,
      title: "Variable Life & Annuities",
      body: "Unlocks variable annuity accounts in IPS Production and the VUL target / excess commission split in Life.",
    },
    {
      key: "advisory",
      checked: advisory,
      set: setAdvisory,
      title: "Fee-Based Advisory (Series 65 / IAR)",
      body: "Unlocks advisory accounts, the quarterly advisory fee schedule and the advisory AUM book. Advisory accounts can only be credited to the owner or IAR-authorized reps.",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2 ui-tint-emerald border rounded-lg"><Briefcase size={20} /></div>
            <div>
              <h3 className="font-bold text-gray-900 dark:text-slate-100">IPS &amp; Securities</h3>
              <p className="text-xs text-gray-600 dark:text-slate-400">Investment production, commissions, existing books and IPS Roam Credits. Off by default.</p>
            </div>
          </div>
          <Toggle checked={enabled} onChange={setEnabled} disabled={disabled} label="Enable IPS & Securities" />
        </div>
        {!canEdit && (
          <p className="px-6 pt-4 text-xs font-semibold text-amber-800 dark:text-amber-300">Only an agency owner or admin can change these settings.</p>
        )}
        {enabled ? (
          <div className="p-6 space-y-3">
            {licenseRows.map((r) => (
              <div key={r.key} className="flex items-center justify-between gap-4 p-4 rounded-xl border border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-800/50">
                <div>
                  <h4 className="text-sm font-bold text-gray-900 dark:text-slate-100">{r.title}</h4>
                  <p className="text-xs text-gray-600 dark:text-slate-400 mt-0.5 max-w-2xl">{r.body}</p>
                </div>
                <Toggle checked={r.checked} onChange={r.set} disabled={disabled} label={r.title} />
              </div>
            ))}
            {!licensing.productionUnlocked && (
              <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">Turn on at least one license to show the IPS Production tab.</p>
            )}
          </div>
        ) : (
          <p className="p-6 text-sm text-gray-600 dark:text-slate-400">
            IPS &amp; Securities is off: the IPS Production tab, IPS revenue, IPS Roam Credits and IPS payroll are hidden. Saved settings are kept.
          </p>
        )}
      </div>

      {enabled && licensing.productionUnlocked && (
        <>
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm p-6 space-y-4">
            <div>
              <h3 className="font-bold text-gray-900 dark:text-slate-100 flex items-center gap-1.5">
                IPS Roam Credits
                <InfoTooltip text="Roam Credits = eligible IPS New Money x this multiplier. Includes variable annuities; excludes non-commissionable dollars and VUL (VUL counts as Life). No caps." />
              </h3>
              <p className="text-xs text-gray-600 dark:text-slate-400">Credits earned per $1 of eligible IPS New Money.</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
              <div>
                <label htmlFor="ips-roam-multiplier" className={LABEL}>Multiplier</label>
                <input
                  id="ips-roam-multiplier"
                  type="number"
                  step="0.001"
                  min={0}
                  max={1}
                  disabled={disabled}
                  value={multiplier}
                  onChange={(e) => setMultiplier(e.target.value)}
                  className={CONTROL}
                />
              </div>
              <p className="md:col-span-2 text-sm text-gray-700 dark:text-slate-300">
                {multiplierValid
                  ? `$100,000 of IPS New Money = ${(100000 * multiplierNum).toLocaleString(undefined, { maximumFractionDigits: 2 })} Roam Credits`
                  : "Enter a value between 0 and 1."}
              </p>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm p-6 space-y-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-bold text-gray-900 dark:text-slate-100">Commission Schedules</h3>
                <p className="text-xs text-gray-600 dark:text-slate-400">
                  Agency commission rates by schedule. Breakpoints are cliffs: each purchase earns the single rate of the tier its amount reaches.
                </p>
              </div>
              <button
                type="button"
                disabled={disabled}
                onClick={() => setConfig(DEFAULT_IPS_COMMISSION_CONFIG)}
                className="shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border border-gray-300 dark:border-slate-600 text-gray-700 dark:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <RotateCcw size={14} /> Reset to defaults
              </button>
            </div>

            {licensing.series663 && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="space-y-3">
                  <h4 className="text-sm font-bold text-gray-900 dark:text-slate-100">Retail Fund Breakpoints</h4>
                  <TierTable
                    tiers={config.retail_fund_breakpoints.upfront_tiers}
                    onChange={(t) => setSection("retail_fund_breakpoints", { upfront_tiers: t })}
                    disabled={disabled}
                    rateLabel="Upfront"
                  />
                  <div className="max-w-[12rem]">
                    <label className={LABEL}>Annual trail</label>
                    <PercentInput value={config.retail_fund_breakpoints.trail_rate} disabled={disabled} onChange={(v) => setSection("retail_fund_breakpoints", { trail_rate: v })} />
                  </div>
                </section>
                <section className="space-y-3">
                  <h4 className="text-sm font-bold text-gray-900 dark:text-slate-100">529 Breakpoints</h4>
                  <TierTable
                    tiers={config.education_529_breakpoints.upfront_tiers}
                    onChange={(t) => setSection("education_529_breakpoints", { upfront_tiers: t })}
                    disabled={disabled}
                    rateLabel="Upfront"
                  />
                  <div className="max-w-[12rem]">
                    <label className={LABEL}>Annual trail</label>
                    <PercentInput value={config.education_529_breakpoints.trail_rate} disabled={disabled} onChange={(v) => setSection("education_529_breakpoints", { trail_rate: v })} />
                  </div>
                </section>
                <section className="space-y-3">
                  <h4 className="text-sm font-bold text-gray-900 dark:text-slate-100">Trail Only (12b-1) &mdash; 401(k)</h4>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={LABEL}>Upfront</label>
                      <PercentInput value={config.trail_only_12b1.upfront_rate} disabled={disabled} onChange={(v) => setSection("trail_only_12b1", { upfront_rate: v })} />
                    </div>
                    <div>
                      <label className={LABEL}>Annual trail</label>
                      <PercentInput value={config.trail_only_12b1.trail_rate} disabled={disabled} onChange={(v) => setSection("trail_only_12b1", { trail_rate: v })} />
                    </div>
                  </div>
                </section>
              </div>
            )}

            {licensing.variableProducts && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="space-y-3">
                  <h4 className="text-sm font-bold text-gray-900 dark:text-slate-100">Variable Annuity (Upfront)</h4>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={LABEL}>Upfront</label>
                      <PercentInput value={config.annuity_upfront.upfront_rate} disabled={disabled} onChange={(v) => setSection("annuity_upfront", { upfront_rate: v })} />
                    </div>
                    <div>
                      <label className={LABEL}>Annual trail</label>
                      <PercentInput value={config.annuity_upfront.trail_rate} disabled={disabled} onChange={(v) => setSection("annuity_upfront", { trail_rate: v })} />
                    </div>
                  </div>
                </section>
                <section className="space-y-3">
                  <h4 className="text-sm font-bold text-gray-900 dark:text-slate-100 flex items-center gap-1.5">
                    Variable Universal Life
                    <InfoTooltip text="Earned as premium is collected (by billing frequency) in the first policy year: collected premium up to the policy's target earns the target rate, the rest earns the excess rate." />
                  </h4>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={LABEL}>Up to target</label>
                      <PercentInput value={config.vul.target_rate} disabled={disabled} onChange={(v) => setSection("vul", { target_rate: v })} />
                    </div>
                    <div>
                      <label className={LABEL}>Excess</label>
                      <PercentInput value={config.vul.excess_rate} disabled={disabled} onChange={(v) => setSection("vul", { excess_rate: v })} />
                    </div>
                  </div>
                </section>
              </div>
            )}

            {licensing.advisory65 && (
              <section className="space-y-3 max-w-3xl">
                <h4 className="text-sm font-bold text-gray-900 dark:text-slate-100 flex items-center gap-1.5">
                  Advisory AUM Fee (annual, paid quarterly)
                  <InfoTooltip text="The account's balance picks one tier (cliff). A tier with a flat annual fee charges that amount; otherwise balance x rate. Each quarter pays a quarter of the annual fee, pro-rated by the days the account was active." />
                </h4>
                <TierTable
                  tiers={config.advisory_aum.fee_tiers}
                  onChange={(t) => setSection("advisory_aum", { fee_tiers: t })}
                  disabled={disabled}
                  withFlat
                  rateLabel="Annual fee"
                />
              </section>
            )}
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm p-6 space-y-4">
            <div>
              <h3 className="font-bold text-gray-900 dark:text-slate-100 flex items-center gap-1.5">
                Existing Books by Office
                <InfoTooltip text="Assets you already service that are NOT logged as IPS accounts in Centravity, so they're never counted twice. Each earns its annual rate in Estimated Revenue." />
              </h3>
              <p className="text-xs text-gray-600 dark:text-slate-400">Only books covered by a license that&apos;s on are counted.</p>
            </div>
            <div className="space-y-4">
              {(offices || []).map((o) => (
                <div key={o.id} className="p-4 rounded-xl border border-gray-200 dark:border-slate-800">
                  <h4 className="text-sm font-bold text-gray-900 dark:text-slate-100 mb-3">{o.name}</h4>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {BOOK_FIELDS.filter((f) => licensing[f.license]).map((f) => (
                      <div key={f.book} className="grid grid-cols-[1fr_6.5rem] gap-2">
                        <div>
                          <label className={LABEL}>{f.label}</label>
                          <FormattedNumberInput
                            value={books[o.id]?.[f.book]?.book ?? 0}
                            disabled={disabled}
                            onChange={(v) =>
                              setBooks((prev) => ({ ...prev, [o.id]: { ...prev[o.id], [f.book]: { ...prev[o.id][f.book], book: v === "" ? 0 : v } } }))
                            }
                            className={CONTROL}
                          />
                        </div>
                        <div>
                          <label className={LABEL}>Rate / yr</label>
                          <PercentInput
                            value={books[o.id]?.[f.book]?.ratePct ?? f.fallback * 100}
                            disabled={disabled}
                            onChange={(v) => setBooks((prev) => ({ ...prev, [o.id]: { ...prev[o.id], [f.book]: { ...prev[o.id][f.book], ratePct: v } } }))}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {canEdit && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="flex items-center gap-2 px-6 py-3 rounded-xl font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60"
          >
            {saving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />} Save IPS &amp; Securities Settings
          </button>
        </div>
      )}
    </div>
  );
}
