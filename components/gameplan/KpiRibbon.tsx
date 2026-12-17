"use client";

import React, { useState } from "react";
import { ChevronDown, Gauge, Hourglass, Lock, TrendingUp, Trophy, Wallet } from "lucide-react";
import { benchmarkLabel, formatGateCopy, formatMoney, type GameplanCommission, type OverallProgress, type WorkdayPace } from "../../utils/gameplanMath";
import { CARD, EYEBROW, MUTED, STATUS_FILL, BenchmarkTick, StatusPill } from "./gameplanUi";

const TILE = `${CARD} p-4 flex flex-col gap-2 min-w-0`;
const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

const BASIS_COPY: Record<NonNullable<OverallProgress["basis"]>, string> = {
  items_and_premium: "Bound items + premium attainment",
  items: "Bound items attainment",
  premium: "Bound premium attainment",
};

function TileHead({ icon, label, tone }: { icon: React.ReactNode; label: string; tone: string }) {
  return <p className={`flex items-center gap-1.5 ${EYEBROW} ${tone}`}>{icon} {label}</p>;
}

/** One segment per workday; segments fill with attainment, the tick marks the Day N Benchmark. */
function SegmentedPace({ overall, pace }: { overall: OverallProgress; pace: WorkdayPace }) {
  const segments = Math.max(1, Math.min(31, pace.totalWorkdays));
  const filled = (Math.min(100, Math.max(0, overall.pct)) / 100) * segments;
  return (
    <div className="relative pt-1">
      <div className="flex gap-px" aria-hidden>
        {Array.from({ length: segments }, (_, i) => (
          <div key={i} className="relative h-3 flex-1 overflow-hidden first:rounded-l-full last:rounded-r-full bg-gray-100 dark:bg-slate-800">
            <div className={`absolute inset-y-0 left-0 ${STATUS_FILL[overall.status]}`} style={{ width: `${Math.min(1, Math.max(0, filled - i)) * 100}%` }} />
          </div>
        ))}
      </div>
      <BenchmarkTick pct={pace.expectedPacePct} title={benchmarkLabel(pace)} />
    </div>
  );
}

function PaceIndexTile({ overall, pace }: { overall: OverallProgress; pace: WorkdayPace }) {
  const workdayCopy = pace.isFutureMonth
    ? `${pace.totalWorkdays} workdays this month`
    : pace.isPastMonth
      ? `Month closed • ${pace.totalWorkdays} workdays`
      : `Workday ${pace.elapsedWorkdays} of ${pace.totalWorkdays} • ${pace.catchUpWorkdays} left`;
  return (
    <section aria-label="Workday Pace Index" className={TILE}>
      <TileHead icon={<Gauge size={13} aria-hidden />} label="Workday Pace Index" tone="text-emerald-700 dark:text-emerald-300" />
      {overall.basis ? (
        <>
          <div className="flex items-end justify-between gap-2">
            <p className="text-3xl font-black tabular-nums text-gray-900 dark:text-slate-100">{Math.round(overall.pct)}%</p>
            <StatusPill status={overall.status} />
          </div>
          <SegmentedPace overall={overall} pace={pace} />
          <p className="flex items-center gap-1.5 text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
            <span className="inline-block h-3 w-0.5 rounded-full bg-indigo-700 dark:bg-indigo-300" aria-hidden /> {benchmarkLabel(pace)}
          </p>
          <p className={`text-[11px] font-semibold ${MUTED}`}>{workdayCopy} • {BASIS_COPY[overall.basis]}</p>
        </>
      ) : (
        <>
          <p className="text-sm font-bold text-gray-900 dark:text-slate-100">No production target set</p>
          <p className={`text-[11px] font-semibold ${MUTED}`}>{workdayCopy} • set bound items or premium in Customize Targets.</p>
        </>
      )}
    </section>
  );
}

function PrivateTile({ label, icon, tone }: { label: string; icon: React.ReactNode; tone: string }) {
  return (
    <section aria-label={label} className={TILE}>
      <TileHead icon={icon} label={label} tone={tone} />
      <p className={`flex items-center gap-1.5 text-sm font-semibold ${MUTED}`}>
        <Lock size={14} aria-hidden /> Commission details are private to this producer
      </p>
    </section>
  );
}

function SkeletonTile({ label, icon, tone }: { label: string; icon: React.ReactNode; tone: string }) {
  return (
    <section aria-label={label} className={TILE}>
      <TileHead icon={icon} label={label} tone={tone} />
      <div className="h-8 w-28 rounded-lg bg-gray-100 dark:bg-slate-800 animate-pulse" />
      <div className="h-3 w-40 rounded bg-gray-100 dark:bg-slate-800 animate-pulse" />
    </section>
  );
}

function IssuedPayTile({ commission }: { commission: GameplanCommission }) {
  const [open, setOpen] = useState(false);
  const { result, momentum, changes } = commission;
  return (
    <section aria-label="Issued Pay MTD" className={TILE}>
      <TileHead icon={<Wallet size={13} aria-hidden />} label="Issued Pay MTD" tone="text-emerald-700 dark:text-emerald-300" />
      <p className="text-3xl font-black tabular-nums text-emerald-700 dark:text-emerald-300">{formatMoney(commission.earned)}</p>
      <p className={`text-[11px] font-semibold ${MUTED}`}>
        {commission.issuedApps} {commission.issuedApps === 1 ? "policy" : "policies"} issued
        {result.isLocked ? " • locked until the unlock gate is met" : result.bonusTotal > 0 ? ` • incl. ${formatMoney(result.bonusTotal)} bonuses` : !commission.planName ? " • no comp plan assigned" : ""}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
          <TrendingUp size={12} aria-hidden />
          {momentum.amount > 0
            ? `+${formatMoney(momentum.amount)} issued ${momentum.label}`
            : momentum.policies > 0
              ? `${momentum.policies} issued ${momentum.label} • still locked`
              : `No new issued pay ${momentum.label}`}
        </span>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/10"
        >
          Recent Policy Activity <ChevronDown size={13} className={`transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
      </div>
      {open && (
        <ul className="divide-y divide-gray-200 dark:divide-slate-800 rounded-xl border border-gray-200 dark:border-slate-800">
          {changes.length === 0 ? (
            <li className={`px-3 py-2 text-[11px] font-semibold ${MUTED}`}>No issued or bound movements in the last 7 days.</li>
          ) : (
            changes.map((c, i) => (
              <li key={`${c.kind}-${c.at}-${i}`} className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]">
                <span className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`shrink-0 rounded-full border px-1.5 text-[9px] font-black uppercase ${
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
                    <span className={c.kind === "issued" ? "ml-1.5 font-bold text-emerald-700 dark:text-emerald-300" : `ml-1.5 font-semibold ${MUTED}`}>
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

export default function KpiRibbon({
  overall,
  pace,
  commission,
  loading,
  restricted,
  possessive,
  monthLabel,
}: {
  overall: OverallProgress;
  pace: WorkdayPace;
  commission: GameplanCommission | null;
  loading: boolean;
  /** The viewer may not see this producer's commission math. */
  restricted: boolean;
  /** "your" / "Alex's" */
  possessive: string;
  monthLabel: string;
}) {
  const pendingHead = { label: "90-Day Pending Hopper", icon: <Hourglass size={13} aria-hidden />, tone: "text-sky-700 dark:text-sky-300" };
  const bonusHead = { label: "Uncaptured Tier Bonus", icon: <Trophy size={13} aria-hidden />, tone: "text-indigo-700 dark:text-indigo-300" };
  const issuedHead = { label: "Issued Pay MTD", icon: <Wallet size={13} aria-hidden />, tone: "text-emerald-700 dark:text-emerald-300" };
  const ready = !restricted && !loading && !!commission;
  const gate = commission?.gate ?? null;
  const noPlan = !commission?.planName;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className={`${EYEBROW} ${MUTED}`}>Workday Pace</p>
        <p className={`${EYEBROW} ${MUTED}`}>
          Comp &amp; Tier Potential • {monthLabel}
          {ready && commission?.planName ? ` • ${commission.planName} • ${commission.tierLabel}` : ""}
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <PaceIndexTile overall={overall} pace={pace} />
        {restricted ? (
          <>
            <PrivateTile {...issuedHead} />
            <PrivateTile {...pendingHead} />
            <PrivateTile {...bonusHead} />
          </>
        ) : !ready || !commission ? (
          <>
            <SkeletonTile {...issuedHead} />
            <SkeletonTile {...pendingHead} />
            <SkeletonTile {...bonusHead} />
          </>
        ) : (
          <>
            <IssuedPayTile commission={commission} />
            <section aria-label={pendingHead.label} className={TILE}>
              <TileHead {...pendingHead} />
              <p className="text-3xl font-black tabular-nums text-gray-900 dark:text-slate-100">{formatMoney(commission.pending)}</p>
              <p className={`text-[11px] font-semibold ${MUTED}`}>
                {commission.pendingApps} bound {commission.pendingApps === 1 ? "policy" : "policies"} awaiting issue
                {commission.pendingExcludedApps > 0 ? ` • ${commission.pendingExcludedApps} older than 90 days` : ""}
              </p>
            </section>
            <section aria-label={bonusHead.label} className={TILE}>
              <TileHead {...bonusHead} />
              <p className="text-3xl font-black tabular-nums text-indigo-700 dark:text-indigo-300">{gate ? formatMoney(gate.upside) : "$0"}</p>
              <p className="text-[11px] font-semibold text-gray-700 dark:text-slate-300">
                {gate ? formatGateCopy(gate, possessive) : noPlan ? "Assign a comp plan to see tier upside" : "Top tier reached — every gate is unlocked"}
              </p>
              {gate && <p className={`text-[11px] font-semibold ${MUTED}`}>{gate.label}</p>}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
