// Summit Pack math for the Team Scoreboard: "Share of the Summit" bar segments and "Next Rung" chase pills.
// Pure (no React / Supabase) so scripts/verify can drive every edge case: #1, #2+, ties, all-zero, owner hidden.

export type SummitMetric = "apps" | "premium";

export interface SummitEntry {
  id: string;
  name: string;
  apps: number;
  premium: number;
}

export interface RankedEntry extends SummitEntry {
  value: number;
  /** Competition rank: 1 + the number of entries strictly ahead (ties share a rank: 1, 1, 3). */
  rank: number;
  tied: boolean;
}

const valueOf = (e: SummitEntry, metric: SummitMetric) => {
  const v = Number(metric === "apps" ? e.apps : e.premium);
  return Number.isFinite(v) && v > 0 ? v : 0;
};

export function rankSummit(entries: SummitEntry[], metric: SummitMetric): RankedEntry[] {
  const withValue = entries.map((e) => ({ ...e, value: valueOf(e, metric) }));
  withValue.sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  return withValue.map((e) => ({
    ...e,
    rank: 1 + withValue.filter((o) => o.value > e.value).length,
    tied: withValue.some((o) => o.id !== e.id && o.value === e.value),
  }));
}

// ---- Share of the Summit ------------------------------------------------------------------------------

export interface SummitSegment {
  id: string;
  name: string;
  apps: number;
  premium: number;
  value: number;
  /** % of the team's total for the metric (tooltip). */
  share: number;
  /** % of the bar's width. */
  width: number;
}

export interface SummitShares {
  segments: SummitSegment[];
  total: number;
  /** goal when it's > 0 (grown to the total once the team passes it), else the team total. */
  denominator: number;
  scaledToGoal: boolean;
  /** total / goal x 100 when scaled to a goal, else null. */
  goalPct: number | null;
  /** Unfilled bar width (the climb left to the goal). */
  remainderWidth: number;
}

export function summitShares(entries: SummitEntry[], metric: SummitMetric, goal: number): SummitShares {
  const ranked = rankSummit(entries, metric).filter((e) => e.value > 0);
  const total = ranked.reduce((s, e) => s + e.value, 0);
  const scaledToGoal = Number.isFinite(goal) && goal > 0;
  const denominator = scaledToGoal ? Math.max(goal, total) : total;
  const segments = ranked.map((e) => ({
    id: e.id,
    name: e.name,
    apps: valueOf(e, "apps"),
    premium: valueOf(e, "premium"),
    value: e.value,
    share: total > 0 ? (e.value / total) * 100 : 0,
    width: denominator > 0 ? (e.value / denominator) * 100 : 0,
  }));
  const filled = segments.reduce((s, e) => s + e.width, 0);
  return {
    segments,
    total,
    denominator,
    scaledToGoal,
    goalPct: scaledToGoal ? (total / goal) * 100 : null,
    remainderWidth: total > 0 ? Math.max(0, 100 - filled) : 100,
  };
}

// ---- Next Rung ----------------------------------------------------------------------------------------

export type ChasePill =
  | { kind: "empty"; metric: SummitMetric }
  | { kind: "unranked"; metric: SummitMetric }
  | { kind: "leader"; metric: SummitMetric; value: number; lead: number; runnerUp: RankedEntry[]; coLeaders: RankedEntry[] }
  | { kind: "chasing"; metric: SummitMetric; rank: number; tied: boolean; value: number; gap: number; nextRung: RankedEntry[]; nextRank: number };

export function chaseFor(entries: SummitEntry[], targetId: string, metric: SummitMetric): ChasePill {
  const ranked = rankSummit(entries, metric);
  const me = ranked.find((e) => e.id === targetId);
  if (!me) return { kind: "unranked", metric };
  if (ranked[0].value <= 0) return { kind: "empty", metric };

  if (me.rank === 1) {
    const coLeaders = ranked.filter((e) => e.id !== me.id && e.value === me.value);
    const below = ranked.filter((e) => e.value < me.value);
    const runnerUpValue = below.length ? below[0].value : 0;
    return {
      kind: "leader",
      metric,
      value: me.value,
      lead: coLeaders.length ? 0 : me.value - runnerUpValue,
      runnerUp: coLeaders.length ? [] : below.filter((e) => e.value === runnerUpValue && e.value > 0),
      coLeaders,
    };
  }
  // The next rung is the lowest value still strictly ahead of the target.
  const ahead = ranked.filter((e) => e.value > me.value);
  const nextValue = ahead[ahead.length - 1].value;
  const nextRung = ahead.filter((e) => e.value === nextValue);
  return { kind: "chasing", metric, rank: me.rank, tied: me.tied, value: me.value, gap: nextValue - me.value, nextRung, nextRank: nextRung[0].rank };
}

export interface PackLeader {
  metric: SummitMetric;
  leaders: RankedEntry[];
  value: number;
  /** Lead over the next distinct value (0 when tied at the top). */
  lead: number;
}

export function packLeaderFor(entries: SummitEntry[], metric: SummitMetric): PackLeader | null {
  const ranked = rankSummit(entries, metric);
  if (!ranked.length || ranked[0].value <= 0) return null;
  const leaders = ranked.filter((e) => e.rank === 1);
  const next = ranked.find((e) => e.value < ranked[0].value);
  return { metric, leaders, value: ranked[0].value, lead: leaders.length > 1 ? 0 : ranked[0].value - (next?.value ?? 0) };
}

/** Who the chase pills follow: the filtered rep, else the signed-in user when they're on the board, else the Pack Leader. */
export function resolveChaseTarget(input: { selectedProducer: string; viewerId: string | null | undefined; participantIds: string[] }):
  | { mode: "chase"; targetId: string }
  | { mode: "pack" } {
  const { selectedProducer, viewerId, participantIds } = input;
  if (selectedProducer && selectedProducer !== "all") {
    return participantIds.includes(selectedProducer) ? { mode: "chase", targetId: selectedProducer } : { mode: "pack" };
  }
  if (viewerId && participantIds.includes(viewerId)) return { mode: "chase", targetId: viewerId };
  return { mode: "pack" };
}

// ---- Copy ---------------------------------------------------------------------------------------------

const METRIC_LABEL: Record<SummitMetric, string> = { apps: "Apps", premium: "Premium" };

export const formatSummitValue = (metric: SummitMetric, v: number) =>
  metric === "premium" ? `$${Math.round(v).toLocaleString("en-US")}` : Math.round(v).toLocaleString("en-US");

const formatAmount = (metric: SummitMetric, v: number) =>
  metric === "premium" ? `${formatSummitValue("premium", v)} Premium` : `${formatSummitValue("apps", v)} ${Math.round(v) === 1 ? "App" : "Apps"}`;

const names = (list: RankedEntry[]) => {
  if (list.length <= 1) return list[0]?.name ?? "";
  if (list.length === 2) return `${list[0].name} & ${list[1].name}`;
  return `${list[0].name} +${list.length - 1}`;
};

export const SUMMIT_EMPTY_COPY = "No bound production yet this period — first sale takes #1";

export function formatChasePill(pill: ChasePill): string {
  const label = METRIC_LABEL[pill.metric];
  switch (pill.kind) {
    case "empty":
      return `No ${label === "Apps" ? "apps" : "premium"} yet — first sale takes #1`;
    case "unranked":
      return `Not on the ${label} board this period`;
    case "leader":
      if (pill.coLeaders.length) return `Tied #1 in ${label} with ${names(pill.coLeaders)}`;
      if (!pill.runnerUp.length) return `#1 in ${label} · +${formatSummitValue(pill.metric, pill.lead)} ahead of the pack`;
      return `#1 in ${label} · +${formatSummitValue(pill.metric, pill.lead)} ahead of ${names(pill.runnerUp)} (#2)`;
    case "chasing":
      return `${pill.tied ? "Tied " : ""}#${pill.rank} in ${label} · ${formatSummitValue(pill.metric, pill.gap)} behind ${names(pill.nextRung)} (#${pill.nextRank})`;
  }
}

export function formatPackLeader(leader: PackLeader | null): string {
  if (!leader) return SUMMIT_EMPTY_COPY;
  if (leader.leaders.length > 1) return `🏔️ Tied #1 · ${names(leader.leaders)} · ${formatAmount(leader.metric, leader.value)} each`;
  return `🏔️ #1 ${leader.leaders[0].name} · ${formatAmount(leader.metric, leader.value)} (+${formatSummitValue(leader.metric, leader.lead)} ahead of #2)`;
}

/** Tooltip / aria copy for one bar segment: `[Name] · X Apps (Y%) · $Z Premium`; the share follows the active metric. */
export function formatSegmentTooltip(seg: SummitSegment, metric: SummitMetric = "apps"): string {
  const pct = ` (${Math.round(seg.share)}%)`;
  return `${seg.name} · ${formatAmount("apps", seg.apps)}${metric === "apps" ? pct : ""} · ${formatSummitValue("premium", seg.premium)} Premium${metric === "premium" ? pct : ""}`;
}
