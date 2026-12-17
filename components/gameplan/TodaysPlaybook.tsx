"use client";

import React from "react";
import { ClipboardList, Rocket, Swords, Target } from "lucide-react";
import { formatGateCopy, formatGoalValue, formatMoney, type CommissionGate, type FocusSummary, type GoalBar } from "../../utils/gameplanMath";
import { CARD, CardHeader, EYEBROW, MUTED, goalGapCopy } from "./gameplanUi";

const TILE = "rounded-2xl border p-4 flex flex-col gap-2";
const HEAD = "text-sm font-bold text-gray-900 dark:text-slate-100";

function Tile({ icon, title, tone, surface, children }: { icon: React.ReactNode; title: string; tone: string; surface: string; children: React.ReactNode }) {
  return (
    <div className={`${TILE} ${surface}`}>
      <p className={`flex items-center gap-1.5 ${EYEBROW} ${tone}`}>
        {icon} {title}
      </p>
      {children}
    </div>
  );
}

export default function TodaysPlaybook({
  summary,
  gate,
  gateHidden,
  catchUp,
  win,
  conversion,
  possessive,
  workdays,
  onSpar,
}: {
  summary: FocusSummary;
  gate: CommissionGate | null;
  /** Commission math isn't visible to this viewer (or still loading). */
  gateHidden: boolean;
  catchUp: { goal: GoalBar; perWorkday: number; workdays: number } | null;
  win: GoalBar | null;
  conversion: { rate: number | null; lagging: boolean };
  possessive: string;
  workdays: number;
  onSpar: () => void;
}) {
  const hasGoals = summary.total > 0;
  const indigo = "text-indigo-700 dark:text-indigo-300";
  const amber = "text-amber-700 dark:text-amber-300";
  const emerald = "text-emerald-700 dark:text-emerald-300";
  return (
    <section aria-label="Today's Playbook" className={`${CARD} p-5 space-y-4`}>
      <CardHeader icon={<ClipboardList size={16} className="text-emerald-600 dark:text-emerald-400" aria-hidden />} title="Today's Playbook">
        <p className={`text-xs font-semibold ${MUTED}`}>{hasGoals ? `${summary.onTrack} of ${summary.total} paced targets on track` : "No paced targets set yet"}</p>
      </CardHeader>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Tile icon={<Rocket size={13} aria-hidden />} title="Next Tier" tone={indigo} surface="border-indigo-200 dark:border-indigo-500/30 bg-indigo-50 dark:bg-indigo-500/10">
          {gateHidden ? (
            <p className={`text-sm font-semibold ${indigo}`}>Commission tiers are private to this producer.</p>
          ) : gate ? (
            <>
              <p className={HEAD}>{formatGateCopy(gate, possessive)}</p>
              <p className={`text-xs font-semibold ${indigo}`}>{gate.upside > 0 ? `+${formatMoney(gate.upside)} upside on this month's issued book` : gate.label}</p>
            </>
          ) : (
            <p className={HEAD}>Every commission gate is unlocked this month — keep stacking issued business.</p>
          )}
        </Tile>

        <Tile icon={<Target size={13} aria-hidden />} title="Daily Pace Recovery" tone={amber} surface="border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10">
          {catchUp ? (
            <>
              <p className={HEAD}>{catchUp.goal.label}</p>
              <p className={`text-xs font-semibold ${amber}`}>{goalGapCopy(catchUp.goal, catchUp.workdays)}</p>
            </>
          ) : !hasGoals ? (
            <>
              <p className={HEAD}>No targets to pace yet</p>
              <p className={`text-xs font-semibold ${amber}`}>Targets set in Customize Targets show up here with per-workday recovery math.</p>
            </>
          ) : (
            <>
              <p className={HEAD}>Every paced target is at or above its benchmark</p>
              <p className={`text-xs font-semibold ${amber}`}>
                {workdays > 0 ? "Hold today's cadence to stay ahead of the benchmark." : "The month is closed — review it and set next month's targets."}
              </p>
            </>
          )}
        </Tile>

        <Tile
          icon={<Swords size={13} aria-hidden />}
          title={conversion.lagging ? "Quote-to-Bind" : "Closest Target"}
          tone={emerald}
          surface="border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10"
        >
          {conversion.lagging && conversion.rate !== null ? (
            <p className={HEAD}>{Math.round(conversion.rate * 100)}% of quotes are binding this month — sharpen the close.</p>
          ) : win ? (
            <p className={HEAD}>
              {win.label}: {formatGoalValue(win.unit, win.remaining, true)} to go ({Math.round(win.pct)}% there)
            </p>
          ) : (
            <p className={HEAD}>{hasGoals ? "Every target is achieved — raise the bar." : "Keep binding — every item counts toward the floor."}</p>
          )}
          <button
            type="button"
            onClick={onSpar}
            className="mt-auto self-start rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2 dark:focus:ring-offset-slate-900"
          >
            Run 2-Min AI Spar →
          </button>
        </Tile>
      </div>
    </section>
  );
}
