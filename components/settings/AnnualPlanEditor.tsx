"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { CalendarRange, Loader2, Save, Info, Rocket, CheckCircle2 } from "lucide-react";
import {
  ANNUAL_PLAN_SAVED_EVENT,
  EMPTY_PREMIUM_GOALS,
  calendarYearInTimeZone,
  getDefaultPlanYear,
  getPlanPushLock,
  getPlanYearOptions,
  officeToPlanSections,
  resolveOfficePlan,
  type AecTargets,
  type AnnualBusinessPlan,
  type AnnualProductionTargets,
  type CommissionAndBook,
  type LapseCancelRates,
  type PifBreakdown,
  type PremiumGoals,
} from "../../utils/annualPlan";
import { deployAnnualPlan, fetchAnnualPlans, fetchPriorYearCounts, saveAnnualPlan, syncSmartMathGoals } from "../../utils/annualPlanApi";
import {
  MIN_QUOTES_FOR_LIVE_RATIO,
  MIN_TOUCHES_FOR_LIVE_RATIO,
  sanitizeProductionDays,
  suggestTouchesForTarget,
  type PriorYearCounts,
} from "../../utils/goalMath";
import { consumeAnnualPlanYear, peekAnnualPlanYear, SETTINGS_SECTION_EVENT } from "../../utils/settingsDeepLink";
import FormattedNumberInput from "../ui/FormattedNumberInput";
import Aec2ConfigEditor from "../aec/Aec2ConfigEditor";
import { isAec2Configured, isAec2Year, normalizeAec2Config, validateAec2Config, type Aec2Config } from "../../utils/aec2Math";

// =============================================================================
// Settings -> Annual Plan: the editor for public.annual_business_plans - one plan per OFFICE per YEAR.
//
// Sections mirror the onboarding wizard / Settings -> Office Locations field-for-field (production targets,
// commission & book size, PIF + lapse/cancel, AEC), plus PIF gain targets, premium/revenue goals and each
// producer's Monthly App Target. Saving only writes the DRAFT row (is_deployed = false). "Push {year} Plan to
// Live Scoreboard" saves, then calls the deploy_annual_business_plan RPC, which atomically copies the plan
// onto the live producer targets + this office's live targets.
//
// Predictive suggestions: focusing/editing a producer's Monthly App Target fetches that producer's RAW
// previous-calendar-year counts ONCE (head-count queries, cached) and runs the target through
// utils/goalMath.ts's reverse funnel (Apps -> Quotes -> Touches) via suggestTouchesForTarget(); the same
// sample minimums (50 touches, 10 quotes) apply, falling back to the agency's ratios for thin histories.
// =============================================================================

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

type CountsEntry = { status: "loading" } | { status: "error" } | { status: "ready"; data: PriorYearCounts };

const AGENCY_KEY = "__agency__";
const PIF_LINES: { key: keyof PifBreakdown; label: string }[] = [
  { key: "auto", label: "Auto" },
  { key: "fire", label: "Fire" },
  { key: "life", label: "Life" },
];
const PREMIUM_LINES: { key: keyof PremiumGoals; label: string }[] = [
  { key: "auto", label: "Auto" },
  { key: "fire", label: "Fire" },
  { key: "life", label: "Life" },
  { key: "health", label: "Health" },
  { key: "commercial", label: "Commercial" },
];
const FOUR_LINES = [
  { key: "auto", label: "Auto" },
  { key: "fire", label: "Fire" },
  { key: "life", label: "Life" },
  { key: "health", label: "Health" },
] as const;

interface Draft {
  production: AnnualProductionTargets;
  commission: CommissionAndBook;
  lapse: LapseCancelRates;
  aec: AecTargets;
  /** Edited and saved only for plan_year >= AEC2_START_YEAR. */
  aecV2: Aec2Config;
  gains: PifBreakdown;
  premium: PremiumGoals;
  revenue: number;
  targets: Record<string, number>;
}
type InitialOrigin = "saved" | "cloned" | "legacy";
interface InitialDraft {
  draft: Draft;
  origin: InitialOrigin;
  sourceYear: number | null;
}

// What the form starts from for (office, year): that office's saved row; else a clone of its most recent earlier
// year (the same plan the app is silently falling back to); else the office's CURRENT live values.
function buildInitialDraft(plans: AnnualBusinessPlan[], year: number, office: any, producers: any[]): InitialDraft {
  const resolved = resolveOfficePlan(plans, String(office?.id), year);
  const live = officeToPlanSections(office);
  if (resolved.plan) {
    const p = resolved.plan;
    // Cloning a pre-2027 plan (no AEC 2.0 rows) into 2027+ starts from the office's live AEC 2.0 config instead.
    const aecV2 = normalizeAec2Config(isAec2Configured(p.aec_v2_config) ? p.aec_v2_config : live.aec_v2_config);
    return {
      draft: {
        production: { ...p.annual_production_targets },
        commission: { base_rates: { ...p.commission_and_book.base_rates }, book_size: { ...p.commission_and_book.book_size } },
        lapse: {
          prior_pif: { ...p.lapse_cancel_rates.prior_pif },
          last_month: { ...p.lapse_cancel_rates.last_month },
          ytd: { ...p.lapse_cancel_rates.ytd },
        },
        aec: {
          base_rate: p.aec_targets.base_rate,
          auto_gain: { ...p.aec_targets.auto_gain },
          fire_gain: { ...p.aec_targets.fire_gain },
          fs_comm: { ...p.aec_targets.fs_comm },
        },
        aecV2,
        gains: { ...p.gain_targets },
        premium: { ...p.premium_goals },
        revenue: p.revenue_goal,
        targets: { ...p.producer_targets },
      },
      origin: resolved.source === "exact" ? "saved" : "cloned",
      sourceYear: resolved.sourceYear,
    };
  }
  const targets: Record<string, number> = {};
  producers.forEach((m: any) => {
    if (num(m.monthly_target_bound) > 0) targets[m.id] = num(m.monthly_target_bound);
  });
  return {
    draft: {
      production: live.annual_production_targets,
      commission: live.commission_and_book,
      lapse: live.lapse_cancel_rates,
      aec: live.aec_targets,
      aecV2: live.aec_v2_config,
      gains: { auto: 0, fire: 0, life: 0 },
      premium: { ...EMPTY_PREMIUM_GOALS },
      revenue: 0,
      targets,
    },
    origin: "legacy",
    sourceYear: null,
  };
}

// Immutable deep-set along a key path (every leaf in a Draft is a number).
function setIn(o: any, path: string[], v: number): any {
  if (path.length === 0) return v;
  const [head, ...rest] = path;
  return { ...(o || {}), [head]: setIn(o?.[head], rest, v) };
}

const memberName = (m: any) => `${m.first_name || ""} ${m.last_name || ""}`.trim() || m.email || "Team member";

const labelCls = "block text-[11px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1.5";
const inputCls =
  "w-full p-2 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-lg text-sm font-bold text-gray-900 dark:text-slate-100";
const sectionTitleCls = "text-sm font-bold text-indigo-900 dark:text-indigo-300 mb-3 border-b border-indigo-100 dark:border-slate-700 pb-2";

function Field({
  id,
  label,
  value,
  onChange,
  money = false,
  decimal = false,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (v: number) => void;
  money?: boolean;
  decimal?: boolean;
}) {
  return (
    <div>
      <label htmlFor={id} className={labelCls}>
        {label}
      </label>
      {money ? (
        <FormattedNumberInput id={id} value={value || ""} onChange={(v) => onChange(v === "" ? 0 : Math.max(0, v))} placeholder="0" className={inputCls} />
      ) : (
        <input
          id={id}
          type="number"
          min={0}
          step={decimal ? "any" : 1}
          value={value || ""}
          placeholder="0"
          onChange={(e) => onChange(Math.max(0, num(e.target.value)))}
          className={inputCls}
        />
      )}
    </div>
  );
}

function PlanForm({
  agencyId,
  agencySettings,
  conversionMetricsData,
  office,
  soleOffice,
  producers,
  planYear,
  initial,
  existing,
  showToast,
  onSaved,
  onDeployed,
}: {
  agencyId: string;
  agencySettings: any;
  conversionMetricsData?: any;
  office: any;
  soleOffice: boolean;
  producers: any[];
  planYear: number;
  initial: InitialDraft;
  /** The persisted row for this (office, year), if any - drives the status chip; `initial` is only the mount-time seed. */
  existing: AnnualBusinessPlan | null;
  showToast: (msg: string, type?: "success" | "error") => void;
  onSaved: (plan: AnnualBusinessPlan) => void;
  onDeployed?: () => void;
}) {
  const priorYear = planYear - 1;
  const isAec2Plan = isAec2Year(planYear);
  const [d, setD] = useState<Draft>(initial.draft);
  const [busy, setBusy] = useState<"save" | "push" | null>(null);
  // Producers whose field the owner has focused/edited - only these get a suggestion (and trigger the query).
  const [activated, setActivated] = useState<Record<string, boolean>>({});
  const [counts, setCounts] = useState<Record<string, CountsEntry>>({});
  const requested = useRef<Set<string>>(new Set());

  const productionDays = sanitizeProductionDays(agencySettings?.production_days_per_week);
  const set = (path: string[], v: number) => setD((prev) => setIn(prev, path, v) as Draft);
  const pushLock = getPlanPushLock(planYear, calendarYearInTimeZone(agencySettings?.timezone));

  const loadCounts = (key: string, userId?: string) => {
    if (requested.current.has(key)) return;
    requested.current.add(key);
    setCounts((prev) => ({ ...prev, [key]: { status: "loading" } }));
    fetchPriorYearCounts(agencyId, priorYear, userId)
      .then((data) => setCounts((prev) => ({ ...prev, [key]: { status: "ready", data } })))
      .catch((err) => {
        console.error("[annualPlan] prior-year counts failed", err);
        setCounts((prev) => ({ ...prev, [key]: { status: "error" } }));
      });
  };

  const activate = (userId: string) => {
    setActivated((prev) => (prev[userId] ? prev : { ...prev, [userId]: true }));
    loadCounts(userId, userId);
    loadCounts(AGENCY_KEY); // the fallback sample - fetched once, shared by every row
  };

  const renderSuggestion = (userId: string) => {
    const target = num(d.targets[userId]);
    if (!activated[userId] || target <= 0) return null;
    const mine = counts[userId];
    const agency = counts[AGENCY_KEY];
    if (!mine || mine.status === "loading" || !agency || agency.status === "loading") {
      return (
        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-gray-400 dark:text-slate-400">
          <Loader2 size={12} className="animate-spin" aria-hidden /> Analyzing {priorYear} activity…
        </p>
      );
    }
    if (mine.status === "error") {
      return <p className="mt-1.5 text-xs text-red-500">Couldn&apos;t load {priorYear} history for this producer.</p>;
    }
    const s = suggestTouchesForTarget({
      monthlyAppTarget: target,
      producer: mine.data,
      // An agency-sample failure only costs the fallback tier; the suggestion still resolves via the baselines.
      agency: agency.status === "ready" ? agency.data : null,
      agencyCloseRatePct: agencySettings?.global_close_rate,
      productionDays,
    });
    const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;
    return (
      <div className="mt-1.5 text-xs">
        <p className="font-semibold text-blue-700 dark:text-blue-300">
          {s.usedAgencyBaseline
            ? `Not enough ${priorYear} history for this producer (needs ${MIN_TOUCHES_FOR_LIVE_RATIO}+ touches and ${MIN_QUOTES_FOR_LIVE_RATIO}+ quotes), so this uses agency baseline conversion rates: `
            : "Based on their historical conversion rates, "}
          this target requires approximately <span className="font-black">{s.dailyTouches}</span> daily touches.
        </p>
        <p className="mt-0.5 text-[11px] text-gray-400 dark:text-slate-400">
          {pct(s.quoteToApp.ratio)} quote-to-app ({s.quoteToApp.source}) · {pct(s.callToQuote.ratio)} touch-to-quote ({s.callToQuote.source}) · {s.weeklyTouches}/week · {productionDays}-day week
        </p>
      </div>
    );
  };

  // Persists the DRAFT and returns the saved row. baseline_pif is the mirror of lapse.prior_pif (the Cockpit reads it).
  const persist = async (): Promise<AnnualBusinessPlan> => {
    const producerTargets: Record<string, number> = {};
    Object.entries(d.targets).forEach(([id, v]) => {
      if (num(v) > 0 && producers.some((p: any) => p.id === id)) producerTargets[id] = num(v);
    });
    if (isAec2Plan) {
      const problem = validateAec2Config(d.aecV2);
      if (problem) throw new Error(problem);
    }
    const saved = await saveAnnualPlan({
      agencyId,
      officeId: String(office.id),
      planYear,
      baselinePif: { auto: d.lapse.prior_pif.auto, fire: d.lapse.prior_pif.fire, life: d.lapse.prior_pif.life },
      gainTargets: d.gains,
      producerTargets,
      premiumGoals: d.premium,
      revenueGoal: d.revenue,
      annualProductionTargets: d.production,
      commissionAndBook: d.commission,
      lapseCancelRates: d.lapse,
      aecTargets: d.aec,
      aecV2Config: isAec2Plan ? d.aecV2 : undefined,
    });
    onSaved(saved);
    return saved;
  };

  const handleSave = async () => {
    setBusy("save");
    try {
      await persist();
      window.dispatchEvent(new Event(ANNUAL_PLAN_SAVED_EVENT));
      showToast(`${planYear} plan saved for ${office.name || "this location"} (draft - not live yet).`, "success");
    } catch (err: any) {
      showToast(err?.message || "Couldn't save the annual plan.", "error");
    } finally {
      setBusy(null);
    }
  };

  const handlePush = async () => {
    if (pushLock.locked) return showToast(pushLock.error, "error");
    const ok = window.confirm(
      `Push the ${planYear} plan for ${office.name || "this location"} to the live scoreboard?\n\nThis overwrites the listed producers' Monthly App Targets and this location's live production, commission, PIF/lapse and AEC settings.`
    );
    if (!ok) return;
    setBusy("push");
    try {
      const saved = await persist(); // never deploy something the user can't see saved
      const res = await deployAnnualPlan(saved.id as string, saved.plan_year, { timeZone: agencySettings?.timezone });
      onSaved({ ...saved, is_deployed: true, deployed_at: new Date().toISOString() });
      window.dispatchEvent(new Event(ANNUAL_PLAN_SAVED_EVENT));
      // The deploy is already committed; a goal-sync failure is reported but doesn't un-push the plan.
      let syncNote = "";
      let syncFailed = false;
      try {
        const sync = await syncSmartMathGoals({
          producerIds: res.producer_ids ?? Object.keys(saved.producer_targets),
          agencySettings,
          memberStats: conversionMetricsData?.memberRates,
        });
        if (sync.updated > 0) syncNote = ` Daily/weekly goals recalculated for ${sync.updated} Smart Math producer${sync.updated === 1 ? "" : "s"}.`;
        if (sync.failures.length > 0) {
          syncFailed = true;
          syncNote = ` Couldn't recalculate daily/weekly goals for ${sync.failures.join("; ")} - re-save them in Team Management.`;
        }
      } catch (syncErr: any) {
        console.error("[annualPlan] Smart Math goal sync failed", syncErr);
        syncFailed = true;
        syncNote = ` Daily/weekly goals couldn't be recalculated (${syncErr?.message || "unknown error"}) - re-save them in Team Management.`;
      }
      onDeployed?.();
      showToast(
        `${planYear} plan is live: ${res.producers_updated} producer target${res.producers_updated === 1 ? "" : "s"} and ${office.name || "the location"}'s targets updated.${syncNote}`,
        syncFailed ? "error" : "success"
      );
    } catch (err: any) {
      showToast(err?.message || "Couldn't push the plan live.", "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="p-6 space-y-8">
      {existing ? (
        existing.is_deployed ? (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 dark:bg-emerald-500/10 dark:border-emerald-500/30 p-3 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
            <CheckCircle2 size={14} className="shrink-0" aria-hidden /> This plan is live on the scoreboard.
          </div>
        ) : (
          <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-500/10 dark:border-amber-500/30 p-3 text-xs text-amber-800 dark:text-amber-200">
            <Info size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span>Saved as a draft - these targets are <strong>not live</strong> until you push them to the scoreboard.</span>
          </div>
        )
      ) : initial.origin === "cloned" ? (
        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-500/10 dark:border-amber-500/30 p-3 text-xs text-amber-800 dark:text-amber-200">
          <Info size={14} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            No {planYear} plan has been saved for this location yet - the values below are cloned from {initial.sourceYear}, and that&apos;s what the
            Executive Cockpit is using right now. Adjust anything that&apos;s changed, then <strong>Save</strong> to create the {planYear} plan.
          </span>
        </div>
      ) : (
        <div className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 dark:bg-blue-500/10 dark:border-blue-500/30 p-3 text-xs text-blue-800 dark:text-blue-200">
          <Info size={14} className="mt-0.5 shrink-0" aria-hidden />
          <span>No annual plan saved for this location yet. Starting from its current live values and each producer&apos;s current Monthly App Target.</span>
        </div>
      )}

      {/* Annual Production Targets */}
      <div>
        <h4 className={sectionTitleCls}>Annual Production Targets</h4>
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-4">
          <Field id="ap-premium" label="Premium ($)" money value={d.production.premium} onChange={(v) => set(["production", "premium"], v)} />
          <Field id="ap-life" label="Life Apps" value={d.production.life_apps} onChange={(v) => set(["production", "life_apps"], v)} />
          <Field id="ap-auto" label="Auto Apps" value={d.production.auto_apps} onChange={(v) => set(["production", "auto_apps"], v)} />
          <Field id="ap-fire" label="Fire Apps" value={d.production.fire_apps} onChange={(v) => set(["production", "fire_apps"], v)} />
          <Field id="ap-comm" label="Commercial Apps" value={d.production.commercial_apps} onChange={(v) => set(["production", "commercial_apps"], v)} />
          <Field id="ap-health" label="Health Apps" value={d.production.health_apps} onChange={(v) => set(["production", "health_apps"], v)} />
        </div>
      </div>

      {/* Commission & Book */}
      <div>
        <h4 className={sectionTitleCls}>Base Compensation (%) &amp; Book Size ($)</h4>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {FOUR_LINES.map((l) => (
            <Field key={`br-${l.key}`} id={`br-${l.key}`} label={`${l.label} Base (%)`} decimal value={d.commission.base_rates[l.key]} onChange={(v) => set(["commission", "base_rates", l.key], v)} />
          ))}
          {FOUR_LINES.map((l) => (
            <Field key={`bs-${l.key}`} id={`bs-${l.key}`} label={`${l.label} Book ($)`} money value={d.commission.book_size[l.key]} onChange={(v) => set(["commission", "book_size", l.key], v)} />
          ))}
        </div>
      </div>

      {/* PIF + Lapse / Cancel */}
      <div>
        <h4 className={sectionTitleCls}>Prior Year PIF &amp; Lapse / Cancel Rates</h4>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {FOUR_LINES.map((l) => (
            <Field key={`pif-${l.key}`} id={`pif-${l.key}`} label={`Prior Year ${l.label} PIF`} value={d.lapse.prior_pif[l.key]} onChange={(v) => set(["lapse", "prior_pif", l.key], v)} />
          ))}
          <Field id="lm-auto" label="Auto Last Month (%)" decimal value={d.lapse.last_month.auto} onChange={(v) => set(["lapse", "last_month", "auto"], v)} />
          <Field id="lm-fire" label="Fire Last Month (%)" decimal value={d.lapse.last_month.fire} onChange={(v) => set(["lapse", "last_month", "fire"], v)} />
          <Field id="lm-life" label="Life Last Month (%)" decimal value={d.lapse.last_month.life} onChange={(v) => set(["lapse", "last_month", "life"], v)} />
          <div className="hidden sm:block" aria-hidden />
          <Field id="ytd-auto" label="YTD Auto (%)" decimal value={d.lapse.ytd.auto} onChange={(v) => set(["lapse", "ytd", "auto"], v)} />
          <Field id="ytd-fire" label="YTD Fire (%)" decimal value={d.lapse.ytd.fire} onChange={(v) => set(["lapse", "ytd", "fire"], v)} />
          <Field id="ytd-life" label="YTD Life (%)" decimal value={d.lapse.ytd.life} onChange={(v) => set(["lapse", "ytd", "life"], v)} />
          <Field id="ytd-global" label="YTD Global Rate (%)" decimal value={d.lapse.ytd.global} onChange={(v) => set(["lapse", "ytd", "global"], v)} />
        </div>
      </div>

      {/* AEC: AEC 2.0 for plan_year >= 2027, legacy 3-bucket limits before that */}
      {isAec2Plan ? (
      <div>
        <h4 className={sectionTitleCls}>Additional Earned Comp — AEC 2.0</h4>
        <Aec2ConfigEditor
          config={d.aecV2}
          onChange={(next) => setD((p) => ({ ...p, aecV2: next }))}
          baseRate={d.aec.base_rate}
          onBaseRateChange={(v) => set(["aec", "base_rate"], v)}
          carryoverYear={planYear}
          carryoverSource={{ agencyId, officeId: String(office.id), productLines: agencySettings?.custom_product_lines, soleOffice }}
        />
      </div>
      ) : (
      <div>
        <h4 className={sectionTitleCls}>Additional Earned Comp (AEC)</h4>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <Field id="aec-base" label="Base Rate (%)" decimal value={d.aec.base_rate} onChange={(v) => set(["aec", "base_rate"], v)} />
          <div className="hidden sm:block" aria-hidden />
          <div className="hidden sm:block" aria-hidden />
          <div className="hidden sm:block" aria-hidden />
          <Field id="aec-ag-min" label="Auto Gain Min" decimal value={d.aec.auto_gain.min} onChange={(v) => set(["aec", "auto_gain", "min"], v)} />
          <Field id="aec-ag-max" label="Auto Gain Max" decimal value={d.aec.auto_gain.max} onChange={(v) => set(["aec", "auto_gain", "max"], v)} />
          <Field id="aec-fg-min" label="Fire Gain Min" decimal value={d.aec.fire_gain.min} onChange={(v) => set(["aec", "fire_gain", "min"], v)} />
          <Field id="aec-fg-max" label="Fire Gain Max" decimal value={d.aec.fire_gain.max} onChange={(v) => set(["aec", "fire_gain", "max"], v)} />
          <Field id="aec-fs-min" label="FS Comm Min ($)" money value={d.aec.fs_comm.min} onChange={(v) => set(["aec", "fs_comm", "min"], v)} />
          <Field id="aec-fs-max" label="FS Comm Max ($)" money value={d.aec.fs_comm.max} onChange={(v) => set(["aec", "fs_comm", "max"], v)} />
        </div>
      </div>
      )}

      {/* PIF gain targets */}
      <div>
        <h4 className={sectionTitleCls}>PIF Gain Targets</h4>
        <p className="text-xs text-gray-500 dark:text-slate-400 -mt-1 mb-3">Net policies you want to add during {planYear}.</p>
        <div className="grid grid-cols-3 gap-4">
          {PIF_LINES.map((l) => (
            <Field key={`gain-${l.key}`} id={`gain-${l.key}`} label={l.label} value={d.gains[l.key]} onChange={(v) => set(["gains", l.key], v)} />
          ))}
        </div>
      </div>

      {/* Premium goals + revenue goal */}
      <div>
        <h4 className={sectionTitleCls}>Annual Premium Goals ($)</h4>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
          {PREMIUM_LINES.map((l) => (
            <Field key={`pg-${l.key}`} id={`pg-${l.key}`} label={l.label} money value={d.premium[l.key]} onChange={(v) => set(["premium", l.key], v)} />
          ))}
        </div>
      </div>
      <div>
        <h4 className={sectionTitleCls}>Total Agency Revenue Goal ($)</h4>
        <div className="max-w-xs">
          <Field id="revenue-goal" label={`Target revenue for ${planYear}`} money value={d.revenue} onChange={(v) => setD((p) => ({ ...p, revenue: v }))} />
        </div>
      </div>

      {/* Producer targets */}
      <div>
        <h4 className={sectionTitleCls}>Producer Monthly App Targets</h4>
        <p className="text-xs text-gray-500 dark:text-slate-400 -mt-1 mb-3">
          Bound apps per month for {planYear}. Enter a target to see what it takes, based on each producer&apos;s {priorYear} results.
        </p>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {producers.map((m: any) => (
            <div key={m.id} className="rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-4">
              <label htmlFor={`annual-target-${m.id}`} className="flex items-center justify-between gap-2 text-sm font-bold text-gray-900 dark:text-slate-100">
                <span className="truncate">{memberName(m)}</span>
                <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400 dark:text-slate-400">{m.role}</span>
              </label>
              <div className="mt-2 flex items-center gap-2">
                <input
                  id={`annual-target-${m.id}`}
                  type="number"
                  min={0}
                  placeholder="Monthly App Target"
                  value={d.targets[m.id] ?? ""}
                  onFocus={() => activate(m.id)}
                  onChange={(e) => {
                    const n = Math.max(0, num(e.target.value));
                    setD((prev) => {
                      const targets = { ...prev.targets };
                      if (e.target.value === "" || n === 0) delete targets[m.id];
                      else targets[m.id] = n;
                      return { ...prev, targets };
                    });
                    activate(m.id);
                  }}
                  className={inputCls}
                />
                <span className="shrink-0 text-xs font-semibold text-gray-400 dark:text-slate-400">apps / mo</span>
              </div>
              {renderSuggestion(m.id)}
            </div>
          ))}
          {producers.length === 0 && <p className="text-sm text-gray-400 dark:text-slate-400">No team members at this location yet.</p>}
        </div>
      </div>

      <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-3">
        <button
          type="button"
          onClick={handleSave}
          disabled={busy !== null}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-5 py-2.5 text-sm font-bold text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-800 disabled:opacity-60"
        >
          {busy === "save" ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} Save Draft
        </button>
        {pushLock.locked ? (
          <button
            type="button"
            disabled
            aria-describedby="plan-push-lock-help"
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-gray-200 dark:bg-slate-800 px-6 py-3 text-sm font-black text-gray-500 dark:text-slate-400 cursor-not-allowed"
          >
            {pushLock.buttonLabel}
          </button>
        ) : (
          <button
            type="button"
            onClick={handlePush}
            disabled={busy !== null}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-6 py-3 text-sm font-black text-white shadow-lg shadow-blue-600/20 hover:bg-blue-500 disabled:opacity-60"
          >
            {busy === "push" ? <Loader2 size={16} className="animate-spin" /> : <Rocket size={16} />} Push {planYear} Plan to Live Scoreboard
          </button>
        )}
      </div>
      {pushLock.locked && (
        <p id="plan-push-lock-help" className="-mt-5 text-xs text-gray-500 dark:text-slate-400 sm:text-right">
          {pushLock.helper}
        </p>
      )}
    </div>
  );
}

export default function AnnualPlanEditor({
  agencyId,
  agencySettings,
  offices,
  team,
  conversionMetricsData,
  showToast,
  onPlanDeployed,
}: {
  agencyId: string;
  agencySettings: any;
  /** Dashboard-page YTD conversion stats (memberRates) - the same input Team Management derives goals from. */
  conversionMetricsData?: any;
  offices: any[];
  team: any[];
  showToast: (msg: string, type?: "success" | "error") => void;
  /** Called after a successful Push to Live so the dashboard can re-fetch the offices/team it just changed. */
  onPlanDeployed?: () => void;
}) {
  const [plans, setPlans] = useState<AnnualBusinessPlan[] | null>(null);
  // A year hint from the reminder banner wins; otherwise Nov/Dec open on NEXT year (planning season) and every
  // other month on the current year.
  const [planYear, setPlanYear] = useState(() => peekAnnualPlanYear() ?? getDefaultPlanYear());
  const [officeId, setOfficeId] = useState<string>(() => String(offices?.[0]?.id ?? ""));

  useEffect(() => {
    consumeAnnualPlanYear(); // the initializer above only peeked; clear it now that it has been applied
    // Already-mounted case: the banner was clicked while this editor is on screen.
    const onRequest = () => {
      const y = consumeAnnualPlanYear();
      if (y) setPlanYear(y);
    };
    window.addEventListener(SETTINGS_SECTION_EVENT, onRequest);
    return () => window.removeEventListener(SETTINGS_SECTION_EVENT, onRequest);
  }, []);

  useEffect(() => {
    let mounted = true;
    fetchAnnualPlans(agencyId).then((p) => {
      if (mounted) setPlans(p);
    });
    return () => {
      mounted = false;
    };
  }, [agencyId]);

  // [last year, this year, next year] UNION every plan_year in the database for this agency.
  const years = useMemo(() => getPlanYearOptions((plans || []).map((p) => p.plan_year)), [plans]);

  const office = offices.find((o) => String(o.id) === officeId) || offices[0] || null;
  const producers = useMemo(
    () =>
      team.filter(
        (m: any) => m.role !== "bookkeeper" && (!office || !m.office_id || String(m.office_id) === String(office.id) || m.is_floater)
      ),
    [team, office]
  );

  const onSaved = (plan: AnnualBusinessPlan) =>
    setPlans((prev) => [...(prev || []).filter((p) => !(p.office_id === plan.office_id && p.plan_year === plan.plan_year)), plan]);

  const existing = office && plans ? plans.find((p) => p.office_id === String(office.id) && p.plan_year === planYear) || null : null;
  const initial = office && plans ? buildInitialDraft(plans, planYear, office, producers) : null;
  // Re-seed the form when the office or year changes (NOT on save - the draft in front of the user must survive it).
  const formKey = `${office?.id ?? "none"}:${planYear}`;

  const selectCls =
    "ml-1 rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm font-bold text-gray-900 dark:text-slate-100";

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden animate-in fade-in duration-200">
      <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 space-y-4">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-blue-100 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 rounded-lg"><CalendarRange size={20} /></div>
          <div>
            <h3 className="font-bold text-gray-900 dark:text-slate-100">Annual Business Plan</h3>
            <p className="text-xs text-gray-500 dark:text-slate-400">One plan per location per calendar year. Save drafts freely - nothing changes on the live scoreboard until you push it.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <label className="text-xs font-bold text-gray-500 dark:text-slate-400">
            Office / Location
            <select value={office ? String(office.id) : ""} onChange={(e) => setOfficeId(e.target.value)} className={selectCls}>
              {offices.map((o) => (
                <option key={o.id} value={String(o.id)}>
                  {o.name || "Unnamed location"}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-bold text-gray-500 dark:text-slate-400">
            Plan year
            <select value={planYear} onChange={(e) => setPlanYear(Number(e.target.value))} className={selectCls}>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {!office ? (
        <p className="p-10 text-center text-sm text-gray-400 dark:text-slate-400">Add a location under Settings → Office Locations before building an annual plan.</p>
      ) : !initial ? (
        <div className="p-10 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div>
      ) : (
        <PlanForm
          key={formKey}
          agencyId={agencyId}
          agencySettings={agencySettings}
          conversionMetricsData={conversionMetricsData}
          office={office}
          soleOffice={offices.length === 1}
          producers={producers}
          planYear={planYear}
          initial={initial}
          existing={existing}
          showToast={showToast}
          onSaved={onSaved}
          onDeployed={onPlanDeployed}
        />
      )}
    </div>
  );
}
