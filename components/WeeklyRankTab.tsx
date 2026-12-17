import React, { useMemo, useState } from "react";
import { Trophy, PhoneCall, FileText, ShieldCheck, Calendar, Users, Shuffle, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import ProfileAvatar from "./ui/ProfileAvatar";
import DownloadPdfButton from "./ui/DownloadPdfButton";
import { canSeeOwnerProduction } from "../utils/ownerVisibility";
import { weekStartsThisYear } from "../utils/dateRanges";

type FunnelKey = "name" | "wTouches" | "wContacts" | "wPivots" | "wQuotes" | "wReviews";
const FUNNEL_COLUMNS: { key: FunnelKey; label: string; title: string; tone: string }[] = [
  { key: "wTouches", label: "Touches", title: "Outbound touches + Inbound calls", tone: "text-blue-700 dark:text-blue-300" },
  { key: "wContacts", label: "Convos", title: "Quoting conversations", tone: "text-emerald-700 dark:text-emerald-300" },
  { key: "wPivots", label: "Pivots", title: "Conversations pivoted to another line of business", tone: "text-amber-700 dark:text-amber-300" },
  { key: "wQuotes", label: "Quotes", title: "Quotes + complex resolutions", tone: "text-purple-700 dark:text-purple-300" },
  { key: "wReviews", label: "Review Asks", title: "Google Review Asks logged from the Scoreboard", tone: "text-teal-700 dark:text-teal-300" },
];

// 3-tier progress bar for the "Pacing Target" columns (Touches, Quotes, Primary leaderboard).
// percent = current / FULL weekly target (the same "x / target" the row displays); a target of 0
// (none set) reads as already complete (100%) rather than dividing by zero.
//   <  50%          -> rose    (red)
//   >= 50% & < 100% -> amber   (yellow)
//   >= 100%         -> emerald (green)
// Width is clamped to 100% so overachieving never overflows the track, while the tier still
// reflects the real (uncapped) percent. Rose-500 / amber-400 / emerald-500 are all mid-to-bright
// tones, so they read clearly on both the light (bg-gray-200) and dark (bg-slate-700, inside
// dark:bg-slate-900 rows) tracks without needing separate dark variants.
const getProgress = (current: number, target: number) => {
  const percent = target > 0 ? (current / target) * 100 : 100;
  const colorClass = percent >= 100 ? "bg-emerald-500" : percent >= 50 ? "bg-amber-400" : "bg-rose-500";
  return { percent, widthPct: Math.min(percent, 100), colorClass };
};

const PacingBar = ({ current, target }: { current: number; target: number }) => {
  const { percent, widthPct, colorClass } = getProgress(current, target);
  return (
    <div
      className="w-16 h-1.5 bg-gray-200 dark:bg-slate-700 rounded-full overflow-hidden"
      title={`${Math.round(percent)}% of weekly target`}
    >
      <div className={`h-full rounded-full transition-all duration-500 ${colorClass}`} style={{ width: `${Math.min(percent, 100)}%` }} />
    </div>
  );
};

// Helper for individual agent WoW
const renderWoW = (current: number, previous: number = 0) => {
  if (previous === 0 && current === 0) return <span className="text-gray-400 dark:text-slate-300 text-xs font-semibold bg-gray-100 dark:bg-slate-700 px-2 py-0.5 rounded-full">--</span>;
  if (previous === 0 && current > 0) return <span className="text-emerald-700 dark:text-emerald-300 text-xs font-bold bg-emerald-100 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 px-2 py-0.5 rounded-full">+100%</span>;
  
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct > 0) return <span className="text-emerald-700 dark:text-emerald-300 text-xs font-bold bg-emerald-100 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 px-2 py-0.5 rounded-full">+{pct}%</span>;
  if (pct < 0) return <span className="text-red-700 dark:text-red-300 text-xs font-bold bg-red-100 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 px-2 py-0.5 rounded-full">{pct}%</span>;
  return <span className="text-gray-500 dark:text-slate-300 text-xs font-semibold bg-gray-100 dark:bg-slate-700 border border-gray-200 dark:border-slate-800 px-2 py-0.5 rounded-full">0%</span>;
};

// Helper for Team-wide Cumulative WoW
const renderTeamWoW = (current: number, previous: number) => {
  if (previous === 0 && current === 0) return null;
  if (previous === 0 && current > 0) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-bold bg-emerald-600 text-white px-2.5 py-1 rounded-lg ml-3 shadow-sm">
        <Users size={12} /> Team: +100% vs last week
      </span>
    );
  }
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct > 0) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-bold bg-emerald-600 text-white px-2.5 py-1 rounded-lg ml-3 shadow-sm">
        <Users size={12} /> Team: +{pct}% vs last week
      </span>
    );
  }
  if (pct < 0) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-bold bg-red-600 text-white px-2.5 py-1 rounded-lg ml-3 shadow-sm">
        <Users size={12} /> Team: {pct}% vs last week
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-bold bg-gray-600 text-white px-2.5 py-1 rounded-lg ml-3 shadow-sm">
      <Users size={12} /> Team: Pace Flat (0%)
    </span>
  );
};

export default function WeeklyRankTab({ weeklyOverviewData, selectedWeekStart, setSelectedWeekStart, profile, agencySettings, officeLabel = "All Locations", exportReady = true }: any) {
  const [funnelSort, setFunnelSort] = useState<{ key: FunnelKey; dir: "asc" | "desc" }>({ key: "wTouches", dir: "desc" });
  // The PDF ranks by the Primary Leaderboard metric until the user picks a funnel sort themselves.
  const [funnelSortTouched, setFunnelSortTouched] = useState(false);

  // Every week of the current year, starting with the week that contains Jan 1.
  const weekOptions = useMemo(() => weekStartsThisYear(), []);

  const formatDate = (date: Date) => {
    return `Week of ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  };

  // Calculate Cumulative Team Stats for Diffs
  const teamCumulative = useMemo(() => {
    let curT = 0, prevT = 0;
    let curQ = 0, prevQ = 0;
    let curB = 0, prevB = 0;
    let curC = 0, curP = 0, curR = 0;

    weeklyOverviewData?.touchesRank?.forEach((m: any) => { curT += (m.wTouches || 0); prevT += (m.prevTouches || 0); curC += (m.wContacts || 0); curP += (m.wPivots || 0); curR += (m.wReviews || 0); });
    weeklyOverviewData?.quotesRank?.forEach((m: any) => { curQ += (m.wQuotes || 0); prevQ += (m.prevQuotes || 0); });
    weeklyOverviewData?.appsRank?.forEach((m: any) => { curB += (m.wBoundApps || 0); prevB += (m.prevBoundApps || 0); });

    return { curT, prevT, curQ, prevQ, curB, prevB, curC, curP, curR };
  }, [weeklyOverviewData]);

  // Activity Funnel rows keep their touchesRank index so stealth labels ("Producer A") match the
  // Touches table above regardless of which column the funnel is sorted by.
  const funnelRows = useMemo(() => {
    const rows = (weeklyOverviewData?.touchesRank || []).map((m: any, idx: number) => ({ member: m, stealthIdx: idx }));
    const dir = funnelSort.dir === "asc" ? 1 : -1;
    return rows.sort((a: any, b: any) => {
      if (funnelSort.key === "name") {
        return dir * `${a.member.first_name} ${a.member.last_name}`.localeCompare(`${b.member.first_name} ${b.member.last_name}`);
      }
      const diff = (a.member[funnelSort.key] || 0) - (b.member[funnelSort.key] || 0);
      return diff !== 0 ? dir * diff : a.stealthIdx - b.stealthIdx;
    });
  }, [weeklyOverviewData, funnelSort]);

  const toggleFunnelSort = (key: FunnelKey) => {
    setFunnelSortTouched(true);
    setFunnelSort(prev => prev.key === key ? { key, dir: prev.dir === "desc" ? "asc" : "desc" } : { key, dir: key === "name" ? "asc" : "desc" });
  };

  const sortIcon = (key: FunnelKey) => funnelSort.key !== key
    ? <ArrowUpDown size={12} className="opacity-60" aria-hidden />
    : funnelSort.dir === "desc" ? <ArrowDown size={12} aria-hidden /> : <ArrowUp size={12} aria-hidden />;

  // --- DYNAMIC DEFAULT SORTING ENGINE ---
  const defaultMetric = agencySettings?.default_leaderboard_metric || 'total_apps';
  
  const primaryRank = useMemo(() => {
    if (!weeklyOverviewData?.appsRank) return [];
    
    // Create a copy of the appsRank array and dynamically re-sort it
    return [...weeklyOverviewData.appsRank].sort((a, b) => {
      if (defaultMetric === 'total_premium') {
        const aPrem = (a.pAndCPremium || 0) + (a.lAndHPremium || 0);
        const bPrem = (b.pAndCPremium || 0) + (b.lAndHPremium || 0);
        return bPrem - aPrem;
      }
      if (defaultMetric === 'quotes') {
        return (b.wQuotes || 0) - (a.wQuotes || 0);
      }
      if (defaultMetric === 'life_apps') {
        // Fallback to L&H premium proxy if explicit life apps aren't tracked
        return (b.wLifeApps || b.lAndHPremium || 0) - (a.wLifeApps || a.lAndHPremium || 0);
      }
      // Default fallback: total_apps
      return (b.wBoundApps || 0) - (a.wBoundApps || 0);
    });
  }, [weeklyOverviewData, defaultMetric]);

  const formatMetricLabel = (metricStr: string) => {
    if (metricStr === 'total_premium') return 'Total Premium';
    if (metricStr === 'life_apps') return 'Life Apps / L&H Premium';
    if (metricStr === 'quotes') return 'Total Quotes';
    return 'Total Apps';
  };

  // Same stealth rule as the tables below; the letter follows the Touches table / Activity Funnel.
  const exportPdf = async () => {
    const { downloadWeeklyRankPdf } = await import("../utils/executivePdfExport");
    const touchesRank: any[] = weeklyOverviewData?.touchesRank || [];
    const stealthIdx = new Map(touchesRank.map((m: any, i: number) => [m.id, i]));
    const nameFor = (m: any) => {
      const isStealth = agencySettings?.stealth_mode_active && profile?.id !== m.id && profile?.role !== 'owner' && profile?.role !== 'manager';
      return isStealth ? `Producer ${String.fromCharCode(65 + (stealthIdx.get(m.id) ?? 0))}` : `${m.first_name} ${m.last_name}`;
    };
    const toRow = (m: any, name: string) => ({
      name, apps: m.wBoundApps || 0, pncPremium: m.pAndCPremium || 0, lhPremium: m.lAndHPremium || 0, lines: m.boundByLine,
      quotes: m.wQuotes || 0, pivots: m.wPivots || 0, convos: m.wContacts || 0, touches: m.wTouches || 0,
    });
    const ordered: any[] = funnelSortTouched ? funnelRows.map((r: any) => r.member) : primaryRank;
    const funnelLabel = funnelSort.key === "name" ? "Producer name" : FUNNEL_COLUMNS.find(c => c.key === funnelSort.key)?.label;
    const showOwners = canSeeOwnerProduction(agencySettings, profile?.role);
    const sumTarget = (k: string) => touchesRank.reduce((s: number, m: any) => s + (Number(m[k]) || 0), 0);
    await downloadWeeklyRankPdf({
      agencyName: agencySettings?.name || "Agency",
      location: officeLabel,
      weekStart: weeklyOverviewData?.weekStart || selectedWeekStart,
      weekEnd: weeklyOverviewData?.weekEnd || new Date(new Date(selectedWeekStart).getTime() + 6 * 86400000),
      rankedBy: funnelSortTouched ? `${funnelLabel} (${funnelSort.dir === "asc" ? "ascending" : "descending"})` : formatMetricLabel(defaultMetric),
      producers: ordered.map(m => toRow(m, nameFor(m))),
      owners: showOwners ? (weeklyOverviewData?.ownerRows || []).map((m: any) => toRow(m, `${m.first_name} ${m.last_name}`)) : [],
      prevTotals: { apps: teamCumulative.prevB, quotes: teamCumulative.prevQ, touches: teamCumulative.prevT },
      teamTargets: { apps: sumTarget("weekly_target_bound"), quotes: sumTarget("weekly_target_quotes"), touches: sumTarget("weekly_target_touchpoints") },
      pacingDay: weeklyOverviewData?.currentPacingDay,
      prodDays: weeklyOverviewData?.prodDays,
    });
  };

  return (
    <div className="max-w-6xl mx-auto space-y-8 animate-in fade-in duration-300 relative pb-12">
      <header className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4">
        <div>
          <h2 className="text-3xl font-bold text-gray-900 dark:text-slate-100 flex items-center gap-3"><Trophy size={32} className="text-yellow-500" /> Weekly Rank</h2>
          <p className="text-gray-500 dark:text-slate-400 mt-1">Week-to-Date Leaderboards. Day {weeklyOverviewData?.currentPacingDay || 0} of {weeklyOverviewData?.prodDays || 5}.</p>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
        <DownloadPdfButton onExport={exportPdf} disabled={!exportReady} />
        <div className="flex items-center gap-3 bg-white dark:bg-slate-900 p-2 pl-3 rounded-xl border border-gray-200 dark:border-slate-800 shadow-sm">
          <Calendar size={18} className="text-gray-400 dark:text-slate-400" />
          <span className="text-xs font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider">Viewing:</span>
          <select 
            className="bg-transparent border-none text-sm font-bold outline-none focus:ring-0 text-gray-800 dark:text-slate-200 cursor-pointer"
            value={selectedWeekStart}
            onChange={(e) => setSelectedWeekStart(e.target.value)}
          >
            {weekOptions.map((weekDate, i) => (
              <option key={i} value={weekDate.toISOString()}>
                {formatDate(weekDate)} {i === 0 ? '(Current)' : ''}
              </option>
            ))}
          </select>
        </div>
        </div>
      </header>

      {/* AGENCY OWNER — pulled out of touchesRank/quotesRank/appsRank entirely (see
          weeklyOverviewData's ownerRows split in app/dashboard/page.tsx), so an owner/admin's own
          weekly numbers never get mixed into a ranked list the rest of the team is compared
          against. Visibility to non-owner viewers is gated by agencies.owner_visible_on_leaderboards
          - the owner/admin themselves can always see this section regardless of that toggle. */}
      {weeklyOverviewData?.ownerRows?.length > 0 && canSeeOwnerProduction(agencySettings, profile?.role) && (
        <div className="bg-purple-50/60 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/30 rounded-2xl p-5">
          <p className="text-[10px] font-bold text-purple-600 dark:text-purple-400 uppercase tracking-wider mb-3">Agency Owner (tracked separately)</p>
          <div className="flex flex-wrap gap-4">
            {weeklyOverviewData.ownerRows.map((member: any) => (
              <div key={member.id} className="flex items-center gap-2.5 bg-white dark:bg-slate-900 border border-purple-100 dark:border-purple-500/30 rounded-xl px-4 py-2.5 shadow-sm">
                <ProfileAvatar src={member.avatar_url} name={`${member.first_name} ${member.last_name}`} size="xs" />
                <div>
                  <p className="text-sm font-bold text-gray-900 dark:text-slate-100">{member.first_name} {member.last_name}</p>
                  <p className="text-xs text-gray-500 dark:text-slate-400">
                    <span className="font-black text-purple-600 dark:text-purple-400">{member.wTouches}</span> touches ·{" "}
                    <span className="font-black text-purple-600 dark:text-purple-400">{member.wContacts || 0}</span> convos ·{" "}
                    <span className="font-black text-purple-600 dark:text-purple-400">{member.wPivots || 0}</span> pivots ·{" "}
                    <span className="font-black text-purple-600 dark:text-purple-400">{member.wQuotes}</span> quotes ·{" "}
                    <span className="font-black text-purple-600 dark:text-purple-400">{member.wBoundApps}</span> apps ·{" "}
                    <span className="font-bold text-gray-700 dark:text-slate-200">${((member.pAndCPremium || 0) + (member.lAndHPremium || 0)).toLocaleString()}</span> premium
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TOUCHES TABLE */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <PhoneCall size={20} className="text-blue-600 dark:text-blue-400" />
            <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100" title="Includes both Outbound touches and Inbound calls">Touches (WTD)</h3>
            {renderTeamWoW(teamCumulative.curT, teamCumulative.prevT)}
          </div>
          <div className="text-xs font-bold text-gray-500 dark:text-slate-400 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 px-3 py-1 rounded-lg shadow-sm">
            Total Team Volume: <span className="text-blue-600 dark:text-blue-400 font-black">{teamCumulative.curT}</span>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800">
              <tr><th className="px-6 py-4 w-16 text-center">Rank</th><th className="px-6 py-4">Producer</th><th className="px-6 py-4" title="Outbound touches + Inbound calls">WTD Touches</th><th className="px-6 py-4 text-center" title="Week-over-Week change vs. this same point last week">WoW Change</th><th className="px-6 py-4 text-right">Pacing Target</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
              {weeklyOverviewData?.touchesRank?.map((member: any, idx: number) => {
                const target = member.weekly_target_touchpoints || 0;
                // "expected" is the prorated goal-to-date (e.g. Monday of a 5-day week = ~1/5th of the
                // weekly target) - now only used for the on-pace tooltip, NOT the bar (the bar's tier and
                // width come from current / full weekly target - see getProgress). Early in the week it
                // can look numerically identical to a daily target, which is coincidental, not a data
                // bug - the denominator shown to the user must be the real full weekly target.
                const expected = (target / (weeklyOverviewData.prodDays || 5)) * (weeklyOverviewData.currentPacingDay || 1);
                
                // STEALTH MODE LOGIC (Bypassed for Owners and Managers)
const isStealth = agencySettings?.stealth_mode_active && profile?.id !== member.id && profile?.role !== 'owner' && profile?.role !== 'manager';
                const displayName = isStealth ? `Producer ${String.fromCharCode(65 + idx)}` : `${member.first_name} ${member.last_name}`;

                return (
                  <tr key={member.id} className="hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors">
                    <td className="px-6 py-4 text-center font-black text-gray-400 dark:text-slate-400">#{idx + 1}</td>
                    <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">
                      <div className="flex items-center gap-2.5">
                        <ProfileAvatar src={member.avatar_url} name={displayName} stealth={isStealth} size="xs" />
                        {displayName}
                      </div>
                    </td>
                    <td className="px-6 py-4 text-xl font-black text-blue-600">{member.wTouches}</td>
                    <td className="px-6 py-4 text-center">{renderWoW(member.wTouches, member.prevTouches)}</td>
                    <td className="px-6 py-4">
                      <div className="flex items-center justify-end gap-3"><span className="font-semibold text-gray-500 dark:text-slate-400" title={`On-pace goal for today: ${Math.round(expected)}`}>{member.wTouches} / {target}</span><PacingBar current={member.wTouches} target={target} /></div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* ACTIVITY FUNNEL — Touches → Convos → Pivots → Quotes → Review Asks per producer, click any header to sort. */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Shuffle size={20} className="text-amber-600 dark:text-amber-400" />
            <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100">Activity Funnel (WTD)</h3>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="text-xs font-bold text-gray-500 dark:text-slate-400 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 px-3 py-1 rounded-lg shadow-sm">
              Team Pivots: <span className="text-amber-700 dark:text-amber-300 font-black">{teamCumulative.curP}</span>
            </div>
            <div className="text-xs font-bold text-gray-500 dark:text-slate-400 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 px-3 py-1 rounded-lg shadow-sm">
              Team Review Asks: <span className="text-teal-700 dark:text-teal-300 font-black">{teamCumulative.curR}</span>
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800">
              <tr>
                <th className="px-6 py-4" aria-sort={funnelSort.key === "name" ? (funnelSort.dir === "asc" ? "ascending" : "descending") : "none"}>
                  <button type="button" onClick={() => toggleFunnelSort("name")} className="inline-flex items-center gap-1 uppercase font-semibold hover:text-gray-700 dark:hover:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 rounded">
                    Producer {sortIcon("name")}
                  </button>
                </th>
                {FUNNEL_COLUMNS.map(col => (
                  <th key={col.key} className="px-6 py-4 text-right" title={col.title} aria-sort={funnelSort.key === col.key ? (funnelSort.dir === "asc" ? "ascending" : "descending") : "none"}>
                    <button type="button" onClick={() => toggleFunnelSort(col.key)} className="inline-flex items-center gap-1 uppercase font-semibold hover:text-gray-700 dark:hover:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 rounded">
                      {col.label} {sortIcon(col.key)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
              {funnelRows.length === 0 ? (
                <tr><td colSpan={1 + FUNNEL_COLUMNS.length} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No producers to rank this week.</td></tr>
              ) : funnelRows.map(({ member, stealthIdx }: any) => {
                const isStealth = agencySettings?.stealth_mode_active && profile?.id !== member.id && profile?.role !== 'owner' && profile?.role !== 'manager';
                const displayName = isStealth ? `Producer ${String.fromCharCode(65 + stealthIdx)}` : `${member.first_name} ${member.last_name}`;
                return (
                  <tr key={member.id} className="hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors">
                    <td className="px-6 py-3 font-bold text-gray-900 dark:text-slate-100">
                      <div className="flex items-center gap-2.5">
                        <ProfileAvatar src={member.avatar_url} name={displayName} stealth={isStealth} size="xs" />
                        {displayName}
                      </div>
                    </td>
                    {FUNNEL_COLUMNS.map(col => (
                      <td key={col.key} className={`px-6 py-3 text-right text-lg font-black ${col.tone}`}>{member[col.key] || 0}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
            {funnelRows.length > 0 && (
              <tfoot className="bg-gray-50 dark:bg-slate-800 border-t border-gray-200 dark:border-slate-700">
                <tr>
                  <td className="px-6 py-3 text-xs font-black uppercase tracking-wider text-gray-600 dark:text-slate-300">Team Total</td>
                  <td className="px-6 py-3 text-right font-black text-gray-900 dark:text-slate-100">{teamCumulative.curT}</td>
                  <td className="px-6 py-3 text-right font-black text-gray-900 dark:text-slate-100">{teamCumulative.curC}</td>
                  <td className="px-6 py-3 text-right font-black text-gray-900 dark:text-slate-100">{teamCumulative.curP}</td>
                  <td className="px-6 py-3 text-right font-black text-gray-900 dark:text-slate-100">{teamCumulative.curQ}</td>
                  <td className="px-6 py-3 text-right font-black text-gray-900 dark:text-slate-100">{teamCumulative.curR}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* QUOTES TABLE */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <FileText size={20} className="text-purple-600 dark:text-purple-400" />
            <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100">Quotes (WTD)</h3>
            {renderTeamWoW(teamCumulative.curQ, teamCumulative.prevQ)}
          </div>
          <div className="text-xs font-bold text-gray-500 dark:text-slate-400 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 px-3 py-1 rounded-lg shadow-sm">
            Total Team Volume: <span className="text-purple-600 dark:text-purple-400 font-black">{teamCumulative.curQ}</span>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800">
              <tr><th className="px-6 py-4 w-16 text-center">Rank</th><th className="px-6 py-4">Producer</th><th className="px-6 py-4">Total Quotes</th><th className="px-6 py-4 text-center" title="Week-over-Week change vs. this same point last week">WoW Change</th><th className="px-6 py-4 text-center">Auto</th><th className="px-6 py-4 text-center">Fire</th><th className="px-6 py-4 text-center">Comm</th><th className="px-6 py-4 text-center">Life</th><th className="px-6 py-4 text-center">Health</th><th className="px-6 py-4 text-right">Pacing Target</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
              {weeklyOverviewData?.quotesRank?.map((member: any, idx: number) => {
                const target = member.weekly_target_quotes || 0;
                const expected = (target / (weeklyOverviewData.prodDays || 5)) * (weeklyOverviewData.currentPacingDay || 1);

                // STEALTH MODE LOGIC (Bypassed for Owners and Managers)
const isStealth = agencySettings?.stealth_mode_active && profile?.id !== member.id && profile?.role !== 'owner' && profile?.role !== 'manager';
                const displayName = isStealth ? `Producer ${String.fromCharCode(65 + idx)}` : `${member.first_name} ${member.last_name}`;

                return (
                  <tr key={member.id} className="hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors">
                    <td className="px-6 py-4 text-center font-black text-gray-400 dark:text-slate-400">#{idx + 1}</td>
                    <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">
                      <div className="flex items-center gap-2.5">
                        <ProfileAvatar src={member.avatar_url} name={displayName} stealth={isStealth} size="xs" />
                        {displayName}
                      </div>
                    </td>
                    <td className="px-6 py-4 text-xl font-black text-purple-600">{member.wQuotes}</td>
                    <td className="px-6 py-4 text-center">{renderWoW(member.wQuotes, member.prevQuotes)}</td>
                    <td className="px-6 py-4 text-center font-medium text-gray-600 dark:text-slate-300">{member.quotesByLine?.Auto || 0}</td>
                    <td className="px-6 py-4 text-center font-medium text-gray-600 dark:text-slate-300">{member.quotesByLine?.Fire || 0}</td>
                    <td className="px-6 py-4 text-center font-medium text-gray-600 dark:text-slate-300">{member.quotesByLine?.Commercial || 0}</td>
                    <td className="px-6 py-4 text-center font-medium text-gray-600 dark:text-slate-300">{member.quotesByLine?.Life || 0}</td>
                    <td className="px-6 py-4 text-center font-medium text-gray-600 dark:text-slate-300">{member.quotesByLine?.Health || 0}</td>
                    <td className="px-6 py-4">
                      <div className="flex items-center justify-end gap-3"><span className="font-semibold text-gray-500 dark:text-slate-400" title={`On-pace goal for today: ${Math.round(expected)}`}>{member.wQuotes} / {target}</span><PacingBar current={member.wQuotes} target={target} /></div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* PRIMARY LEADERBOARD TABLE */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck size={20} className="text-emerald-600" />
            <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100">Primary Leaderboard (WTD)</h3>
            {renderTeamWoW(teamCumulative.curB, teamCumulative.prevB)}
          </div>
          <div className="flex items-center gap-3">
            <div className="text-xs font-bold text-gray-500 dark:text-slate-400 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 px-3 py-1 rounded-lg shadow-sm flex items-center gap-2">
              Sorting By: <span className="text-emerald-600 dark:text-emerald-400 font-black">{formatMetricLabel(defaultMetric)}</span>
            </div>
            <div className="text-xs font-bold text-gray-500 dark:text-slate-400 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 px-3 py-1 rounded-lg shadow-sm">
              Total Team Apps: <span className="text-emerald-600 dark:text-emerald-400 font-black">{teamCumulative.curB}</span>
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800">
              <tr>
                <th className="px-6 py-4 w-16 text-center">Rank</th>
                <th className="px-6 py-4">Producer</th>
                <th className="px-6 py-4">Total Apps</th>
                <th className="px-6 py-4 text-center" title="Week-over-Week change vs. this same point last week">WoW Change</th>
                <th className="px-6 py-4 text-right">P&C Prem</th>
                <th className="px-6 py-4 text-right">L&H Prem</th>
                <th className="px-6 py-4 text-right">Total Premium</th>
                <th className="px-6 py-4 text-right">Pacing Target</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
              {primaryRank?.map((member: any, idx: number) => {
                const target = member.weekly_target_bound || 0;
                const expected = (target / (weeklyOverviewData.prodDays || 5)) * (weeklyOverviewData.currentPacingDay || 1);
                
                const totalPremium = (member.pAndCPremium || 0) + (member.lAndHPremium || 0);

                // STEALTH MODE LOGIC (Bypassed for Owners and Managers)
const isStealth = agencySettings?.stealth_mode_active && profile?.id !== member.id && profile?.role !== 'owner' && profile?.role !== 'manager';
                const displayName = isStealth ? `Producer ${String.fromCharCode(65 + idx)}` : `${member.first_name} ${member.last_name}`;

                return (
                  <tr key={member.id} className="hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors">
                    <td className="px-6 py-4 text-center font-black text-gray-400 dark:text-slate-400">#{idx + 1}</td>
                    <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">
                      <div className="flex items-center gap-2.5">
                        <ProfileAvatar src={member.avatar_url} name={displayName} stealth={isStealth} size="xs" />
                        {displayName}
                      </div>
                    </td>
                    
                    <td className={`px-6 py-4 text-xl font-black ${defaultMetric === 'total_apps' ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-500/10 border-x border-emerald-100/50 dark:border-emerald-500/30' : 'text-emerald-600 dark:text-emerald-400'}`}>
                      {member.wBoundApps}
                    </td>
                    
                    <td className="px-6 py-4 text-center">{renderWoW(member.wBoundApps, member.prevBoundApps)}</td>
                    <td className="px-6 py-4 text-right font-bold text-gray-500 dark:text-slate-400">${member.pAndCPremium?.toLocaleString() || 0}</td>
                    
                    <td className={`px-6 py-4 text-right font-bold ${defaultMetric === 'life_apps' ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-500/10 border-x border-emerald-100/50 dark:border-emerald-500/30' : 'text-gray-500 dark:text-slate-400'}`}>
                      ${member.lAndHPremium?.toLocaleString() || 0}
                    </td>
                    
                    <td className={`px-6 py-4 text-right font-bold ${defaultMetric === 'total_premium' ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-500/10 border-x border-emerald-100/50 dark:border-emerald-500/30 text-[15px]' : 'text-gray-800 dark:text-slate-200'}`}>
                      ${totalPremium.toLocaleString()}
                    </td>
                    
                    <td className="px-6 py-4">
                      <div className="flex items-center justify-end gap-3"><span className="font-semibold text-gray-500 dark:text-slate-400" title={`On-pace goal for today: ${Math.round(expected * 10) / 10}`}>{member.wBoundApps} / {target}</span><PacingBar current={member.wBoundApps} target={target} /></div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}