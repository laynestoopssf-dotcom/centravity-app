"use client";

import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { CalendarRange, SlidersHorizontal } from "lucide-react";
import { supabase } from "../../utils/supabase";
import { makeParentLineResolver, type CompPlanRules } from "../../utils/commissionMath";
import { isVariableUniversalLife } from "../../utils/productLines";
import { rankLineColumns } from "../../utils/teamPremiumRank";
import { isPublicDemoMode, notifyDemoBlocked, subscribePublicDemoMode } from "../../utils/publicDemoMode";
import {
  buildContribution,
  buildGameplanCommission,
  buildGoalBar,
  buildPackLeaderboard,
  canCustomizeTargets,
  canViewGameplanCommission,
  catchUpFocus,
  closestWin,
  draftFromTargets,
  focusSummary,
  formatMoney,
  gameplanAccess,
  lineLabel,
  localMonthKeyOf,
  memberName,
  monthStartOf,
  overallProgress,
  productionByMember,
  quoteToBind,
  resolveGameplanSubject,
  resolveGameplanTargets,
  sanitizeWorkdaysPerWeek,
  switcherMembers,
  workdayPace,
  type AgencyGoalSettings,
  type GameplanMember,
  type GameplanPolicy,
  type LeaderboardSettings,
  type TargetProfile,
} from "../../utils/gameplanMath";

type GameplanAgencySettings = AgencyGoalSettings & NonNullable<LeaderboardSettings> & { custom_product_lines?: { name?: string; parent?: string }[] | null };
import GameplanSwitcher from "./GameplanSwitcher";
import PaceOverview from "./PaceOverview";
import CommissionVoucherCard from "./CommissionVoucherCard";
import FocusToday from "./FocusToday";
import LineGoals from "./LineGoals";
import OfficePanel from "./OfficePanel";
import CustomizeTargetsModal from "./CustomizeTargetsModal";
import { MUTED } from "./gameplanUi";

const POLICY_COLUMNS = "user_id, office_id, status, premium_amount, product_line, logged_at, written_at, bound_at, issued_at, is_renewal";
const SPAR_LINES = ["Life", "Commercial", "Auto", "Fire"];

export interface GameplanSparSeed {
  productLine: string;
  premiumAmount: number;
  notes: string | null;
}

interface SubjectData {
  key: string;
  touches: number;
  quotes: number;
  commissionPolicies: GameplanPolicy[];
  plan: { name: string; rules: CompPlanRules } | null;
  manualBonusTotal: number;
}

export default function GameplanTab({
  profile,
  team,
  agencySettings,
  offices,
  officeId,
  canViewTeamComm,
  canManageSettings,
  excludeVul,
  onSaveTargets,
  onStartSpar,
  showToast,
}: {
  profile: GameplanMember & TargetProfile & { agency_id?: string | null };
  team: readonly (GameplanMember & TargetProfile)[];
  agencySettings: GameplanAgencySettings | null;
  offices: readonly { id: string; name?: string | null }[];
  officeId: string;
  canViewTeamComm: boolean;
  canManageSettings: boolean;
  /** Variable-products license on: VUL is paid by the IPS split, never the comp-plan Life rate (same as Commissions). */
  excludeVul: boolean;
  onSaveTargets: (producerId: string, fields: Record<string, number | boolean>) => Promise<void>;
  onStartSpar: (seed: GameplanSparSeed) => void;
  showToast?: (msg: string, type?: "success" | "error") => void;
}) {
  const access = gameplanAccess(profile?.role);
  const viewerId: string = profile?.id ?? "";
  const agencyId: string = profile?.agency_id ?? "";
  const demo = useSyncExternalStore(subscribePublicDemoMode, isPublicDemoMode, () => false);

  const [monthKey, setMonthKey] = useState(() => localMonthKeyOf(new Date()));
  const [requestedId, setRequestedId] = useState<string | null>(null);
  const [customizing, setCustomizing] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const monthStart = useMemo(() => monthStartOf(monthKey), [monthKey]);
  const getParentLine = useMemo(() => makeParentLineResolver(agencySettings?.custom_product_lines), [agencySettings?.custom_product_lines]);
  const lines = useMemo(() => rankLineColumns(agencySettings?.custom_product_lines), [agencySettings?.custom_product_lines]);
  const workdaysPerWeek = sanitizeWorkdaysPerWeek(agencySettings?.production_days_per_week);
  const pace = useMemo(() => workdayPace(monthKey, new Date(), workdaysPerWeek), [monthKey, workdaysPerWeek]);

  const roster: (GameplanMember & TargetProfile)[] = useMemo(() => {
    const rows = [...(team || [])];
    return profile && !rows.some((m) => m.id === profile.id) ? [...rows, profile] : rows;
  }, [team, profile]);

  // Agency production for the month (Pack Leaderboard, Office Contribution, switcher, the producer's own goals).
  // Same read Summit Pack already makes for every role; a bind can trail its quote, so the logged_at net is wide.
  const feedKey = `${agencyId}|${monthKey}|${refresh}`;
  const [feed, setFeed] = useState<{ key: string; policies: GameplanPolicy[] } | null>(null);
  useEffect(() => {
    if (!agencyId) return;
    let cancelled = false;
    (async () => {
      const floor = new Date(monthStart.getFullYear(), monthStart.getMonth() - 4, 1);
      const next = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 1);
      const { data, error } = await supabase
        .from("policies")
        .select(POLICY_COLUMNS)
        .eq("agency_id", agencyId)
        .in("status", ["bound", "issued"])
        .gte("logged_at", floor.toISOString())
        .lt("logged_at", next.toISOString())
        .limit(50000);
      if (cancelled) return;
      if (error) console.error("[Gameplan] production feed failed", error);
      setFeed({ key: `${agencyId}|${monthKey}|${refresh}`, policies: (data as GameplanPolicy[] | null) || [] });
    })();
    return () => {
      cancelled = true;
    };
  }, [agencyId, monthKey, monthStart, refresh]);
  const feedReady = feed?.key === feedKey;
  const policies = useMemo(() => (feedReady ? feed!.policies : []), [feedReady, feed]);

  const officeProduction = useMemo(() => productionByMember(policies, monthStart, officeId, getParentLine), [policies, monthStart, officeId, getParentLine]);
  const allProduction = useMemo(() => productionByMember(policies, monthStart, "all", getParentLine), [policies, monthStart, getParentLine]);

  const members = useMemo(
    () => (access === "switcher" ? switcherMembers({ team: roster, officeId, production: officeProduction }) : []),
    [access, roster, officeId, officeProduction]
  );
  const subjectId = resolveGameplanSubject({ access, viewerId, requestedId, allowedIds: members.map((m) => m.id) });
  const subject: (GameplanMember & TargetProfile) | null = subjectId ? roster.find((m) => m.id === subjectId) ?? null : null;
  const isSelf = subjectId === viewerId;
  const showCommission = !!subjectId && canViewGameplanCommission({ access, viewerId, subjectId, canViewTeamComm });

  // The subject's own month: activity counts, commission feed (issued this month + still bound), plan, bonuses.
  const subjectKey = `${subjectId}|${subject?.comp_plan_id ?? ""}|${monthKey}|${showCommission}|${excludeVul}|${refresh}`;
  const [subjectData, setSubjectData] = useState<SubjectData | null>(null);
  useEffect(() => {
    if (!agencyId || !subjectId) return;
    let cancelled = false;
    const key = `${subjectId}|${subject?.comp_plan_id ?? ""}|${monthKey}|${showCommission}|${excludeVul}|${refresh}`;
    (async () => {
      const next = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 1);
      const range = [monthStart.toISOString(), next.toISOString()] as const;
      const countActs = (types: string[]) =>
        supabase.from("activities").select("id", { count: "exact", head: true })
          .eq("agency_id", agencyId).eq("user_id", subjectId).in("activity_type", types)
          .gte("logged_at", range[0]).lt("logged_at", range[1]);
      const commissionFeed = () =>
        supabase.from("policies").select(`id, ${POLICY_COLUMNS}`)
          .eq("agency_id", agencyId).eq("user_id", subjectId)
          .or(`status.eq.bound,and(status.eq.issued,issued_at.gte."${range[0]}",issued_at.lt."${range[1]}")`)
          .limit(20000);
      const planLoad = () => supabase.from("comp_plans").select("id, name, rules").eq("id", subject?.comp_plan_id as string).maybeSingle();
      const bonusLoad = () => supabase.from("manual_bonuses").select("amount, logged_at")
        .eq("agency_id", agencyId).eq("user_id", subjectId).gte("logged_at", range[0]).lt("logged_at", range[1]);

      const [touches, quotes, feedRes, planRes, bonusRes] = await Promise.all([
        countActs(["touchpoint"]),
        countActs(["quote", "complex_res"]),
        showCommission ? commissionFeed() : Promise.resolve({ data: [], error: null }),
        showCommission && subject?.comp_plan_id ? planLoad() : Promise.resolve({ data: null, error: null }),
        showCommission ? bonusLoad() : Promise.resolve({ data: [], error: null }),
      ]);
      if (cancelled) return;
      for (const [label, res] of [["touches", touches], ["quotes", quotes], ["commission feed", feedRes], ["comp plan", planRes], ["bonuses", bonusRes]] as const) {
        if (res.error) console.error(`[Gameplan] ${label} load failed`, res.error);
      }
      const rows = ((feedRes.data as GameplanPolicy[] | null) || []).filter((p) => !(excludeVul && isVariableUniversalLife(p.product_line || "")));
      const plan = planRes.data as { name: string; rules: CompPlanRules } | null;
      setSubjectData({
        key,
        touches: touches.count ?? 0,
        quotes: quotes.count ?? 0,
        commissionPolicies: rows,
        plan: plan ? { name: plan.name, rules: plan.rules || {} } : null,
        manualBonusTotal: ((bonusRes.data as { amount: number | string }[] | null) || []).reduce((s, b) => s + (Number(b.amount) || 0), 0),
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [agencyId, subjectId, subject?.comp_plan_id, monthKey, monthStart, showCommission, excludeVul, refresh]);
  const subjectReady = subjectData?.key === subjectKey;
  const sd = subjectReady ? subjectData : null;

  const activeProducerCount = useMemo(() => roster.filter((m) => m.role === "producer" && !m.is_archived).length, [roster]);
  const targets = useMemo(
    () =>
      resolveGameplanTargets({
        member: subject,
        agency: agencySettings,
        rules: sd?.plan?.rules ?? null,
        activeProducerCount,
        totalWorkdays: pace.totalWorkdays,
        lines,
      }),
    [subject, agencySettings, sd?.plan?.rules, activeProducerCount, pace.totalWorkdays, lines]
  );

  const mine = subjectId ? allProduction.get(subjectId) : undefined;
  const funnel = useMemo(() => {
    const apps = buildGoalBar({ key: "apps", label: "Bound Production", unit: "count", current: mine?.apps ?? 0, target: targets.apps.value, source: targets.apps.source }, pace);
    const premium = buildGoalBar({ key: "premium", label: "Bound Premium", unit: "currency", current: mine?.premium ?? 0, target: targets.premium.value, source: targets.premium.source }, pace);
    const touches = buildGoalBar({ key: "touches", label: "Activities (Outbound)", unit: "count", current: sd?.touches ?? 0, target: targets.touches.value, source: targets.touches.source }, pace);
    const quotes = buildGoalBar({ key: "quotes", label: "Quotes", unit: "count", current: sd?.quotes ?? 0, target: targets.quotes.value, source: targets.quotes.source }, pace);
    return { touches, quotes, apps, premium };
  }, [mine, sd?.touches, sd?.quotes, targets, pace]);

  const lineBars = useMemo(
    () =>
      lines
        .map((line) =>
          buildGoalBar(
            { key: `line:${line}`, label: lineLabel(line), unit: "count", current: mine?.byLine[line]?.apps ?? 0, target: targets.lines[line]?.value ?? 0, source: targets.lines[line]?.source ?? "baseline" },
            pace
          )
        )
        .filter((b) => b.target > 0 || b.current > 0),
    [lines, mine, targets, pace]
  );

  const commission = useMemo(() => {
    if (!sd || !showCommission || !subjectId) return null;
    return buildGameplanCommission({
      policies: sd.commissionPolicies,
      monthStart,
      userId: subjectId,
      rules: sd.plan?.rules ?? null,
      planName: sd.plan?.name ?? null,
      manualBonusTotal: sd.manualBonusTotal,
      getParentLine,
    });
  }, [sd, showCommission, subjectId, monthStart, getParentLine]);

  const viewer = { id: viewerId, role: profile?.role };
  const leaderboard = useMemo(
    () => buildPackLeaderboard({ team: roster, production: officeProduction, viewer: { id: viewerId, role: profile?.role }, focusId: subjectId ?? "", settings: agencySettings ?? {}, officeId }),
    [roster, officeProduction, viewerId, profile?.role, subjectId, agencySettings, officeId]
  );
  const contributionArgs = { team: roster, production: officeProduction, viewer, focusId: subjectId ?? "", settings: agencySettings ?? {}, lines };
  const byProducer = buildContribution({ ...contributionArgs, mode: "producer" });
  const byLine = buildContribution({ ...contributionArgs, mode: "line" });

  if (!access) return null;

  const allGoals = [funnel.touches, funnel.quotes, funnel.apps, funnel.premium, ...lineBars];
  const overall = overallProgress([funnel.apps, funnel.premium], pace);
  const summary = focusSummary(allGoals);
  const catchUp = catchUpFocus(allGoals, pace);
  const win = closestWin(allGoals);
  const conversion = quoteToBind(sd?.quotes ?? 0, mine?.apps ?? 0);
  const firstName = subject?.first_name || memberName(subject).split(" ")[0];
  const possessive = isSelf ? "your" : `${firstName}'s`;
  const officeLabel = officeId === "all" ? "All Locations" : offices?.find((o) => o.id === officeId)?.name || "Selected Location";
  const monthLabel = monthStart.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const showCustomize = !!subjectId && (canCustomizeTargets({ access, canManageSettings }) || (demo && access === "switcher"));

  const startSpar = () => {
    const weakest = [...lineBars].sort((a, b) => a.pct - b.pct)[0];
    const parent = weakest ? weakest.key.slice(5) : "Auto";
    const productLine = parent === "Health" ? "Life" : SPAR_LINES.includes(parent) ? parent : "Commercial";
    const avg = mine && mine.apps > 0 ? Math.round(mine.premium / mine.apps) : 0;
    const notes = conversion.lagging && conversion.rate !== null
      ? `Gameplan focus: quote-to-bind is ${Math.round(conversion.rate * 100)}% this month. Practice closing a ${lineLabel(parent)} quote.`
      : `Gameplan focus: close the gap on ${weakest ? weakest.label : "bound production"} this month.`;
    onStartSpar({ productLine, premiumAmount: avg, notes });
  };

  const openCustomize = () => {
    if (demo) {
      notifyDemoBlocked();
      return;
    }
    setCustomizing(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-gray-900 dark:text-slate-100">{access === "self" ? "My Gameplan" : "Gameplan"}</h1>
          <p className={`text-sm font-semibold ${MUTED}`}>
            {isSelf ? "Your" : `${firstName}'s`} daily execution plan • {monthLabel}
            {access === "switcher" ? ` • ${officeLabel}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1 flex items-center gap-1">
              <CalendarRange size={12} aria-hidden /> View Month
            </span>
            <input
              type="month"
              value={monthKey}
              onChange={(e) => e.target.value && setMonthKey(e.target.value)}
              className="p-2 rounded-xl text-sm font-bold bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-sm"
            />
          </label>
          {showCustomize && (
            <button
              type="button"
              onClick={openCustomize}
              className="inline-flex items-center gap-1.5 rounded-xl border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm font-bold text-gray-800 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-700 shadow-sm"
            >
              <SlidersHorizontal size={14} aria-hidden /> Customize Targets
            </button>
          )}
        </div>
      </div>

      {access === "switcher" && <GameplanSwitcher members={members} subjectId={subjectId} viewerId={viewerId} onChange={setRequestedId} />}

      {!subjectId ? (
        <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl p-8 text-center">
          <p className="text-sm font-semibold text-gray-700 dark:text-slate-300">No active producers in {officeLabel}. Pick another Location to see a Gameplan.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-6">
            <PaceOverview
              overall={overall}
              funnel={[funnel.touches, funnel.quotes, funnel.apps]}
              premiumNote={`${formatMoney(funnel.premium.current)} of ${formatMoney(funnel.premium.target)} premium (${Math.round(funnel.premium.pct)}%)`}
              pace={pace}
              subjectLabel={isSelf ? "Your" : `${firstName}'s`}
            />
            <CommissionVoucherCard commission={commission} loading={!sd} restricted={!showCommission} possessive={possessive} monthLabel={monthLabel} />
          </div>

          <FocusToday
            summary={summary}
            gate={commission?.gate ?? null}
            gateHidden={!showCommission || !commission}
            catchUp={catchUp}
            win={win}
            conversion={conversion}
            possessive={possessive}
            workdays={pace.catchUpWorkdays}
            onSpar={startSpar}
          />

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <LineGoals bars={lineBars} workdays={pace.catchUpWorkdays} />
            <OfficePanel byProducer={byProducer} byLine={byLine} leaderboard={leaderboard} officeLabel={officeLabel} />
          </div>
        </>
      )}

      {customizing && subjectId && (
        <CustomizeTargetsModal
          producerName={memberName(subject)}
          initial={draftFromTargets(targets, pace.totalWorkdays)}
          productionDays={workdaysPerWeek}
          onClose={() => setCustomizing(false)}
          onSave={async (fields) => {
            await onSaveTargets(subjectId, fields);
            setRefresh((r) => r + 1);
            showToast?.(`Targets saved for ${memberName(subject)}.`);
          }}
        />
      )}
    </div>
  );
}
