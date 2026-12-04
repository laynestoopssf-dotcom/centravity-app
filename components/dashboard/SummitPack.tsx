"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Mountain, TrendingUp } from "lucide-react";
import { supabase } from "../../utils/supabase";
import { isOwnerLevelRole } from "../../utils/roles";
import {
  SUMMIT_EMPTY_COPY,
  chaseFor,
  formatChasePill,
  formatPackLeader,
  formatSegmentTooltip,
  formatSummitValue,
  packLeaderFor,
  resolveChaseTarget,
  summitShares,
  type ChasePill,
  type SummitEntry,
  type SummitMetric,
} from "../../utils/summitChaseMath";

// =============================================================================
// Summit Pack - the Team Scoreboard's compact "Share of the Summit" bar (each producer's slice of the period's
// bound production, scaled to the team goal) plus "Next Rung" chase pills. Follows the Scoreboard's
// Daily/Weekly/Monthly toggle and Location filter; Owner rows only join when owner_visible_on_leaderboards is
// on. All ranking / tie / gap math lives in utils/summitChaseMath.ts.
// =============================================================================

type Timeframe = "daily" | "weekly" | "monthly";

// Saturated fills read on both the white and slate-900 card; white text never sits on them.
const SEGMENT_COLORS = [
  "bg-blue-500",
  "bg-emerald-500",
  "bg-amber-500",
  "bg-violet-500",
  "bg-rose-500",
  "bg-cyan-500",
  "bg-lime-500",
  "bg-fuchsia-500",
  "bg-orange-500",
  "bg-teal-500",
  "bg-indigo-500",
  "bg-pink-500",
];

const PERIOD_LABEL: Record<Timeframe, string> = { daily: "Today", weekly: "This Week", monthly: "This Month" };

function periodRange(timeframe: Timeframe, now = new Date()): { start: Date; end: Date } {
  if (timeframe === "monthly") return { start: new Date(now.getFullYear(), now.getMonth(), 1), end: new Date(now.getFullYear(), now.getMonth() + 1, 1) };
  if (timeframe === "weekly") {
    // Monday-start week, same as fetchDashboardData / the Production Roster.
    const dow = now.getDay();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow + (dow === 0 ? -6 : 1));
    const end = new Date(start);
    end.setDate(start.getDate() + 7);
    return { start, end };
  }
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start);
  end.setDate(start.getDate() + 1);
  return { start, end };
}

// Same goal math as DashboardTab's getTargets(), summed over the participants (no per-person defaults, so an
// agency without goals gets the normalized bar instead of a made-up summit).
function periodGoal(members: any[], timeframe: Timeframe, metric: SummitMetric): number {
  return members.reduce((sum, m) => {
    if (metric === "apps") {
      const v = timeframe === "daily" ? m.daily_target_bound : timeframe === "weekly" ? m.weekly_target_bound : m.monthly_target_bound;
      return sum + (Number(v) || 0);
    }
    const monthly = Number(m.monthly_target_premium) || 0;
    return sum + (timeframe === "daily" ? monthly / 20 : timeframe === "weekly" ? monthly / 4 : monthly);
  }, 0);
}

const PILL_TONES: Record<ChasePill["kind"] | "pack", string> = {
  leader: "bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-300",
  pack: "bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-300",
  chasing: "bg-indigo-50 dark:bg-indigo-500/10 border-indigo-200 dark:border-indigo-500/30 text-indigo-800 dark:text-indigo-300",
  empty: "bg-gray-50 dark:bg-slate-800 border-gray-200 dark:border-slate-700 text-gray-600 dark:text-slate-300",
  unranked: "bg-gray-50 dark:bg-slate-800 border-gray-200 dark:border-slate-700 text-gray-600 dark:text-slate-300",
};

export default function SummitPack({
  profile,
  team,
  agencySettings,
  timeframe,
  officeId,
  selectedProducer,
  refreshSignal,
}: {
  profile: any;
  team: any[];
  agencySettings: any;
  timeframe: Timeframe;
  officeId: string;
  selectedProducer: string;
  refreshSignal?: unknown;
}) {
  const [metric, setMetric] = useState<SummitMetric>("apps");
  const [rows, setRows] = useState<{ user_id: string; premium_amount: number | string | null }[] | null>(null);
  const [activeSegment, setActiveSegment] = useState<string | null>(null);

  const ownerVisible = agencySettings?.owner_visible_on_leaderboards === true;
  const participants = useMemo(
    () =>
      (team || [])
        .filter((m: any) => !m.is_archived && m.role !== "service" && m.role !== "bookkeeper")
        .filter((m: any) => officeId === "all" || m.office_id === officeId)
        .filter((m: any) => ownerVisible || !isOwnerLevelRole(m.role))
        .sort((a: any, b: any) => `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)),
    [team, officeId, ownerVisible]
  );
  const participantKey = participants.map((m: any) => m.id).join(",");

  useEffect(() => {
    if (!profile?.agency_id) return;
    let cancelled = false;
    (async () => {
      const { start, end } = periodRange(timeframe);
      // Wider SQL net, exact bind-date filter client-side (a quote can sit for weeks before binding).
      const floor = new Date(start);
      floor.setDate(floor.getDate() - 60);
      const { data, error } = await supabase
        .from("policies")
        .select("user_id, premium_amount, logged_at, written_at, bound_at")
        .eq("agency_id", profile.agency_id)
        .in("status", ["bound", "issued"])
        .gte("logged_at", floor.toISOString())
        .limit(20000);
      if (cancelled) return;
      if (error) {
        console.error("[SummitPack] fetch failed", error);
        setRows([]);
        return;
      }
      setRows(
        (data || []).filter((p: any) => {
          const d = new Date(p.bound_at || p.written_at || p.logged_at);
          return d >= start && d < end;
        })
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [profile?.agency_id, timeframe, refreshSignal]);

  // Stealth mode hides teammates' names from non-managers (same rule as Agency MTD / Weekly Rank).
  const stealth = agencySettings?.stealth_mode_active === true && profile?.role !== "owner" && profile?.role !== "manager";
  const entries: SummitEntry[] = useMemo(() => {
    const totals = new Map<string, { apps: number; premium: number }>();
    for (const p of rows || []) {
      const t = totals.get(p.user_id) ?? { apps: 0, premium: 0 };
      t.apps += 1;
      t.premium += Number(p.premium_amount) || 0;
      totals.set(p.user_id, t);
    }
    return participants.map((m: any, i: number) => ({
      id: m.id,
      name: stealth && m.id !== profile?.id ? `Producer ${String.fromCharCode(65 + (i % 26))}` : m.first_name || m.last_name || "Teammate",
      apps: totals.get(m.id)?.apps ?? 0,
      premium: totals.get(m.id)?.premium ?? 0,
    }));
    // participantKey stands in for `participants` identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, participantKey, stealth, profile?.id]);

  const colorById = useMemo(() => new Map(participants.map((m: any, i: number) => [m.id, SEGMENT_COLORS[i % SEGMENT_COLORS.length]])), [participants]);
  const goal = periodGoal(participants, timeframe, metric);
  const shares = summitShares(entries, metric, goal);
  const target = resolveChaseTarget({ selectedProducer, viewerId: profile?.id, participantIds: entries.map((e) => e.id) });
  const targetName = target.mode === "chase" ? (target.targetId === profile?.id ? "Your" : `${entries.find((e) => e.id === target.targetId)?.name}'s`) : null;

  const pills: { key: string; tone: keyof typeof PILL_TONES; text: string; icon: "mountain" | "trend" }[] = [];
  if (target.mode === "chase") {
    for (const m of ["apps", "premium"] as const) {
      const pill = chaseFor(entries, target.targetId, m);
      pills.push({ key: m, tone: pill.kind, text: formatChasePill(pill), icon: pill.kind === "leader" ? "mountain" : "trend" });
    }
  } else {
    const appsLeader = packLeaderFor(entries, "apps");
    if (!appsLeader) pills.push({ key: "empty", tone: "empty", text: SUMMIT_EMPTY_COPY, icon: "mountain" });
    else {
      pills.push({ key: "apps", tone: "pack", text: formatPackLeader(appsLeader), icon: "mountain" });
      pills.push({ key: "premium", tone: "pack", text: formatPackLeader(packLeaderFor(entries, "premium")), icon: "mountain" });
    }
  }

  const active = shares.segments.find((s) => s.id === activeSegment) ?? null;
  let offset = 0;
  const positioned = shares.segments.map((s) => {
    const left = offset + s.width / 2;
    offset += s.width;
    return { ...s, center: left };
  });
  const activeCenter = positioned.find((s) => s.id === activeSegment)?.center ?? 50;

  if (!participants.length) return null;

  const scaleLabel = shares.scaledToGoal
    ? `${formatSummitValue(metric, shares.total)} of ${formatSummitValue(metric, goal)} ${metric === "apps" ? "Apps" : "Premium"} goal (${Math.round(shares.goalPct ?? 0)}%)`
    : "Share of team total";

  return (
    <section aria-label="Summit Pack" className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl px-5 py-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Mountain size={16} className="text-indigo-600 dark:text-indigo-400" aria-hidden />
          <h3 className="text-xs font-black uppercase tracking-wider text-gray-800 dark:text-slate-200">Share of the Summit</h3>
          <span className="text-[11px] font-semibold text-gray-500 dark:text-slate-400">
            {PERIOD_LABEL[timeframe]} · {scaleLabel}
          </span>
        </div>
        <div role="group" aria-label="Summit metric" className="flex bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 p-0.5 rounded-lg">
          {(["apps", "premium"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={metric === m}
              onClick={() => setMetric(m)}
              className={`px-3 py-1 text-[11px] font-bold rounded-md transition-colors ${metric === m ? "bg-white dark:bg-slate-900 shadow-sm text-indigo-700 dark:text-indigo-300" : "text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200"}`}
            >
              {m === "apps" ? "Apps" : "Premium"}
            </button>
          ))}
        </div>
      </div>

      {rows === null ? (
        <div className="h-4 w-full rounded-full bg-gray-100 dark:bg-slate-800 animate-pulse" />
      ) : shares.total <= 0 ? (
        <p className="text-sm font-semibold text-gray-600 dark:text-slate-300">{SUMMIT_EMPTY_COPY}</p>
      ) : (
        <div className="relative pt-1">
          {active && (
            <div
              id="summit-tooltip"
              role="tooltip"
              className="absolute -top-8 z-10 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-bold text-white shadow-lg pointer-events-none"
              style={{ left: `${Math.min(85, Math.max(15, activeCenter))}%` }}
            >
              {formatSegmentTooltip(active, metric)}
            </div>
          )}
          <div className="flex h-4 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800" role="group" aria-label={`Share of the Summit by ${metric === "apps" ? "Apps" : "Premium"}`}>
            {positioned.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-label={formatSegmentTooltip(s, metric)}
                aria-describedby={activeSegment === s.id ? "summit-tooltip" : undefined}
                onMouseEnter={() => setActiveSegment(s.id)}
                onMouseLeave={() => setActiveSegment((cur) => (cur === s.id ? null : cur))}
                onFocus={() => setActiveSegment(s.id)}
                onBlur={() => setActiveSegment((cur) => (cur === s.id ? null : cur))}
                className={`h-full border-r-2 border-white dark:border-slate-900 last:border-r-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-900 dark:focus-visible:ring-white transition-opacity ${colorById.get(s.id) ?? "bg-blue-500"} ${activeSegment && activeSegment !== s.id ? "opacity-60" : "opacity-100"}`}
                style={{ width: `${s.width}%` }}
              />
            ))}
          </div>
          <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1" aria-hidden>
            {shares.segments.map((s) => (
              <li key={s.id} className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-600 dark:text-slate-300">
                <span className={`inline-block h-2 w-2 rounded-full ${colorById.get(s.id) ?? "bg-blue-500"}`} />
                {s.name} · {Math.round(s.share)}%
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {targetName && <span className="text-[10px] font-black uppercase tracking-wider text-gray-500 dark:text-slate-400">{targetName} Next Rung</span>}
        {pills.map((p) => (
          <span key={p.key} className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${PILL_TONES[p.tone]}`}>
            {p.icon === "trend" ? <TrendingUp size={12} aria-hidden /> : p.tone === "leader" ? <Mountain size={12} aria-hidden /> : null}
            {p.text}
          </span>
        ))}
      </div>
    </section>
  );
}
