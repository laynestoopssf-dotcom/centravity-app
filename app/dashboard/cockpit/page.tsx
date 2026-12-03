"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useReactToPrint } from "react-to-print";
import {
  Loader2,
  AlertCircle,
  Crosshair,
  Rocket,
  ArrowLeft,
  TrendingUp,
  Sparkles,
  Wallet,
  Target,
  Sliders,
  Trophy,
  Zap,
  Gauge,
  Users,
  Compass,
  Printer,
} from "lucide-react";
import { supabase } from "../../../utils/supabase";
import { isOwnerLevelRole } from "../../../utils/roles";
import { isVariableUniversalLife, resolveParentLine } from "../../../utils/productLines";
import { monthIndex, type IpsData } from "../../../utils/ipsMath";
import {
  computeIpsRevenue,
  computeIpsRoamCredits,
  normalizeIpsCommissionConfig,
  resolveIpsLicensing,
  vulTotalsInMonths,
  type VulPolicyRow,
} from "../../../utils/ipsCommissionMath";
import { fetchIpsCommissionFeed, fetchVulPolicies } from "../../../utils/ipsPayrollApi";
import { resolveCommissionRates, getLifeRate, getHealthRate } from "../../../utils/commissionRates";
import { getWorkingDaysRemainingInYear } from "../../../utils/pacing";
import { sumOfficeBookSizes, totalBookPremiumOf } from "../../../utils/officeFields";
import { resolveOfficeRates, calculateEnterpriseRenewalRevenue, calculateNewBusinessRevenue } from "../../../utils/revenueEngine";
import InfoTooltip from "../../../components/ui/InfoTooltip";
import FormattedNumberInput from "../../../components/ui/FormattedNumberInput";
import { fetchAnnualPlans } from "../../../utils/annualPlanApi";
import { aggregateAnnualPlans, type AnnualBusinessPlan } from "../../../utils/annualPlan";
import { summarizeLifeCredits } from "../../../utils/lifeCreditsMath";
import { AEC2_EARNING_ROWS, buildOfficeAec2Scorecards, isAec2Year, normalizeAec2Config, type Aec2PolicyRow, type IpsOfficeTotals } from "../../../utils/aec2Math";
import { fetchDashboardPolicies, fetchIpsOfficeTotals, fetchLifeCreditPolicies } from "../../../utils/aec2Api";
import Aec2PacingScorecard from "../../../components/aec/Aec2PacingScorecard";
import { memberYtdBaseline, sumYtdBaselines } from "../../../utils/ytdBaseline";

// =============================================================================
// Protected route: /dashboard/cockpit — the "Executive Cockpit" What-If Engine.
// -----------------------------------------------------------------------------
// A predictive modeling tool for the agency owner to run reverse-math on their
// goals, driven entirely by the agency's real historical YTD performance:
//   1. VC Tier Sniper       — reverse-math on the SAME Auto/Fire Gain + FS
//                             Commission points formula the Revenue & VC tab
//                             actually uses (calcPoints/vc_min_*/vc_max_* —
//                             see app/dashboard/page.tsx's calculateRev). VC
//                             is a 0–3.0 decimal, never a flat premium tier.
//   2. Cash Flow Architect  — a revenue target auto-distributed across New
//                             Auto/Fire/Life/Health premium sliders using the
//                             agency's own historical product mix, using the
//                             same carrier-accurate commission_rates engine
//                             as the rest of the app for Life/Health (never
//                             touches VC).
//   3. Translation Layer    — each slider's premium converted to required
//                             bound apps via the agency's own historical
//                             average premium/app per line.
//   4. Activity Pacing      — required apps reverse-engineered into required
//                             quotes (via Settings → Conversion Metrics close
//                             rates) and a daily target, both agency-wide and
//                             per producer (weighted by each producer's
//                             historical share of that line's production).
// Self-contained page (own light data fetch + own condensed math), mirroring
// app/dashboard/reveal/page.tsx's pattern.
// =============================================================================

const DEFAULT_PRODUCT_LINES = [
  { name: "Auto", parent: "Auto" },
  { name: "Fire", parent: "Fire" },
  { name: "Commercial", parent: "Commercial" },
  { name: "Life", parent: "Life" },
  { name: "Health", parent: "Health" },
];

type LoadState = "checking" | "loading" | "ready" | "error";
type LineKey = "auto" | "fire" | "life" | "health";
const LINE_KEYS: LineKey[] = ["auto", "fire", "life", "health"];
const LINE_LABELS: Record<LineKey, string> = { auto: "Auto", fire: "Fire", life: "Life", health: "Health" };

const num = (v: unknown, fallback = 0): number => {
  if (v === null || v === undefined || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const money = (n: number): string => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v).toLocaleString() : "0";
};

// calcPoints/inversePoints mirror app/dashboard/page.tsx's revenueOverviewData
// calcPoints exactly — the real formula behind current_vc_rate's scorecard.
const calcPoints = (actual: number, min: number, max: number, maxPct: number): number => {
  if (actual <= min) return 0;
  if (actual >= max) return maxPct;
  if (max === min) return 0;
  return ((actual - min) / (max - min)) * maxPct;
};

// Inverse of calcPoints: given a target point value, what raw "actual" value
// (apps or $) produces it.
const actualForPoints = (points: number, min: number, max: number, maxPct: number): number => {
  if (maxPct === 0) return min;
  const clamped = Math.max(0, Math.min(maxPct, points));
  return min + (clamped / maxPct) * (max - min);
};

// Water-fills a point gap across auto/fire/fs proportional to `weights` (the agency's real
// YTD point-earning velocity), capping each bucket at its remaining `caps` (headroom) and
// redistributing any overflow to the still-open buckets — so the suggested path is both
// tailored to how the agency actually earns points AND still respects each bucket's max.
const waterFillAllocate = (
  gap: number,
  weights: { auto: number; fire: number; fs: number },
  caps: { auto: number; fire: number; fs: number }
): { auto: number; fire: number; fs: number } => {
  const keys: Array<"auto" | "fire" | "fs"> = ["auto", "fire", "fs"];
  const alloc = { auto: 0, fire: 0, fs: 0 };
  let remaining = gap;
  let active = new Set(keys.filter((k) => caps[k] > 1e-9));
  // If every open bucket has zero weight (shouldn't normally happen — velocityWeights always
  // sums to 1 — but guard anyway), fall back to an even split so the gap still gets allocated.
  if (active.size > 0 && [...active].every((k) => weights[k] <= 0)) {
    active.forEach((k) => (weights = { ...weights, [k]: 1 }));
  }

  for (let iter = 0; iter < keys.length && remaining > 1e-9 && active.size > 0; iter++) {
    const totalWeight = [...active].reduce((s, k) => s + weights[k], 0);
    if (totalWeight <= 0) break;
    let anyOverflow = false;
    for (const k of Array.from(active)) {
      const proposed = remaining * (weights[k] / totalWeight);
      const room = caps[k] - alloc[k];
      if (proposed >= room - 1e-9) {
        alloc[k] += room;
        remaining -= room;
        active.delete(k);
        anyOverflow = true;
      }
    }
    if (!anyOverflow) {
      const finalTotalWeight = [...active].reduce((s, k) => s + weights[k], 0);
      active.forEach((k) => {
        alloc[k] += remaining * (weights[k] / finalTotalWeight);
      });
      remaining = 0;
    }
  }

  return alloc;
};

interface LineTotals {
  apps: number;
  premium: number;
}
type LineTotalsMap = Record<LineKey, LineTotals>;
const emptyLineTotals = (): LineTotalsMap => ({
  auto: { apps: 0, premium: 0 },
  fire: { apps: 0, premium: 0 },
  life: { apps: 0, premium: 0 },
  health: { apps: 0, premium: 0 },
});

// Module-scope (not component state) so it survives unmount/remount of CockpitPage itself —
// unlike every other tab in app/dashboard/page.tsx (a client-side state swap that never
// unmounts), /dashboard/cockpit is a real Next.js route: navigating here from the sidebar
// unmounts whatever was on screen and mounts this component fresh, which previously meant
// PAYING THE FULL FETCH ROUND-TRIP EVERY SINGLE TIME the owner toggled into it, even for the
// 2nd/3rd/10th visit in the same session. Stale-while-revalidate fixes that: on mount, if
// there's a cached snapshot for this agency, it paints INSTANTLY from that (no spinner) while
// a real fetch quietly runs in the background and swaps in fresh numbers a moment later -
// same pattern as SWR/react-query, hand-rolled here rather than pulling in a new dependency
// for one page. Cleared on a real page reload (module state), so it can never go stale across
// browser sessions or leak between different signed-in agencies within the same tab (guarded
// by the `agencyId` match check below regardless).
interface CockpitCacheEntry {
  agencyId: string;
  agencySettings: any;
  offices: any[];
  team: any[];
  policies: any[];
  activities: any[];
  annualPlans: AnnualBusinessPlan[];
  lifeCreditPolicies: Aec2PolicyRow[];
  ipsTotals: Record<string, IpsOfficeTotals>;
  ipsData: IpsData;
  vulPolicies: VulPolicyRow[];
}
let cockpitCache: CockpitCacheEntry | null = null;
const EMPTY_IPS: IpsData = { accounts: [], deposits: [], schedules: [] };

export default function CockpitPage() {
  const router = useRouter();
  const [status, setStatus] = useState<LoadState>("checking");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [agencySettings, setAgencySettings] = useState<any>(null);
  const [offices, setOffices] = useState<any[]>([]);
  const [team, setTeam] = useState<any[]>([]);
  const [policies, setPolicies] = useState<any[]>([]);
  const [activities, setActivities] = useState<any[]>([]);
  // annual_business_plans rows for this agency (all years). The model below picks the row whose
  // plan_year matches the viewed year via resolveAnnualPlan(); see utils/annualPlan.ts.
  const [annualPlans, setAnnualPlans] = useState<AnnualBusinessPlan[]>([]);
  const [lifeCreditPolicies, setLifeCreditPolicies] = useState<Aec2PolicyRow[]>([]);
  const [ipsTotals, setIpsTotals] = useState<Record<string, IpsOfficeTotals>>({});
  const [ipsData, setIpsData] = useState<IpsData>(EMPTY_IPS);
  const [vulPolicies, setVulPolicies] = useState<VulPolicyRow[]>([]);

  // --- Card 1: VC Tier Sniper ---
  const [targetVcInput, setTargetVcInput] = useState<string>("");

  // --- Card 2: Cash Flow Architect ---
  const [targetRevenueInput, setTargetRevenueInput] = useState<string>("");
  const [sliders, setSliders] = useState<Record<LineKey, number>>({ auto: 0, fire: 0, life: 0, health: 0 });
  const hasAutoDistributedOnce = useRef(false);

  // Export to PDF — mirrors ReportsTab's pattern: a dedicated print-only, light-background
  // template (see below, right before the closing </div>) rather than trying to force the
  // dark cockpit UI itself through @media print, so the sliders/buttons/nav chrome fall away
  // and the math/tiers/tables render as clean black-on-white on a standard PDF page.
  const printRef = useRef<HTMLDivElement>(null);
  const handlePrint = useReactToPrint({
    contentRef: printRef,
    documentTitle: `${agencySettings?.name || "Agency"} What-If Engine Report`,
  });

  useEffect(() => {
    let mounted = true;

    const load = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!mounted) return;

      if (!session?.user?.id) {
        router.replace("/");
        return;
      }

      setStatus("loading");

      const { data: prof, error: profErr } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", session.user.id)
        .maybeSingle();

      if (!mounted) return;

      if (profErr || !prof?.agency_id) {
        console.error("[Cockpit] profile/agency lookup failed", profErr);
        setErrorMsg("We couldn't load your agency data.");
        setStatus("error");
        return;
      }

      // SECURITY: the sidebar only ever links here for canManageSettings (owner-level)
      // users (see DashboardSidebar.tsx), but that's nav-visibility only - nothing
      // previously stopped a Producer/Service account from typing /dashboard/cockpit
      // into the address bar directly and loading it anyway, Roam & Milestone
      // Qualifier / AEC Tier Sniper / agency financials included. Bounced back to the
      // regular dashboard before any agency-wide data fetch below even starts, same
      // "not signed in" redirect pattern as the auth check above.
      if (!isOwnerLevelRole(prof.role)) {
        router.replace("/dashboard");
        return;
      }

      const agencyId = prof.agency_id as string;

      // STALE-WHILE-REVALIDATE: paint instantly from the last fetch for this agency (if any) —
      // see the cockpitCache comment above — instead of showing the "Booting up the Cockpit…"
      // spinner again on every single toggle into this route. A fresh fetch below still always
      // runs regardless, so the numbers on screen are never more than one round-trip stale.
      const cached = cockpitCache && cockpitCache.agencyId === agencyId ? cockpitCache : null;
      if (cached) {
        setAgencySettings(cached.agencySettings);
        setOffices(cached.offices);
        setTeam(cached.team);
        setPolicies(cached.policies);
        setActivities(cached.activities);
        setAnnualPlans(cached.annualPlans);
        setLifeCreditPolicies(cached.lifeCreditPolicies);
        setIpsTotals(cached.ipsTotals);
        setIpsData(cached.ipsData);
        setVulPolicies(cached.vulPolicies);
        setStatus("ready");
      } else {
        setStatus("loading");
      }

      // All 5 queries only ever need `agencyId` (known the instant the profile above resolves)
      // — there's no real data dependency between the agency/offices/team batch and the
      // policies/activities batch, so splitting them into two sequential Promise.all rounds (as
      // this used to) cost a whole extra network round-trip for nothing. One flat Promise.all
      // fires all 5 at once.
      const currentYear = new Date().getFullYear();
      const startOfYear = new Date(currentYear, 0, 1).toISOString();
      const [agencyRes, officesRes, teamRes, policiesRes, activitiesRes, annualPlansRes, lifeCreditRes, ipsRes] = await Promise.all([
        supabase.from("agencies").select("*").eq("id", agencyId).maybeSingle(),
        supabase.from("offices").select("*").eq("agency_id", agencyId),
        supabase.from("profiles").select("*").eq("agency_id", agencyId).eq("is_archived", false),
        fetchDashboardPolicies(agencyId, startOfYear),
        // Fuels the Activity Pacing Engine's live-calculated close rate (Logged Quotes vs.
        // Bound Apps) for producers with no Settings override — see the producerBreakdown
        // 3-tier fallback below.
        supabase
          .from("activities")
          .select("user_id, activity_type, logged_at")
          .eq("agency_id", agencyId)
          .in("activity_type", ["quote", "complex_res"])
          .gte("logged_at", startOfYear)
          .limit(20000),
        // Never rejects: a missing table / failed read resolves to [] so the cockpit just keeps its legacy values.
        fetchAnnualPlans(agencyId),
        // Never reject: no issued rows / no IPS totals just leaves those rows at 0.
        fetchLifeCreditPolicies(agencyId, currentYear),
        isAec2Year(currentYear) ? fetchIpsOfficeTotals(currentYear) : Promise.resolve({} as Record<string, IpsOfficeTotals>),
      ]);

      if (!mounted) return;

      // A failed BACKGROUND revalidation (cached !== null) shouldn't yank away data the user is
      // already looking at and dump them on the full-screen error state — only a first-ever
      // load (nothing cached yet) with no fallback to show does that.
      if (agencyRes.error) console.error("[Cockpit] agency lookup failed", agencyRes.error);
      if (officesRes.error) console.error("[Cockpit] offices lookup failed", officesRes.error);
      if (teamRes.error) console.error("[Cockpit] team lookup failed", teamRes.error);
      if (policiesRes.error) console.error("[Cockpit] policies lookup failed", policiesRes.error);
      if (activitiesRes.error) console.error("[Cockpit] activities lookup failed", activitiesRes.error);

      if (!cached) {
        if (agencyRes.error) {
          setErrorMsg("We couldn't load your agency settings.");
          setStatus("error");
          return;
        }
        if (officesRes.error) {
          setErrorMsg("We couldn't load your office locations.");
          setStatus("error");
          return;
        }
        if (teamRes.error) {
          setErrorMsg("We couldn't load your team roster.");
          setStatus("error");
          return;
        }
        if (policiesRes.error) {
          setErrorMsg("We couldn't load your production data.");
          setStatus("error");
          return;
        }
        if (activitiesRes.error) {
          setErrorMsg("We couldn't load your activity data.");
          setStatus("error");
          return;
        }
      } else if (agencyRes.error || officesRes.error || teamRes.error || policiesRes.error || activitiesRes.error) {
        // Already showing the cached snapshot from earlier in this function — just leave it up
        // and quietly skip the refresh below rather than overwriting good data with partial
        // nulls from a half-failed revalidation.
        return;
      }

      // IPS & Securities: only fetched when licensed; both reads degrade to empty.
      const ipsLicense = resolveIpsLicensing(agencyRes.data);
      const [ipsFeed, vulRows] = await Promise.all([
        ipsLicense.productionUnlocked ? fetchIpsCommissionFeed() : Promise.resolve(EMPTY_IPS),
        ipsLicense.vulSplit ? fetchVulPolicies(agencyId, currentYear) : Promise.resolve<VulPolicyRow[]>([]),
      ]);
      if (!mounted) return;

      const fresh: CockpitCacheEntry = {
        agencyId,
        agencySettings: agencyRes.data || null,
        offices: officesRes.data || [],
        team: teamRes.data || [],
        policies: (policiesRes.data as any[]) || [],
        activities: activitiesRes.data || [],
        annualPlans: annualPlansRes,
        lifeCreditPolicies: lifeCreditRes,
        ipsTotals: ipsRes,
        ipsData: ipsFeed,
        vulPolicies: vulRows,
      };
      setAgencySettings(fresh.agencySettings);
      setOffices(fresh.offices);
      setTeam(fresh.team);
      setPolicies(fresh.policies);
      setActivities(fresh.activities);
      setAnnualPlans(fresh.annualPlans);
      setLifeCreditPolicies(fresh.lifeCreditPolicies);
      setIpsTotals(fresh.ipsTotals);
      setIpsData(fresh.ipsData);
      setVulPolicies(fresh.vulPolicies);
      setStatus("ready");
      cockpitCache = fresh;
    };

    load().catch((err) => {
      console.error("[Cockpit] unexpected error loading agency data", err);
      if (mounted) {
        setErrorMsg("Something went wrong loading the Cockpit.");
        setStatus("error");
      }
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, sess) => {
      if (event === "SIGNED_OUT" || !sess) router.replace("/");
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [router]);

  const model = useMemo(() => {
    if (status !== "ready") return null;

    const linesDict = agencySettings?.custom_product_lines || DEFAULT_PRODUCT_LINES;
    const getParentLine = (line: string) => resolveParentLine(line, linesDict);
    const commissionRates = resolveCommissionRates(agencySettings?.commission_rates);
    const today = new Date();
    const currentYear = today.getFullYear();
    const globalCloseRate = num(agencySettings?.global_close_rate, 20);
    const productionDaysPerWeek = num(agencySettings?.production_days_per_week, 5);
    const ipsLicensing = resolveIpsLicensing(agencySettings);
    const ipsConfig = normalizeIpsCommissionConfig(agencySettings?.ips_commission_config);
    // VUL earns the target/excess split (vulRev below) instead of the base Life rate when the variable license is on.
    let vulPremYtd = 0;

    // --- 1. Per-member, per-line YTD totals (baseline + real production) ---
    // This is the foundation for: historical product mix (Tweak 2), avg
    // premium/app (Tweak 3), and per-producer pacing shares (Tweak 4).
    const memberTotals = new Map<string, LineTotalsMap>();
    team.forEach((m: any) => {
      const t = emptyLineTotals();
      const b = memberYtdBaseline(m, currentYear);
      t.auto.apps += b.autoApps;
      t.auto.premium += b.autoPremium;
      t.fire.apps += b.fireApps;
      t.fire.premium += b.firePremium;
      t.life.apps += b.lifeApps;
      t.life.premium += b.lifePremium;
      t.health.apps += b.healthApps;
      t.health.premium += b.healthPremium;
      memberTotals.set(m.id, t);
    });

    // Commercial has no `starting_ytd_*` baseline (the onboarding wizard never
    // collected one) and isn't part of the Tweak 2/3 mix/sliders — tracked
    // separately here only so "Projected Annual Revenue" stays complete.
    let nbCommPrem = 0;
    policies.forEach((pol: any) => {
      // bound_at (stamped once, the moment status first becomes 'bound') - not raw logged_at,
      // which stays at quote time for an existing quote converted to bound later, and gets
      // re-stamped to "now" on a later bound -> issued transition - is what decides which year
      // this bound/issued app counts toward. Same fix/note as the Scoreboard's boundDate calc in
      // app/dashboard/page.tsx (fetchDashboardData).
      const logDate = new Date(pol.bound_at || pol.written_at || pol.logged_at);
      if (logDate.getFullYear() !== currentYear) return;
      if (!(pol.status === "bound" || pol.status === "issued")) return;
      const parentLine = getParentLine(pol.product_line);
      if (parentLine === "Commercial") {
        nbCommPrem += num(pol.premium_amount);
        return;
      }
      const key: LineKey | null = parentLine === "Auto" ? "auto" : parentLine === "Fire" ? "fire" : parentLine === "Life" ? "life" : parentLine === "Health" ? "health" : null;
      if (!key) return;
      const prem = num(pol.premium_amount);
      if (key === "life" && ipsLicensing.vulSplit && isVariableUniversalLife(pol.product_line || "")) vulPremYtd += prem;
      let t = memberTotals.get(pol.user_id);
      if (!t) {
        t = emptyLineTotals();
        memberTotals.set(pol.user_id, t);
      }
      t[key].apps += 1;
      t[key].premium += prem;
    });

    // Agency-wide totals across all members (baseline + production).
    const agencyTotals = emptyLineTotals();
    memberTotals.forEach((t) => {
      LINE_KEYS.forEach((k) => {
        agencyTotals[k].apps += t[k].apps;
        agencyTotals[k].premium += t[k].premium;
      });
    });

    // Per-producer YTD logged quotes (activity_type 'quote'/'complex_res') — tier 2 of the
    // Activity Pacing Engine's close-rate fallback chain (Settings override → live YTD rate →
    // agency global_close_rate).
    const memberQuoteCounts = new Map<string, number>();
    activities.forEach((act: any) => {
      const logDate = new Date(act.logged_at);
      if (logDate.getFullYear() !== currentYear) return;
      memberQuoteCounts.set(act.user_id, (memberQuoteCounts.get(act.user_id) || 0) + 1);
    });

    // Average premium/app per line — the "Translation Layer" (Tweak 3).
    const avgPremiumPerApp: Record<LineKey, number | null> = {
      auto: agencyTotals.auto.apps > 0 ? agencyTotals.auto.premium / agencyTotals.auto.apps : null,
      fire: agencyTotals.fire.apps > 0 ? agencyTotals.fire.premium / agencyTotals.fire.apps : null,
      life: agencyTotals.life.apps > 0 ? agencyTotals.life.premium / agencyTotals.life.apps : null,
      health: agencyTotals.health.apps > 0 ? agencyTotals.health.premium / agencyTotals.health.apps : null,
    };

    // Historical product mix (Tweak 2's Auto-Distribution) — each line's
    // share of combined Auto+Fire+Life+Health YTD premium. Falls back to an
    // even split if there's no premium history yet (brand-new agency).
    const mixTotalPremium = agencyTotals.auto.premium + agencyTotals.fire.premium + agencyTotals.life.premium + agencyTotals.health.premium;
    const historicalMix: Record<LineKey, number> =
      mixTotalPremium > 0
        ? {
            auto: agencyTotals.auto.premium / mixTotalPremium,
            fire: agencyTotals.fire.premium / mixTotalPremium,
            life: agencyTotals.life.premium / mixTotalPremium,
            health: agencyTotals.health.premium / mixTotalPremium,
          }
        : { auto: 0.25, fire: 0.25, life: 0.25, health: 0.25 };

    // --- 2. Net Auto/Fire apps (post-lapse) — feeds the REAL VC formula ---
    const startOfYear = new Date(currentYear, 0, 1);
    const daysPassed = Math.max(1, Math.floor((today.getTime() - startOfYear.getTime()) / (1000 * 60 * 60 * 24)));
    const daysInYear = 365;
    const ytdTimeFraction = daysPassed / daysInYear;

    const avgLapseAuto = offices.length
      ? offices.reduce((s: number, o: any) => s + num(o.ytd_lapse_cancel_auto, num(agencySettings?.ytd_lapse_cancel_auto)), 0) / offices.length
      : num(agencySettings?.ytd_lapse_cancel_auto);
    const avgLapseFire = offices.length
      ? offices.reduce((s: number, o: any) => s + num(o.ytd_lapse_cancel_fire, num(agencySettings?.ytd_lapse_cancel_fire)), 0) / offices.length
      : num(agencySettings?.ytd_lapse_cancel_fire);
    // Baseline PIF comes strictly from the annual_business_plans row for the year being viewed (or, until
    // that year's plan is finalized, the most recent earlier year's - see resolveAnnualPlan). With no plan
    // at all, the legacy per-office prior_pif_* values still apply.
    // Multi-location: each office resolves its OWN plan (exact year, else its latest earlier year, else its
    // legacy prior_pif_*) and the Enterprise-wide total is the sum - see aggregateAnnualPlans().
    const annualPlan = aggregateAnnualPlans(annualPlans, offices, currentYear);
    const priorPifAuto = annualPlan.baseline_pif.auto;
    const priorPifFire = annualPlan.baseline_pif.fire;
    const lostAuto = priorPifAuto * (avgLapseAuto / 100) * ytdTimeFraction;
    const lostFire = priorPifFire * (avgLapseFire / 100) * ytdTimeFraction;
    const netAutoApps = Math.round(agencyTotals.auto.apps - lostAuto);
    const netFireApps = Math.round(agencyTotals.fire.apps - lostFire);

    // --- 3. The REAL VC points formula (Auto Gain + Fire Gain + FS Comm) ---
    // Exactly mirrors app/dashboard/page.tsx revenueOverviewData.calculateRev.
    // IMPORTANT: vc_min_*/vc_max_*/current_vc_rate/base_comm_* are per-office settings —
    // Settings → Office Locations writes them onto `offices`, never onto `agencies`. Reading
    // straight off agencySettings (as this used to) meant these were almost always undefined
    // or a stale onboarding-time snapshot, producing wildly wrong VC gain % and a Projected
    // Revenue that could never match the Revenue & VC dashboard. Fall back to the primary
    // office's live values first, exactly like Reveal's identical primaryOffice convention.
    const primaryOffice = offices[0] || null;
    const vcMinAuto = num(primaryOffice?.vc_min_auto_gain, num(agencySettings?.vc_min_auto_gain, 0));
    const vcMaxAuto = num(primaryOffice?.vc_max_auto_gain, num(agencySettings?.vc_max_auto_gain, 100));
    const vcMinFire = num(primaryOffice?.vc_min_fire_gain, num(agencySettings?.vc_min_fire_gain, 0));
    const vcMaxFire = num(primaryOffice?.vc_max_fire_gain, num(agencySettings?.vc_max_fire_gain, 100));
    const vcMinFs = num(primaryOffice?.vc_min_fs_comm, num(agencySettings?.vc_min_fs_comm, 0));
    const vcMaxFs = num(primaryOffice?.vc_max_fs_comm, num(agencySettings?.vc_max_fs_comm, 10000));

    const bLifeAgency = num(primaryOffice?.base_comm_life, num(agencySettings?.base_comm_life, 20)) / 100;
    const bHealthAgency = num(primaryOffice?.base_comm_health, num(agencySettings?.base_comm_health, 20)) / 100;
    const ytdFsComm = agencyTotals.life.premium * bLifeAgency + agencyTotals.health.premium * bHealthAgency;

    const autoVcPts = calcPoints(netAutoApps, vcMinAuto, vcMaxAuto, 1.0);
    const fireVcPts = calcPoints(netFireApps, vcMinFire, vcMaxFire, 1.0);
    const fsVcPts = calcPoints(ytdFsComm, vcMinFs, vcMaxFs, 2.0);
    const currentVcTotal = Math.min(3.0, autoVcPts + fireVcPts + fsVcPts);

    // Tailored blended pathing: weight the VC Tier Sniper's suggested path by how the agency
    // has ACTUALLY been earning points YTD (Auto/Fire/FS Comm ratio), not an even/headroom-only
    // split — an agency that earns points primarily via P&C gain should see the gap pushed
    // toward more Auto/Fire apps, not an unrealistic FS commission ask. Falls back to an even
    // split only for a brand-new agency with zero points earned yet.
    const totalPtsSoFar = autoVcPts + fireVcPts + fsVcPts;
    const velocityWeights =
      totalPtsSoFar > 0
        ? { auto: autoVcPts / totalPtsSoFar, fire: fireVcPts / totalPtsSoFar, fs: fsVcPts / totalPtsSoFar }
        : { auto: 1 / 3, fire: 1 / 3, fs: 1 / 3 };

    // --- 4. Projected annual revenue (for the Cash Flow Architect) — delegates to the
    // same shared formula the main dashboard and Reveal use (utils/revenueEngine.ts /
    // officeFields.ts), so this can never silently drift from those pages' math.
    const bookSizeSummed = sumOfficeBookSizes(offices);
    const bookSize = {
      auto: bookSizeSummed.book_size_auto,
      fire: bookSizeSummed.book_size_fire,
      commercial: bookSizeSummed.book_size_commercial,
      life: bookSizeSummed.book_size_life,
      health: bookSizeSummed.book_size_health,
    };

    // Cockpit is always Enterprise-wide, but current_vc_rate/base_comm_auto/base_comm_fire
    // are per-office settings — pass primaryOffice (not null) so resolveOfficeRates() picks
    // up the live, actually-edited values instead of degrading straight to the stale/unset
    // agency-wide columns. Same primaryOffice convention as Reveal, so both baselines match.
    const { vcRate: vcRateDecimal, bAuto: bAutoAgency, bFire: bFireAgency } = resolveOfficeRates(primaryOffice, agencySettings);
    const vcRateAgency = vcRateDecimal * 100;

    const { totalRenRev, pncRenRev, lifeHealthRenRev } = calculateEnterpriseRenewalRevenue(offices, agencySettings, commissionRates, ytdTimeFraction);

    const { totalNbRev, pncNbRev, lifeHealthNbRev } = calculateNewBusinessRevenue(
      {
        autoPremium: agencyTotals.auto.premium,
        firePremium: agencyTotals.fire.premium,
        commercialPremium: nbCommPrem,
        lifePremium: Math.max(0, agencyTotals.life.premium - vulPremYtd),
        healthPremium: agencyTotals.health.premium,
      },
      primaryOffice,
      agencySettings,
      commissionRates
    );
    // IPS & Securities (all zero when unlicensed): YTD upfront, YTD trails/advisory on new accounts and the annual
    // existing-book revenue. VUL: gross target/excess commission collected YTD.
    const ips = computeIpsRevenue({ data: ipsData, config: ipsConfig, licensing: ipsLicensing, offices, year: currentYear, asOf: today });
    const vulRev = ipsLicensing.vulSplit
      ? vulTotalsInMonths(vulPolicies, ipsConfig.vul, monthIndex(currentYear, 1), monthIndex(currentYear, today.getMonth() + 1)).commission
      : 0;
    const ipsUpfrontRev = ips.upfront;
    const ipsOngoingRev = ips.ongoing + ips.existingBook.total;
    const ipsRoam = computeIpsRoamCredits(ipsData, ipsLicensing, currentYear, today);
    const projectedAnnualRevenue = totalNbRev + totalRenRev + vulRev + ipsUpfrontRev + ipsOngoingRev;

    // Slider reverse-math rates — Life/Health use the carrier table's
    // new-business rate (never VC); Auto/Fire use base + current VC rate.
    const sliderRates: Record<LineKey, number> = {
      auto: bAutoAgency + vcRateDecimal,
      fire: bFireAgency + vcRateDecimal,
      life: getLifeRate(commissionRates, "new_business"),
      health: getHealthRate(commissionRates, "new_business"),
    };

    // --- 5. Roam & Milestone Qualifier baseline — mirrors app/dashboard/page.tsx's
    // calculateStats() roam-credit logic exactly (same proration rules for monthly-pay
    // policies, same issued-vs-bound/quoted split), so the Cockpit's qualification tier and
    // "real" pipeline numbers can never drift from what the YTD Projections tab shows. The
    // What-If layer (Cash Flow Architect sliders) is blended in below, outside this useMemo,
    // since it needs to react instantly as the user drags a slider.
    let issuedHealthCred = 0;
    let pendingHealthCred = 0;
    policies.forEach((pol) => {
      // Same bound_at fallback as the Commercial-premium loop above - quoted rows have no
      // bound_at yet, so this naturally falls back to written_at (their quote date).
      const logDate = new Date(pol.bound_at || pol.written_at || pol.logged_at);
      if (logDate.getFullYear() !== currentYear) return;
      if (getParentLine(pol.product_line) !== "Health") return;
      if (pol.status === "issued") issuedHealthCred += num(pol.premium_amount);
      else if (pol.status === "bound" || pol.status === "quoted") pendingHealthCred += num(pol.premium_amount);
    });

    // Life credits - same utils/lifeCreditsMath.ts summary as the Agent Dashboard: issued Life earns by
    // issued_at + billing frequency, the bound/quoted pipeline as if it issued this month, and from 2027 the
    // year's credits include last year's tracked spillover plus every office's manual carryover adjustment.
    const aec2Year = isAec2Year(currentYear);
    const life = summarizeLifeCredits({
      policies: [...policies, ...lifeCreditPolicies],
      year: currentYear,
      asOfMonth: today.getMonth() + 1,
      isLife: (line) => getParentLine(line) === "Life",
      priorYearCarryoverAdjustment: aec2Year
        ? offices.reduce((s: number, o: any) => s + normalizeAec2Config(o?.aec_v2_config).prior_year_life_credit_carryover, 0)
        : 0,
    });
    const carryOverCred = life.carryoverIntoNextYear;
    const pendingLifeCred = life.pendingInYear;
    const pendingCarryOver = life.pendingCarryover;
    const pendingLifeApps = life.boundCount;

    // Baseline (onboarding starting_ytd_*) Life/Health premium is already-earned credit, same
    // treatment as the dashboard's calculateStats() baseline blend.
    const teamBaseline = sumYtdBaselines(team, currentYear);
    const baselineLifePremium = teamBaseline.lifePremium;
    const baselineHealthPremium = teamBaseline.healthPremium;
    const issuedLifeCred = (aec2Year ? life.total : life.collectedInYear) + baselineLifePremium;
    issuedHealthCred += baselineHealthPremium;

    const aec2Scorecards = aec2Year
      ? buildOfficeAec2Scorecards({
          year: currentYear,
          today,
          offices,
          team,
          policies,
          lifeCreditPolicies,
          getParentLine,
          ipsTotals,
        })
      : null;

    // No hardcoded sample-program fallbacks here (previously 70 apps/$41,300/etc., one specific
    // carrier's real numbers baked in as defaults) - an agency that hasn't configured its own
    // Roam benchmarks in Settings gets a hard 0 threshold per tier, not someone else's program.
    const roamTiers = [
      { name: "Level 1", apps: num(agencySettings?.roam_lvl1_apps), lifeCred: num(agencySettings?.roam_lvl1_life_cred), totalCred: num(agencySettings?.roam_lvl1_total_cred) },
      { name: "Level 2", apps: num(agencySettings?.roam_lvl2_apps), lifeCred: num(agencySettings?.roam_lvl2_life_cred), totalCred: num(agencySettings?.roam_lvl2_total_cred) },
      { name: "Level 3", apps: num(agencySettings?.roam_lvl3_apps), lifeCred: num(agencySettings?.roam_lvl3_life_cred), totalCred: num(agencySettings?.roam_lvl3_total_cred) },
      { name: "Exotic", apps: num(agencySettings?.roam_exotic_apps), lifeCred: num(agencySettings?.roam_exotic_life_cred), totalCred: num(agencySettings?.roam_exotic_total_cred) },
      { name: "Exotic Plus", apps: num(agencySettings?.roam_exotic_plus_apps), lifeCred: num(agencySettings?.roam_exotic_plus_life_cred), totalCred: num(agencySettings?.roam_exotic_plus_total_cred) },
    ];

    // Qualification is strictly REAL production (issued credit, bound+issued gross apps) —
    // exactly like the dashboard — never influenced by the hypothetical What-If sliders.
    let roamTierIndex = -1;
    for (let i = 0; i < roamTiers.length; i++) {
      if (agencyTotals.life.apps >= roamTiers[i].apps && issuedLifeCred >= roamTiers[i].lifeCred && issuedLifeCred + issuedHealthCred + ipsRoam.earned >= roamTiers[i].totalCred) {
        roamTierIndex = i;
      }
    }
    const roamTargetTierIndex = roamTierIndex < roamTiers.length - 1 ? roamTierIndex + 1 : roamTiers.length - 1;

    return {
      memberTotals,
      memberQuoteCounts,
      agencyTotals,
      avgPremiumPerApp,
      historicalMix,
      netAutoApps,
      netFireApps,
      velocityWeights,
      vcMinAuto,
      vcMaxAuto,
      vcMinFire,
      vcMaxFire,
      vcMinFs,
      vcMaxFs,
      ytdFsComm,
      autoVcPts,
      fireVcPts,
      fsVcPts,
      currentVcTotal,
      bookSize,
      totalBookPremium: bookSize.auto + bookSize.fire + bookSize.commercial + bookSize.life + bookSize.health,
      annualPlan,
      projectedAnnualRevenue,
      totalNbRev,
      pncNbRev,
      lifeHealthNbRev,
      totalRenRev,
      pncRenRev,
      lifeHealthRenRev,
      vcRateAgency,
      sliderRates,
      globalCloseRate,
      productionDaysPerWeek,
      roamTiers,
      roamTierIndex,
      roamTargetTierIndex,
      issuedLifeApps: agencyTotals.life.apps,
      pendingLifeApps,
      issuedLifeCred,
      pendingLifeCred,
      issuedHealthCred,
      pendingHealthCred,
      carryOverCred,
      pendingCarryOver,
      aec2Scorecards,
      vulRev,
      ipsUpfrontRev,
      ipsOngoingRev,
      ipsRoam,
      ipsRoamEnabled: ipsLicensing.roamMultiplier > 0,
      ipsRevenueEnabled: ipsLicensing.productionUnlocked || ipsLicensing.vulSplit,
    };
  }, [status, agencySettings, offices, team, policies, activities, annualPlans, lifeCreditPolicies, ipsTotals, ipsData, vulPolicies]);

  // Default the target VC input to the next reasonable milestone above where the agency stands today.
  useEffect(() => {
    if (!model || targetVcInput !== "") return;
    setTargetVcInput((Math.min(3, Math.round((model.currentVcTotal + 0.5) * 10) / 10)).toFixed(1));
  }, [model, targetVcInput]);

  // Default + auto-distribute the target revenue once the model is ready (Tweak 2: "initially
  // auto-distribute"). IMPORTANT: historicalMix is a REVENUE-dollar mix, but sliders are
  // PREMIUM-dollar values converted to revenue at each line's own commission rate (which
  // differs — P&C's base+VC rate vs. Life/Health's carrier rate). Splitting the gap by mix and
  // handing each line the raw dollars as premium (the old behavior) under/over-shot the gap
  // once each line's differing rate was applied. Instead: split the gap by mix IN REVENUE
  // terms, then convert each line's revenue share back to premium via ITS OWN rate — so
  // fills[k] = sliders[k] * sliderRates[k] reconstructs exactly the intended revenue share,
  // and the sum across all four lines is always exactly 100% of the gap.
  const distributeSliders = (targetRevenue: number) => {
    if (!model) return;
    const gap = Math.max(0, targetRevenue - model.projectedAnnualRevenue);
    const revenueShare: Record<LineKey, number> = {
      auto: gap * model.historicalMix.auto,
      fire: gap * model.historicalMix.fire,
      life: gap * model.historicalMix.life,
      health: gap * model.historicalMix.health,
    };
    setSliders({
      auto: model.sliderRates.auto > 0 ? revenueShare.auto / model.sliderRates.auto : 0,
      fire: model.sliderRates.fire > 0 ? revenueShare.fire / model.sliderRates.fire : 0,
      life: model.sliderRates.life > 0 ? revenueShare.life / model.sliderRates.life : 0,
      health: model.sliderRates.health > 0 ? revenueShare.health / model.sliderRates.health : 0,
    });
  };

  useEffect(() => {
    if (!model || hasAutoDistributedOnce.current) return;
    hasAutoDistributedOnce.current = true;
    // The annual plan's Total Agency Revenue Goal (summed across locations) wins when one has been set.
    const defaultTarget = model.annualPlan.revenue_goal > 0 ? Math.round(model.annualPlan.revenue_goal) : Math.round(model.projectedAnnualRevenue * 1.2);
    setTargetRevenueInput(String(defaultTarget));
    distributeSliders(defaultTarget);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);

  if (status === "checking" || status === "loading") {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-4">
        <Loader2 className="h-10 w-10 animate-spin text-cyan-400" aria-hidden="true" />
        <p className="mt-6 text-sm font-semibold text-slate-400">Booting up the Cockpit…</p>
      </div>
    );
  }

  if (status === "error" || !model) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-950 px-4 text-center">
        <AlertCircle className="h-10 w-10 text-red-400" aria-hidden="true" />
        <p className="max-w-md text-sm font-semibold text-slate-400">{errorMsg || "We couldn't load the Cockpit."}</p>
        <button
          onClick={() => router.replace("/dashboard")}
          className="mt-2 rounded-xl bg-cyan-600 px-6 py-2.5 text-sm font-bold text-white shadow-lg transition hover:bg-cyan-500"
        >
          Back To Dashboard
        </button>
      </div>
    );
  }

  const { workingDaysRemaining, weeksRemaining, monthsRemaining } = getWorkingDaysRemainingInYear(model.productionDaysPerWeek);

  // --- VC Tier Sniper reverse-math ---
  const targetVc = Math.max(0, num(targetVcInput, model.currentVcTotal));
  const rawGapPts = Math.max(0, targetVc - model.currentVcTotal);
  const headroomAuto = Math.max(0, 1.0 - model.autoVcPts);
  const headroomFire = Math.max(0, 1.0 - model.fireVcPts);
  const headroomFs = Math.max(0, 2.0 - model.fsVcPts);
  const totalHeadroom = headroomAuto + headroomFire + headroomFs;
  const gapPts = Math.min(rawGapPts, totalHeadroom);
  const isMaxedOut = rawGapPts > totalHeadroom + 0.0001;
  // Tailored blended pathing: weight by the agency's real YTD point velocity (model.velocityWeights),
  // water-filled against each bucket's remaining headroom — see waterFillAllocate above.
  const { auto: allocAuto, fire: allocFire, fs: allocFs } = waterFillAllocate(
    gapPts,
    model.velocityWeights,
    { auto: headroomAuto, fire: headroomFire, fs: headroomFs }
  );

  const newAutoApps = actualForPoints(model.autoVcPts + allocAuto, model.vcMinAuto, model.vcMaxAuto, 1.0);
  const newFireApps = actualForPoints(model.fireVcPts + allocFire, model.vcMinFire, model.vcMaxFire, 1.0);
  const newFsComm = actualForPoints(model.fsVcPts + allocFs, model.vcMinFs, model.vcMaxFs, 2.0);
  const additionalAutoApps = Math.max(0, Math.ceil(newAutoApps - model.netAutoApps));
  const additionalFireApps = Math.max(0, Math.ceil(newFireApps - model.netFireApps));
  const additionalFsComm = Math.max(0, newFsComm - model.ytdFsComm);
  const additionalAutoPremium = model.avgPremiumPerApp.auto ? additionalAutoApps * model.avgPremiumPerApp.auto : null;
  const additionalFirePremium = model.avgPremiumPerApp.fire ? additionalFireApps * model.avgPremiumPerApp.fire : null;

  const alreadyHitTarget = rawGapPts === 0;

  // --- Cash Flow Architect ---
  const targetRevenue = num(targetRevenueInput, model.projectedAnnualRevenue);
  const revenueGap = Math.max(0, targetRevenue - model.projectedAnnualRevenue);
  const fills: Record<LineKey, number> = {
    auto: sliders.auto * model.sliderRates.auto,
    fire: sliders.fire * model.sliderRates.fire,
    life: sliders.life * model.sliderRates.life,
    health: sliders.health * model.sliderRates.health,
  };
  const totalFill = fills.auto + fills.fire + fills.life + fills.health;
  const remainingGapAfterSliders = Math.max(0, revenueGap - totalFill);
  const fillPct = revenueGap > 0 ? Math.min(100, (totalFill / revenueGap) * 100) : 100;
  // Sliders hold PREMIUM dollars (revenue / rate), which can run well above the revenue gap
  // itself once divided by a line's own rate (e.g. a 9% P&C rate inflates premium ~11x vs.
  // revenue) — each line gets its own ceiling sized off the FULL revenue gap converted through
  // ITS OWN rate (with generous 1.5x headroom), not the raw revenue gap in dollars.
  //
  // BUG FIX: this used to derive `max` from `Math.max(sliders.auto, sliders.fire, ...)` — i.e.
  // the CURRENTLY DRAGGED value of whichever slider was highest, shared across all four inputs.
  // That created a feedback loop: dragging a slider raised its own value, which raised the
  // shared max, which shifted the value/max ratio the browser uses to place the thumb — so the
  // handle would jump/stutter mid-drag instead of tracking the cursor, and moving ONE slider
  // could visibly shift the other three (since they all shared that same live-computed max).
  // Deriving the ceiling from `revenueGap` (only changes when the Target Revenue input changes)
  // and each line's own static rate keeps every slider's scale fixed while the user is dragging.
  const sliderMaxFor = (k: LineKey) => {
    const rate = model.sliderRates[k];
    const gapBasedCeiling = rate > 0 ? (revenueGap / rate) * 1.5 : 0;
    return Math.max(Math.round(gapBasedCeiling), 100000);
  };

  // --- Translation Layer: premium → required apps (Tweak 3) ---
  // NOTE: intentionally a plain `const`, not `useMemo` - this whole block of the render body
  // (here through producerBreakdown/roamMetrics below) runs AFTER the "checking"/"loading"/
  // "error" early `return`s above, so a hook here would be called conditionally across
  // different renders (a Rules-of-Hooks violation: React requires the exact same hooks in the
  // exact same order on every render of a given component instance). This math is O(team
  // size / 4 line keys) - a handful of iterations - never O(policies), so there's no real cost
  // being paid by NOT memoizing it; the actual O(policies) work (YTD premium, AEC/VC pacing,
  // Net Lapse) already lives in the `model` useMemo above, which correctly sits BEFORE the
  // early returns and is the one that matters for the 1,150-policy dataset.
  const requiredApps: Record<LineKey, number | null> = {
    auto: model.avgPremiumPerApp.auto ? Math.ceil(sliders.auto / model.avgPremiumPerApp.auto) : null,
    fire: model.avgPremiumPerApp.fire ? Math.ceil(sliders.fire / model.avgPremiumPerApp.fire) : null,
    life: model.avgPremiumPerApp.life ? Math.ceil(sliders.life / model.avgPremiumPerApp.life) : null,
    health: model.avgPremiumPerApp.health ? Math.ceil(sliders.health / model.avgPremiumPerApp.health) : null,
  };

  // --- Activity Pacing Engine (Tweak 4): required apps → required quotes → daily target ---
  const globalCloseRateDecimal = model.globalCloseRate / 100;
  const canPace = globalCloseRateDecimal > 0 && workingDaysRemaining > 0;
  const globalDailyTargets: Record<LineKey, number | null> = {
    auto: requiredApps.auto !== null && canPace ? Math.ceil(requiredApps.auto / globalCloseRateDecimal / workingDaysRemaining) : null,
    fire: requiredApps.fire !== null && canPace ? Math.ceil(requiredApps.fire / globalCloseRateDecimal / workingDaysRemaining) : null,
    life: requiredApps.life !== null && canPace ? Math.ceil(requiredApps.life / globalCloseRateDecimal / workingDaysRemaining) : null,
    health: requiredApps.health !== null && canPace ? Math.ceil(requiredApps.health / globalCloseRateDecimal / workingDaysRemaining) : null,
  };

  // 3-tier close-rate fallback: Settings override (profiles.close_rate) → live-calculated YTD
  // rate (logged quotes vs. bound apps, from model.memberQuoteCounts/memberTotals) →
  // agencies.global_close_rate. Each producer's daily quote target below always uses this
  // resolved rate, not a flat agency-wide number.
  const resolveProducerCloseRate = (m: any): { pct: number; source: "override" | "live" | "global" } => {
    if (m.close_rate !== null && m.close_rate !== undefined && m.close_rate !== "") {
      const v = num(m.close_rate, model.globalCloseRate);
      return { pct: v, source: "override" };
    }
    const memberQuotes = model.memberQuoteCounts.get(m.id) ?? 0;
    if (memberQuotes > 0) {
      const memberBoundApps = LINE_KEYS.reduce((sum, k) => sum + (model.memberTotals.get(m.id)?.[k]?.apps ?? 0), 0);
      return { pct: (memberBoundApps / memberQuotes) * 100, source: "live" };
    }
    return { pct: model.globalCloseRate, source: "global" };
  };

  const producerBreakdown = team.map((m: any) => {
    const resolved = resolveProducerCloseRate(m);
    const closeRate = resolved.pct / 100;
    const perLine: Record<LineKey, number | null> = { auto: null, fire: null, life: null, health: null };
    LINE_KEYS.forEach((k) => {
      const reqApps = requiredApps[k];
      if (reqApps === null || workingDaysRemaining <= 0) return;
      const lineTotalApps = model.agencyTotals[k].apps;
      const memberLineApps = model.memberTotals.get(m.id)?.[k]?.apps ?? 0;
      const share = lineTotalApps > 0 ? memberLineApps / lineTotalApps : 1 / Math.max(1, team.length);
      const memberRequiredApps = reqApps * share;
      const memberRequiredQuotes = closeRate > 0 ? memberRequiredApps / closeRate : 0;
      perLine[k] = Math.ceil(memberRequiredQuotes / workingDaysRemaining);
    });
    return { id: m.id, name: `${m.first_name} ${m.last_name}`, closeRatePct: resolved.pct, closeRateSource: resolved.source, perLine };
  });

  // --- Roam & Milestone Qualifier: blend the real baseline (issued + real pipeline, from
  // model's dashboard-mirrored roam math) with the Cash Flow Architect's hypothetical
  // sliders, so this recalculates live as the user models "what if I write $X more" scenarios.
  // Qualification tier itself (roamTierIndex/roamTargetTierIndex) is always real-only —
  // only the progress bars/gap-to-close react to the sliders.
  const roamTargetTier = model.roamTiers[model.roamTargetTierIndex];
  const roamCurrentTierName = model.roamTierIndex >= 0 ? model.roamTiers[model.roamTierIndex].name : "Unqualified";
  const roamMaxedOut = model.roamTierIndex === model.roamTiers.length - 1;
  const roamWhatIfLifeApps = model.avgPremiumPerApp.life ? sliders.life / model.avgPremiumPerApp.life : 0;

  const roamMetrics = (
    [
      {
        key: "apps" as const,
        label: "Life Apps",
        current: model.issuedLifeApps + model.pendingLifeApps,
        gain: roamWhatIfLifeApps,
        target: roamTargetTier.apps,
        format: "apps" as const,
      },
      {
        key: "lifeCred" as const,
        label: "Life Credit",
        current: model.issuedLifeCred + model.pendingLifeCred,
        gain: sliders.life,
        target: roamTargetTier.lifeCred,
        format: "money" as const,
      },
      {
        key: "totalCred" as const,
        label: model.ipsRoamEnabled ? "Total Credit (Life + Health + IPS)" : "Total Credit (Life + Health)",
        current: model.issuedLifeCred + model.pendingLifeCred + model.issuedHealthCred + model.pendingHealthCred + model.ipsRoam.earned,
        gain: sliders.life + sliders.health,
        target: roamTargetTier.totalCred,
        format: "money" as const,
      },
    ]
  ).map((m) => {
    const projected = m.current + m.gain;
    const progressReal = m.target > 0 ? Math.min(100, (m.current / m.target) * 100) : 100;
    const progressProjected = m.target > 0 ? Math.min(100, (projected / m.target) * 100) : 100;
    const gapProjected = Math.max(0, m.target - projected);
    return { ...m, projected, progressReal, progressProjected, gapProjected };
  });

  // The bottleneck — whichever metric is furthest from its target even after the What-If
  // gain — is the true rate-limiter for reaching the next tier, and drives the pacing line.
  const roamBottleneck = roamMetrics.reduce((worst, m) => (m.progressProjected < worst.progressProjected ? m : worst), roamMetrics[0]);
  const roamFullyQualifiedWithWhatIf = roamMetrics.every((m) => m.gapProjected <= 0);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 py-10 px-4 sm:px-8 print:bg-white print:p-0 print:min-h-0">
      <div className="max-w-6xl mx-auto space-y-8 print:hidden">
        <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <button
              onClick={() => router.push("/dashboard")}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-400 hover:text-slate-300 transition-colors mb-3"
            >
              <ArrowLeft size={14} /> Back To Dashboard
            </button>
            <div className="inline-flex items-center gap-2 rounded-full bg-cyan-500/10 px-4 py-1.5 text-xs font-bold uppercase tracking-wider text-cyan-400 mb-3">
              <Crosshair size={14} /> Executive Cockpit
            </div>
            <h1 className="text-3xl sm:text-4xl font-black text-white">The What-If Engine</h1>
            <p className="text-slate-400 mt-2 max-w-xl">
              Run reverse-math on your goals — pick an Additional Earned Comp (AEC) tier or a revenue target, and see
              exactly what it takes to get there, built from your actual Year-to-Date (YTD) performance.
            </p>
          </div>
          <button
            onClick={handlePrint}
            className="shrink-0 inline-flex items-center gap-2 bg-cyan-600 hover:bg-cyan-500 text-white font-bold px-5 py-3 rounded-xl shadow-[0_0_20px_-5px_rgba(34,211,238,0.5)] transition-colors self-start"
          >
            <Printer size={18} /> Export to PDF
          </button>
        </header>

        {/* ANNUAL BUSINESS PLAN SUMMARY - the plan row for the viewed year (or, until it's finalized, the
            most recent earlier year's clone). Edited in Settings -> Annual Plan. */}
        {model.annualPlan.hasPlan && (() => {
          const ap = model.annualPlan;
          const planLines: { key: "auto" | "fire" | "life"; label: string; ytdNet: number }[] = [
            { key: "auto", label: "Auto", ytdNet: model.netAutoApps },
            { key: "fire", label: "Fire", ytdNet: model.netFireApps },
            { key: "life", label: "Life", ytdNet: model.agencyTotals.life.apps },
          ];
          const ytdApps = model.agencyTotals.auto.apps + model.agencyTotals.fire.apps + model.agencyTotals.life.apps + model.agencyTotals.health.apps;
          return (
            <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <h2 className="text-sm font-black uppercase tracking-wider text-slate-300">Annual Business Plan · {ap.viewYear}</h2>
                {!ap.anyCloned ? (
                  <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-[11px] font-bold text-emerald-400">Finalized</span>
                ) : (
                  <span className="rounded-full bg-amber-500/10 px-3 py-1 text-[11px] font-bold text-amber-400">Cloned from {ap.clonedFromYears.join(", ")} - finalize in Settings → Annual Plan</span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {planLines.map((l) => (
                  <div key={l.key} className="rounded-xl border border-slate-800 bg-slate-950 p-4">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{l.label} PIF</p>
                    <p className="mt-1 text-lg font-black text-white">
                      {ap.baseline_pif[l.key].toLocaleString()} <span className="text-slate-400 text-sm">→</span>{" "}
                      {(ap.baseline_pif[l.key] + ap.gain_targets[l.key]).toLocaleString()}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Gain target +{ap.gain_targets[l.key].toLocaleString()} · YTD {l.ytdNet >= 0 ? "+" : ""}{l.ytdNet.toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
              <p className="mt-4 text-xs text-slate-400">
                Producer goals: <span className="font-bold text-slate-300">{ap.monthlyAppTotal.toLocaleString()}</span> apps/month
                ({(ap.monthlyAppTotal * 12).toLocaleString()} for the year) · {ytdApps.toLocaleString()} bound YTD
                {ap.revenue_goal > 0 && <> · Revenue goal <span className="font-bold text-slate-300">${ap.revenue_goal.toLocaleString()}</span></>}
              </p>
            </section>
          );
        })()}

        {/* AEC 2.0 (viewed year >= 2027) replaces the 3-bucket Tier Sniper below - full width, one card per office. */}
        {agencySettings?.target_vc_active && model.aec2Scorecards && (
          <section className="bg-gradient-to-br from-slate-900 to-slate-950 rounded-2xl border border-cyan-900/50 shadow-[0_0_40px_-15px_rgba(34,211,238,0.3)] p-7 mb-6">
            <div className="flex items-center gap-3 mb-5">
              <div className="p-2.5 bg-cyan-500/10 text-cyan-400 rounded-xl">
                <Crosshair size={22} />
              </div>
              <div>
                <h2 className="text-lg font-bold text-white flex items-center gap-1.5">
                  AEC 2.0 Pacing Scorecard
                  <InfoTooltip text="Each row earns along a straight line from its Min to its Max, up to its Available Rate. The FS P&C Production gate must be met before the Life and IPS rows pay out. The total is capped at the Max Total Rate Cap." />
                </h2>
                <p className="text-xs text-slate-400">Earned year-to-date and Year-End Pace, per office</p>
              </div>
            </div>
            <div className="space-y-5">
              {model.aec2Scorecards.map((s) => (
                <Aec2PacingScorecard key={s.officeId} data={s} tone="dark" />
              ))}
            </div>
          </section>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          {/* LEFT COLUMN: VC Tier Sniper stacked above the Roam & Milestone Qualifier, so this
              column's total height balances against the taller Cash Flow Architect on the right. */}
          <div className="flex flex-col gap-6">
          {/* Corporate Targets toggles (Settings -> Corporate Targets, agencies.target_vc_active /
              target_roam_active) - default off for carrier-agnostic compliance. */}
          {!agencySettings?.target_vc_active && !agencySettings?.target_roam_active && (
            <div className="bg-slate-900/60 border border-dashed border-slate-800 rounded-2xl p-10 text-center">
              <p className="text-sm font-semibold text-slate-400">Additional Earned Comp (AEC) and Roam Target Tracking are currently disabled for this agency.</p>
              <p className="text-xs text-slate-400 mt-1">An owner can turn them on under Settings → Corporate Targets.</p>
            </div>
          )}

          {/* ============================= CARD 1: VC TIER SNIPER (legacy, through 2026) ============================= */}
          {agencySettings?.target_vc_active && !model.aec2Scorecards && (
          <div className="bg-gradient-to-br from-slate-900 to-slate-950 rounded-2xl border border-cyan-900/50 shadow-[0_0_40px_-15px_rgba(34,211,238,0.3)] p-7">
            <div className="flex items-center gap-3 mb-5">
              <div className="p-2.5 bg-cyan-500/10 text-cyan-400 rounded-xl">
                <Crosshair size={22} />
              </div>
              <div>
                <h2 className="text-lg font-bold text-white flex items-center gap-1.5">
                  Additional Earned Comp (AEC) Tier Sniper
                  <InfoTooltip text="Reverse-math tool: pick the AEC (Additional Earned Comp) rate you want by year-end, and this shows exactly how many more Auto/Fire apps or Financial Services (FS) commission dollars you need to get there." />
                </h2>
                <p className="text-xs text-slate-400">Auto/Fire Gain + Financial Services (FS) Commission → your Additional Earned Comp (AEC) rate</p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 mb-5">
              <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Auto Gain</p>
                <p className="text-xl font-black text-white">{model.autoVcPts.toFixed(2)}<span className="text-xs text-slate-400"> / 1.0</span></p>
                <p className="text-[10px] text-slate-400 mt-0.5">{model.netAutoApps} net apps</p>
              </div>
              <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Fire Gain</p>
                <p className="text-xl font-black text-white">{model.fireVcPts.toFixed(2)}<span className="text-xs text-slate-400"> / 1.0</span></p>
                <p className="text-[10px] text-slate-400 mt-0.5">{model.netFireApps} net apps</p>
              </div>
              <div className="bg-slate-900/60 rounded-xl p-3.5 border border-slate-800">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">FS Commission</p>
                <p className="text-xl font-black text-white">{model.fsVcPts.toFixed(2)}<span className="text-xs text-slate-400"> / 2.0</span></p>
                <p className="text-[10px] text-slate-400 mt-0.5">${money(model.ytdFsComm)}</p>
              </div>
            </div>

            <div className="bg-slate-900/80 rounded-xl border border-cyan-900/40 p-4 mb-6 flex items-center justify-between gap-4">
              <div>
                <p className="text-[10px] font-bold text-cyan-400 uppercase tracking-wider mb-1">Current AEC Rate</p>
                <p className="text-3xl font-black text-white">{model.currentVcTotal.toFixed(2)}%</p>
                <p className="text-[10px] text-slate-400 mt-1">Additional Earned Comp earned year-to-date</p>
              </div>
              <div className="text-right">
                <label className="flex items-center justify-end gap-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                  Target Year-End AEC (%)
                  <InfoTooltip text="The Additional Earned Comp rate you're aiming to hit by December 31st. Max is 3% - up to 1% each from Auto and Fire, up to 2% from Financial Services (Life/Health) commission." />
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="3"
                  value={targetVcInput}
                  onChange={(e) => setTargetVcInput(e.target.value)}
                  className="w-24 p-2 bg-slate-800 border border-slate-700 rounded-lg text-lg font-black text-white text-right outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>
            </div>

            {alreadyHitTarget ? (
              <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-5 flex items-center gap-3">
                <Trophy className="text-emerald-400 shrink-0" size={28} />
                <p className="text-emerald-300 font-bold">
                  You&apos;ve already cleared the {targetVc.toFixed(2)}% target. Lock it in!
                </p>
              </div>
            ) : (
              <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-5 space-y-4">
                <div className="flex items-center gap-2">
                  <Zap size={16} className="text-cyan-400" />
                  <p className="text-sm font-bold text-slate-200">
                    Blended path to close <span className="text-cyan-400">{gapPts.toFixed(2)} pts</span>
                    {isMaxedOut && <span className="text-amber-400"> (capped — {(model.currentVcTotal + totalHeadroom).toFixed(2)}% is the max reachable with current min/max settings)</span>}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="bg-slate-800/60 rounded-lg p-3">
                    <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">More Auto Apps</p>
                    <p className="text-lg font-black text-white">+{additionalAutoApps}</p>
                    {additionalAutoPremium !== null && <p className="text-[10px] text-slate-400">~${money(additionalAutoPremium)} premium</p>}
                    <p className="text-[10px] text-cyan-400 mt-1">{(additionalAutoApps / Math.max(1, weeksRemaining)).toFixed(1)}/week</p>
                  </div>
                  <div className="bg-slate-800/60 rounded-lg p-3">
                    <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">More Fire Apps</p>
                    <p className="text-lg font-black text-white">+{additionalFireApps}</p>
                    {additionalFirePremium !== null && <p className="text-[10px] text-slate-400">~${money(additionalFirePremium)} premium</p>}
                    <p className="text-[10px] text-cyan-400 mt-1">{(additionalFireApps / Math.max(1, weeksRemaining)).toFixed(1)}/week</p>
                  </div>
                  <div className="bg-slate-800/60 rounded-lg p-3">
                    <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">More FS Commission</p>
                    <p className="text-lg font-black text-white">+${money(additionalFsComm)}</p>
                    <p className="text-[10px] text-slate-400">Life/Health commission $</p>
                    <p className="text-[10px] text-cyan-400 mt-1">${money(additionalFsComm / Math.max(1, weeksRemaining))}/week</p>
                  </div>
                </div>

                <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-blue-500 transition-all duration-700"
                    style={{ width: `${Math.min(100, (model.currentVcTotal / Math.max(targetVc, 0.01)) * 100)}%` }}
                  />
                </div>
                <p className="text-[10px] text-slate-400">
                  {Math.round(workingDaysRemaining)} working days left this year · {monthsRemaining.toFixed(1)} months
                </p>
              </div>
            )}
          </div>
          )}

          {/* ============================= CARD 1B: ROAM & MILESTONE QUALIFIER ============================= */}
          {agencySettings?.target_roam_active && (
          <div className="bg-gradient-to-br from-slate-900 to-slate-950 rounded-2xl border border-amber-900/50 shadow-[0_0_40px_-15px_rgba(245,158,11,0.3)] p-7">
            <div className="flex items-center justify-between gap-3 mb-5">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-amber-500/10 text-amber-400 rounded-xl">
                  <Compass size={22} />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-white flex items-center gap-1.5">
                    Roam &amp; Milestone Qualifier
                    <InfoTooltip text="Shows which roam/promotion tier you'd currently qualify for, blending real Year-to-Date (YTD) production with whatever hypothetical premium you've added on the sliders below." />
                  </h2>
                  <p className="text-xs text-slate-400">Real Year-to-Date (YTD) pipeline + Cash Flow Architect What-If</p>
                </div>
              </div>
              <span
                className={`shrink-0 rounded-full px-3 py-1 text-[10px] font-bold uppercase tracking-wider ${
                  model.roamTierIndex >= 0
                    ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/30"
                    : "bg-slate-800 text-slate-400 border border-slate-700"
                }`}
              >
                {model.roamTierIndex >= 0 ? `${roamCurrentTierName} Qualified` : "Unqualified"}
              </span>
            </div>

            {roamMaxedOut ? (
              <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-5 flex items-center gap-3">
                <Trophy className="text-emerald-400 shrink-0" size={28} />
                <p className="text-emerald-300 font-bold">Top tier unlocked — {roamCurrentTierName} secured!</p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between mb-4">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Next Milestone</p>
                  <p className="text-sm font-black text-amber-400">{roamTargetTier.name}</p>
                </div>

                <div className="space-y-4 mb-5">
                  {roamMetrics.map((m) => (
                    <div key={m.key}>
                      <div className="flex justify-between items-baseline mb-1.5">
                        <span className="text-xs font-bold text-slate-400">{m.label}</span>
                        <span className="text-xs font-black text-white">
                          {m.format === "money" ? `$${money(m.current)}` : Math.round(m.current)}
                          {m.gain > 0.5 && (
                            <span className="text-emerald-400"> +{m.format === "money" ? `$${money(m.gain)}` : Math.round(m.gain)}</span>
                          )}
                          <span className="text-slate-400 font-semibold"> / {m.format === "money" ? `$${money(m.target)}` : m.target}</span>
                        </span>
                      </div>
                      <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden flex">
                        <div className="h-full bg-amber-500" style={{ width: `${m.progressReal}%` }} />
                        <div className="h-full bg-amber-300/60" style={{ width: `${Math.max(0, m.progressProjected - m.progressReal)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>

                {roamFullyQualifiedWithWhatIf ? (
                  <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-4 flex items-center gap-3">
                    <Sparkles className="text-emerald-400 shrink-0" size={20} />
                    <p className="text-emerald-300 text-sm font-bold">Your What-If plan clears {roamTargetTier.name} — lock it in!</p>
                  </div>
                ) : (
                  <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-4">
                    <p className="text-xs font-bold text-slate-400 mb-1.5">
                      Bottleneck: <span className="text-amber-400">{roamBottleneck.label}</span>
                    </p>
                    <p className="text-sm text-slate-300">
                      <span className="text-white font-black">
                        {roamBottleneck.format === "money" ? `$${money(roamBottleneck.gapProjected)}` : Math.ceil(roamBottleneck.gapProjected)}
                      </span>{" "}
                      more needed to reach {roamTargetTier.name}
                    </p>
                    <p className="text-[10px] text-amber-400 mt-1.5">
                      {roamBottleneck.format === "money"
                        ? `$${money(roamBottleneck.gapProjected / Math.max(1, weeksRemaining))}/week`
                        : `${(roamBottleneck.gapProjected / Math.max(1, weeksRemaining)).toFixed(1)} apps/week`}{" "}
                      needed the rest of the year
                    </p>
                  </div>
                )}
              </>
            )}
            {model.ipsRoamEnabled && (
              <div className="mt-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-4 flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-emerald-300 flex items-center gap-1">
                    IPS New Money
                    <InfoTooltip text="IPS Roam Credits: eligible IPS New Money (non-commissionable dollars excluded) × the multiplier in Settings → IPS & Securities. Earned credits count toward Total Credit; no gates or caps." />
                  </p>
                  <p className="text-[10px] text-slate-400">
                    ${money(model.ipsRoam.ytdNewMoney)} × {model.ipsRoam.multiplier}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-black text-white">${money(model.ipsRoam.earned)} earned</p>
                  <p className="text-[10px] text-slate-400">Projected full year ${money(model.ipsRoam.projected)}</p>
                </div>
              </div>
            )}
          </div>
          )}
          </div>

          {/* ============================= CARD 2: CASH FLOW ARCHITECT ============================= */}
          <div className="bg-gradient-to-br from-slate-900 to-slate-950 rounded-2xl border border-purple-900/50 shadow-[0_0_40px_-15px_rgba(168,85,247,0.3)] p-7">
            <div className="flex items-center gap-3 mb-5">
              <div className="p-2.5 bg-purple-500/10 text-purple-400 rounded-xl">
                <Rocket size={22} />
              </div>
              <div>
                <h2 className="text-lg font-bold text-white flex items-center gap-1.5">
                  Cash Flow Architect
                  <InfoTooltip text="Set a revenue goal for the year and this splits the gap between where you are and that goal across Auto/Fire/Life/Health, using your agency's own historical product mix - then translates each line's share into new premium, apps, and daily activity targets." />
                </h2>
                <p className="text-xs text-slate-400">Auto-distributed by your historical product mix</p>
              </div>
            </div>

            <label className="flex items-center gap-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">
              Target Annual Gross Revenue
              <InfoTooltip text="The total agency revenue (commission dollars, not premium) you want to hit by year-end. Everything below - the sliders, required apps, and daily quote targets - reverse-engineers from this one number." />
            </label>
            <div className="mb-5">
              <FormattedNumberInput
                value={targetRevenueInput === "" ? "" : Number(targetRevenueInput)}
                onChange={(v) => {
                  const nextStr = v === '' ? '' : String(v);
                  setTargetRevenueInput(nextStr);
                  distributeSliders(num(nextStr, model.projectedAnnualRevenue));
                }}
                className="w-full px-4 py-3 bg-slate-900 border border-slate-800 rounded-xl text-lg font-bold text-white outline-none focus:ring-2 focus:ring-purple-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3 mb-3">
              <div className="bg-slate-900/60 rounded-xl p-4 border border-slate-800">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Projected Revenue</p>
                <p className="text-xl font-black text-white">${money(model.projectedAnnualRevenue)}</p>
              </div>
              <div className="bg-slate-900/60 rounded-xl p-4 border border-slate-800">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Revenue Gap</p>
                <p className="text-xl font-black text-orange-400">${money(revenueGap)}</p>
              </div>
            </div>
            {model.ipsRevenueEnabled && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3 text-center">
                {[
                  { label: "P&C", value: model.pncNbRev + model.pncRenRev },
                  { label: "Life & Health (incl. VUL)", value: model.lifeHealthNbRev + model.lifeHealthRenRev + model.vulRev },
                  { label: "IPS Upfront", value: model.ipsUpfrontRev },
                  { label: "IPS Ongoing & Advisory", value: model.ipsOngoingRev },
                ].map((b) => (
                  <div key={b.label} className="bg-slate-900/60 rounded-lg p-2 border border-slate-800">
                    <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">{b.label}</p>
                    <p className="text-sm font-black text-white">${money(b.value)}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <Sliders size={14} className="text-purple-400" />
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                  Fill the gap with new production
                  <InfoTooltip text="Drag a line's slider to model writing more of that new premium this year. Each slider's dollar value converts to revenue using that line's own commission rate, so the 'Gap Filled' bar below reflects real payout, not raw premium." />
                </p>
              </div>
              <button
                onClick={() => distributeSliders(targetRevenue)}
                className="text-[10px] font-bold text-purple-400 hover:text-purple-300 transition-colors"
              >
                Reset to Auto-Distribute
              </button>
            </div>

            <div className="space-y-5">
              {LINE_KEYS.map((k) => (
                <div key={k}>
                  <div className="flex justify-between items-baseline mb-1.5">
                    <span className="text-sm font-bold text-slate-300">New {LINE_LABELS[k]} Premium</span>
                    <span className="text-sm font-black text-white">${money(sliders[k])}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={sliderMaxFor(k)}
                    step={1000}
                    value={sliders[k]}
                    onChange={(e) => setSliders((prev) => ({ ...prev, [k]: Number(e.target.value) }))}
                    className="w-full h-2 rounded-full appearance-none cursor-pointer bg-slate-800 accent-purple-500"
                  />
                  <div className="flex justify-between mt-1">
                    <span className="text-[10px] text-slate-400">@ {(model.sliderRates[k] * 100).toFixed(1)}% rate</span>
                    <span className="text-[10px] text-slate-400 font-bold">+${money(fills[k])} revenue</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-6 pt-5 border-t border-slate-800">
              <div className="flex justify-between items-baseline mb-2">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Gap Filled</span>
                <span className="text-sm font-black text-white">
                  ${money(totalFill)} / ${money(revenueGap)}
                </span>
              </div>
              <div className="w-full bg-slate-800 h-3 rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-purple-500 via-fuchsia-500 to-emerald-500 transition-all duration-500"
                  style={{ width: `${fillPct}%` }}
                />
              </div>
              {remainingGapAfterSliders === 0 ? (
                <p className="mt-3 flex items-center gap-2 text-sm font-bold text-emerald-400">
                  <Sparkles size={16} /> Gap fully closed — this mix hits your target revenue.
                </p>
              ) : (
                <p className="mt-3 text-sm text-slate-400">
                  <span className="text-white font-bold">${money(remainingGapAfterSliders)}</span> still needed to hit
                  your target.
                </p>
              )}
            </div>

            {/* TRANSLATION LAYER (Tweak 3): premium → required apps */}
            <div className="mt-6 pt-5 border-t border-slate-800">
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-3">Total Year-End Bound Apps Required</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {LINE_KEYS.map((k) => (
                  <div key={k} className="bg-slate-900/60 rounded-lg p-3 border border-slate-800 text-center">
                    <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">{LINE_LABELS[k]}</p>
                    <p className="text-lg font-black text-white">{requiredApps[k] ?? "—"}</p>
                    <p className="text-[9px] text-slate-400">
                      {model.avgPremiumPerApp[k] ? `@ $${money(model.avgPremiumPerApp[k]!)}/app` : "no YTD data"}
                    </p>
                    {requiredApps[k] !== null && (
                      <p className="text-[9px] text-purple-400 font-bold mt-0.5">
                        {(requiredApps[k]! / Math.max(1, weeksRemaining)).toFixed(1)} apps / week
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* ============================= ACTIVITY PACING ENGINE (Tweak 4) ============================= */}
        <div className="bg-gradient-to-br from-slate-900 to-slate-950 rounded-2xl border border-emerald-900/50 shadow-[0_0_40px_-15px_rgba(16,185,129,0.25)] p-7">
          <div className="flex items-center gap-3 mb-6">
            <div className="p-2.5 bg-emerald-500/10 text-emerald-400 rounded-xl">
              <Gauge size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white flex items-center gap-1.5">
                Activity Pacing Engine
                <InfoTooltip text="Turns the 'Total Year-End Bound Apps Required' numbers above into a daily quote target, using each producer's own close rate (Settings → Conversion Metrics) and the number of working days left in the year." />
              </h2>
              <p className="text-xs text-slate-400">Required apps above, reverse-engineered into daily quotes</p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
            {LINE_KEYS.map((k) => (
              <div key={k} className="bg-slate-900/60 rounded-xl p-4 border border-slate-800 text-center">
                <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">{LINE_LABELS[k]} Quotes/Day</p>
                <p className="text-2xl font-black text-emerald-400">{globalDailyTargets[k] ?? "—"}</p>
                <p className="text-[9px] text-slate-400 mt-0.5">agency-wide @ {model.globalCloseRate}% close rate</p>
              </div>
            ))}
          </div>

          {team.length > 0 && (
            <div className="overflow-x-auto">
              <div className="flex items-center gap-2 mb-3">
                <Users size={14} className="text-emerald-400" />
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Per-Producer Daily Quote Targets</p>
              </div>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[10px] font-bold text-slate-400 uppercase tracking-wider border-b border-slate-800">
                    <th className="pb-2 pr-4">Producer</th>
                    <th className="pb-2 pr-4">Close Rate</th>
                    {LINE_KEYS.map((k) => (
                      <th key={k} className="pb-2 pr-4">{LINE_LABELS[k]}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {producerBreakdown.map((p) => (
                    <tr key={p.id}>
                      <td className="py-2.5 pr-4 font-bold text-white whitespace-nowrap">{p.name}</td>
                      <td className="py-2.5 pr-4 text-slate-400">
                        {p.closeRatePct.toFixed(1)}%{" "}
                        <span
                          className="text-[9px] font-bold uppercase tracking-wide text-slate-400"
                          title={
                            p.closeRateSource === "override"
                              ? "Set manually in Settings → Conversion Metrics"
                              : p.closeRateSource === "live"
                              ? "Live YTD rate: logged quotes vs. bound apps"
                              : "Agency-wide global fallback (no individual data yet)"
                          }
                        >
                          {p.closeRateSource === "override" ? "(set)" : p.closeRateSource === "live" ? "(live)" : "(global)"}
                        </span>
                      </td>
                      {LINE_KEYS.map((k) => (
                        <td key={k} className="py-2.5 pr-4 text-slate-300 font-bold">{p.perLine[k] ?? "—"}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* SUMMARY STRIP */}
        <div className="bg-slate-900/60 rounded-2xl border border-slate-800 p-6 flex flex-wrap gap-6 items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-slate-800 rounded-lg text-slate-400">
              <Wallet size={18} />
            </div>
            <div>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Annual Book Premium</p>
              <p className="text-lg font-black text-white">${money(model.totalBookPremium)}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="p-2 bg-slate-800 rounded-lg text-slate-400">
              <TrendingUp size={18} />
            </div>
            <div>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">New Business (YTD)</p>
              <p className="text-lg font-black text-white">${money(model.totalNbRev)}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="p-2 bg-slate-800 rounded-lg text-slate-400">
              <Target size={18} />
            </div>
            <div>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Net Renewals (P&amp;C)</p>
              <p className="text-lg font-black text-white">${money(model.pncRenRev)}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="p-2 bg-slate-800 rounded-lg text-slate-400">
              <Target size={18} />
            </div>
            <div>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Life/Health Renewals</p>
              <p className="text-lg font-black text-white">${money(model.lifeHealthRenRev)}</p>
            </div>
          </div>
        </div>
      </div>

      {/* PRINT-ONLY PDF TEMPLATE — targeted by react-to-print; a clean, light-background
          summary of the What-If Engine's numbers (never shown on screen). Sliders/inputs are
          rendered as their current static value since a PDF has no interactivity. */}
      <div ref={printRef} className="hidden print:block text-black bg-white p-8">
        <header className="border-b-2 border-gray-800 pb-4 mb-6">
          <p className="text-xs font-semibold uppercase tracking-widest text-gray-500 mb-1">Centravity Executive Cockpit</p>
          <h1 className="text-2xl font-bold text-black leading-tight">The What-If Engine</h1>
          <div className="mt-3 grid grid-cols-2 gap-x-8 gap-y-1 text-sm text-gray-700">
            <p><span className="font-semibold text-black">Agency:</span> {agencySettings?.name || "Agency"}</p>
            <p><span className="font-semibold text-black">Generated:</span> {new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</p>
          </div>
        </header>

        {agencySettings?.target_vc_active && model.aec2Scorecards && (
          <section className="mb-8">
            <h2 className="text-sm font-bold uppercase tracking-wider text-black mb-3 border-b border-gray-300 pb-1">
              AEC 2.0 Pacing Scorecard
            </h2>
            {model.aec2Scorecards.map((s) => (
              <div key={s.officeId} className="mb-4">
                <p className="text-sm text-gray-800 mb-1">
                  <span className="font-semibold text-black">{s.officeName}:</span> Earned YTD +{s.scorecard.ytd.total.toFixed(2)}% · Year-End Pace +{s.scorecard.pace.total.toFixed(2)}% · Cap {s.scorecard.config.max_rate_cap.toFixed(2)}%
                  {" "}· FS P&amp;C Gate {s.scorecard.ytd.gate.unlocked ? "unlocked" : "locked"}
                </p>
                <table className="w-full text-[10px] text-gray-700">
                  <thead>
                    <tr className="text-left text-gray-500 uppercase">
                      <th>Metric</th><th>Min</th><th>Max</th><th>YTD</th><th>Available</th><th>Earned</th>
                    </tr>
                  </thead>
                  <tbody>
                    {AEC2_EARNING_ROWS.map((spec) => {
                      const b = s.scorecard.config.benchmarks[spec.key];
                      const row = s.scorecard.ytd.rows[spec.key];
                      return (
                        <tr key={spec.key}>
                          <td className="font-semibold text-black">{spec.label}</td>
                          <td>{b.min ?? "-"}</td>
                          <td>{b.max ?? "-"}</td>
                          <td>{spec.unit === "dollars" ? `$${money(row.actual)}` : row.actual}</td>
                          <td>{(b.available_rate ?? 0).toFixed(2)}%</td>
                          <td>{row.locked ? `Locked (+${(row.previewRate ?? 0).toFixed(2)}%)` : `+${row.earned.toFixed(2)}%`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ))}
          </section>
        )}

        {agencySettings?.target_vc_active && !model.aec2Scorecards && (
          <section className="mb-8">
            <h2 className="text-sm font-bold uppercase tracking-wider text-black mb-3 border-b border-gray-300 pb-1">
              Additional Earned Comp (AEC) Tier Sniper
            </h2>
            <div className="grid grid-cols-3 gap-4 mb-4">
              <div>
                <p className="text-[10px] text-gray-500 uppercase font-semibold">Auto Gain</p>
                <p className="text-lg font-bold text-black">{model.autoVcPts.toFixed(2)} / 1.0</p>
                <p className="text-[10px] text-gray-500">{model.netAutoApps} net apps</p>
              </div>
              <div>
                <p className="text-[10px] text-gray-500 uppercase font-semibold">Fire Gain</p>
                <p className="text-lg font-bold text-black">{model.fireVcPts.toFixed(2)} / 1.0</p>
                <p className="text-[10px] text-gray-500">{model.netFireApps} net apps</p>
              </div>
              <div>
                <p className="text-[10px] text-gray-500 uppercase font-semibold">FS Commission</p>
                <p className="text-lg font-bold text-black">{model.fsVcPts.toFixed(2)} / 2.0</p>
                <p className="text-[10px] text-gray-500">${money(model.ytdFsComm)}</p>
              </div>
            </div>
            <p className="text-sm text-gray-800 mb-3">
              <span className="font-semibold text-black">Current AEC Rate:</span> {model.currentVcTotal.toFixed(2)}%
              &nbsp;&nbsp;<span className="font-semibold text-black">Target Year-End AEC:</span> {targetVc.toFixed(2)}%
            </p>
            {alreadyHitTarget ? (
              <p className="text-sm font-bold text-emerald-700">Target already cleared — lock it in!</p>
            ) : (
              <div className="grid grid-cols-3 gap-4 text-xs">
                <div>
                  <p className="text-gray-500 uppercase font-semibold">More Auto Apps</p>
                  <p className="text-base font-bold text-black">+{additionalAutoApps}</p>
                  {additionalAutoPremium !== null && <p className="text-gray-500">~${money(additionalAutoPremium)} premium</p>}
                </div>
                <div>
                  <p className="text-gray-500 uppercase font-semibold">More Fire Apps</p>
                  <p className="text-base font-bold text-black">+{additionalFireApps}</p>
                  {additionalFirePremium !== null && <p className="text-gray-500">~${money(additionalFirePremium)} premium</p>}
                </div>
                <div>
                  <p className="text-gray-500 uppercase font-semibold">More FS Commission</p>
                  <p className="text-base font-bold text-black">+${money(additionalFsComm)}</p>
                </div>
              </div>
            )}
          </section>
        )}

        {agencySettings?.target_roam_active && (
          <section className="mb-8">
            <h2 className="text-sm font-bold uppercase tracking-wider text-black mb-3 border-b border-gray-300 pb-1">
              Roam &amp; Milestone Qualifier
            </h2>
            <p className="text-sm text-gray-800 mb-3">
              <span className="font-semibold text-black">Status:</span> {roamCurrentTierName}
              {model.roamTierIndex >= 0 ? " Qualified" : ""}
              {!roamMaxedOut && (
                <>
                  &nbsp;&nbsp;<span className="font-semibold text-black">Next Milestone:</span> {roamTargetTier.name}
                </>
              )}
            </p>
            {roamMaxedOut ? (
              <p className="text-sm font-bold text-emerald-700">Top tier unlocked — {roamCurrentTierName} secured!</p>
            ) : (
              <>
                <table className="w-full text-left text-xs border-collapse mb-3">
                  <thead>
                    <tr>
                      <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black">Metric</th>
                      <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black text-right">Current</th>
                      <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black text-right">Projected (What-If)</th>
                      <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black text-right">Target</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roamMetrics.map((m) => (
                      <tr key={m.key}>
                        <td className="border border-gray-300 px-3 py-2 font-semibold text-black">{m.label}</td>
                        <td className="border border-gray-300 px-3 py-2 text-right text-black">{m.format === "money" ? `$${money(m.current)}` : Math.round(m.current)}</td>
                        <td className="border border-gray-300 px-3 py-2 text-right text-black">{m.format === "money" ? `$${money(m.projected)}` : Math.round(m.projected)}</td>
                        <td className="border border-gray-300 px-3 py-2 text-right text-black">{m.format === "money" ? `$${money(m.target)}` : m.target}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {roamFullyQualifiedWithWhatIf ? (
                  <p className="text-sm font-bold text-emerald-700">What-If plan clears {roamTargetTier.name} — lock it in!</p>
                ) : (
                  <p className="text-sm text-gray-800">
                    <span className="font-semibold text-black">Bottleneck:</span> {roamBottleneck.label} — needs{" "}
                    <span className="font-bold text-black">
                      {roamBottleneck.format === "money" ? `$${money(roamBottleneck.gapProjected)}` : Math.ceil(roamBottleneck.gapProjected)}
                    </span>{" "}
                    more to reach {roamTargetTier.name}.
                  </p>
                )}
              </>
            )}
          </section>
        )}

        <section className="mb-8">
          <h2 className="text-sm font-bold uppercase tracking-wider text-black mb-3 border-b border-gray-300 pb-1">Cash Flow Architect</h2>
          <div className="grid grid-cols-2 gap-x-8 gap-y-1 text-sm text-gray-800 mb-4">
            <p><span className="font-semibold text-black">Target Annual Gross Revenue:</span> ${money(targetRevenue)}</p>
            <p><span className="font-semibold text-black">Projected Revenue:</span> ${money(model.projectedAnnualRevenue)}</p>
            <p><span className="font-semibold text-black">Revenue Gap:</span> ${money(revenueGap)}</p>
            <p><span className="font-semibold text-black">Gap Filled by Plan:</span> ${money(totalFill)} ({fillPct.toFixed(0)}%)</p>
          </div>
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr>
                <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black">Line</th>
                <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black text-right">New Premium</th>
                <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black text-right">Revenue</th>
                <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black text-right">Required Apps</th>
                <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black text-right">Quotes/Day</th>
              </tr>
            </thead>
            <tbody>
              {LINE_KEYS.map((k) => (
                <tr key={k}>
                  <td className="border border-gray-300 px-3 py-2 font-semibold text-black">New {LINE_LABELS[k]} Premium</td>
                  <td className="border border-gray-300 px-3 py-2 text-right text-black">${money(sliders[k])}</td>
                  <td className="border border-gray-300 px-3 py-2 text-right text-black">${money(fills[k])}</td>
                  <td className="border border-gray-300 px-3 py-2 text-right text-black">{requiredApps[k] ?? "—"}</td>
                  <td className="border border-gray-300 px-3 py-2 text-right text-black">{globalDailyTargets[k] ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {producerBreakdown.length > 0 && (
          <section className="mb-8">
            <h2 className="text-sm font-bold uppercase tracking-wider text-black mb-3 border-b border-gray-300 pb-1">
              Per-Producer Daily Quote Targets
            </h2>
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr>
                  <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black">Producer</th>
                  <th className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black text-right">Close Rate</th>
                  {LINE_KEYS.map((k) => (
                    <th key={k} className="border border-gray-300 bg-gray-100 px-3 py-2 font-bold text-black text-right">{LINE_LABELS[k]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {producerBreakdown.map((p) => (
                  <tr key={p.id}>
                    <td className="border border-gray-300 px-3 py-2 font-semibold text-black whitespace-nowrap">{p.name}</td>
                    <td className="border border-gray-300 px-3 py-2 text-right text-black">{p.closeRatePct.toFixed(1)}%</td>
                    {LINE_KEYS.map((k) => (
                      <td key={k} className="border border-gray-300 px-3 py-2 text-right text-black">{p.perLine[k] ?? "—"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <section>
          <h2 className="text-sm font-bold uppercase tracking-wider text-black mb-3 border-b border-gray-300 pb-1">Book &amp; Revenue Summary</h2>
          <div className="grid grid-cols-4 gap-4 text-sm">
            <div>
              <p className="text-[10px] text-gray-500 uppercase font-semibold">Annual Book Premium</p>
              <p className="text-base font-bold text-black">${money(model.totalBookPremium)}</p>
            </div>
            <div>
              <p className="text-[10px] text-gray-500 uppercase font-semibold">New Business (YTD)</p>
              <p className="text-base font-bold text-black">${money(model.totalNbRev)}</p>
            </div>
            <div>
              <p className="text-[10px] text-gray-500 uppercase font-semibold">Net Renewals (P&amp;C)</p>
              <p className="text-base font-bold text-black">${money(model.pncRenRev)}</p>
            </div>
            <div>
              <p className="text-[10px] text-gray-500 uppercase font-semibold">Life/Health Renewals</p>
              <p className="text-base font-bold text-black">${money(model.lifeHealthRenRev)}</p>
            </div>
          </div>
        </section>

        <footer className="mt-8 pt-3 border-t border-gray-300 text-[10px] text-gray-500">
          Confidential — {agencySettings?.name || "Agency"} · Generated via Centravity Executive Cockpit
        </footer>
      </div>
    </div>
  );
}
