"use client";

import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Trophy } from "lucide-react";
import { resolveParentLine } from "../../utils/productLines";
import { buildTeamPremiumRank, rankLineColumns, type RankMember, type RankPolicy, type RankRow } from "../../utils/teamPremiumRank";

type SortKey = "rank" | "name" | "premium" | "apps" | `line:${string}`;

const usd = (n: number) => `$${Math.round(n).toLocaleString()}`;

export default function TeamPremiumRankCard({
  policies, team, year, officeId, officeLabel, agencySettings, profile, loading,
}: {
  policies: RankPolicy[];
  team: RankMember[];
  year: number;
  officeId: string;
  officeLabel: string;
  agencySettings: any;
  profile: { id: string; role?: string | null };
  loading?: boolean;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "premium", dir: "desc" });

  const rank = useMemo(() => {
    const catalog = agencySettings?.custom_product_lines || [];
    return buildTeamPremiumRank({
      policies, team, year, officeId,
      getParentLine: (line: string) => resolveParentLine(line, catalog),
      lines: rankLineColumns(catalog),
      viewer: profile,
      settings: agencySettings,
    });
  }, [policies, team, year, officeId, agencySettings, profile]);

  const sorted = useMemo(() => {
    const value = (r: RankRow): number | string => {
      if (sort.key === "name") return r.name.toLowerCase();
      if (sort.key === "rank") return r.rank ?? Number.MAX_SAFE_INTEGER;
      if (sort.key === "premium") return r.premium;
      if (sort.key === "apps") return r.apps;
      return r.byLine[sort.key.slice(5)] || 0;
    };
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...rank.rows].sort((a, b) => {
      const va = value(a), vb = value(b);
      const cmp = typeof va === "string" ? va.localeCompare(vb as string) : (va as number) - (vb as number);
      return cmp * dir || b.premium - a.premium;
    });
  }, [rank.rows, sort]);

  const toggle = (key: SortKey) =>
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" || key === "rank" ? "asc" : "desc" }));

  const Header = ({ k, label, align = "right" }: { k: SortKey; label: string; align?: "left" | "right" }) => {
    const active = sort.key === k;
    const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th scope="col" aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className={`p-3 text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400 ${align === "left" ? "text-left" : "text-right"}`}>
        <button type="button" onClick={() => toggle(k)} className={`inline-flex items-center gap-1 hover:text-gray-900 dark:hover:text-slate-100 ${active ? "text-gray-900 dark:text-slate-100" : ""}`}>
          {label}
          <Icon size={11} className={active ? "" : "opacity-50"} />
        </button>
      </th>
    );
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden">
      <div className="p-6 border-b border-gray-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <h3 className="font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
          <Trophy className="text-amber-500" size={20} /> YTD Team &amp; Product-Line Premium Rank
        </h3>
        <p className="text-xs font-semibold text-gray-500 dark:text-slate-400">{year} · {officeLabel} · bound &amp; issued new business</p>
      </div>
      {loading ? (
        <p className="p-8 text-center text-sm font-semibold text-gray-500 dark:text-slate-400 animate-pulse">Loading team production…</p>
      ) : rank.rows.length === 0 ? (
        <p className="p-8 text-center text-sm font-semibold text-gray-500 dark:text-slate-400">No team production for {year} in this location yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead className="bg-gray-50 dark:bg-slate-800 border-b border-gray-200 dark:border-slate-700">
              <tr>
                <Header k="rank" label="#" align="left" />
                <Header k="name" label="Team Member" align="left" />
                <Header k="premium" label="Total YTD Premium" />
                <Header k="apps" label="Total YTD Apps" />
                {rank.lines.map((l) => <Header key={l} k={`line:${l}`} label={`${l} ($)`} />)}
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.id} className={`border-b border-gray-100 dark:border-slate-800 ${r.id === profile.id ? "bg-indigo-50/60 dark:bg-indigo-500/10" : ""}`}>
                  <td className="p-3 font-black text-gray-500 dark:text-slate-400">{r.rank ?? "—"}</td>
                  <td className="p-3 font-bold text-gray-900 dark:text-slate-100 whitespace-nowrap">
                    {r.name}
                    {r.isOwner && <span className="ml-2 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-purple-50 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300">Owner</span>}
                  </td>
                  <td className="p-3 text-right font-black text-gray-900 dark:text-slate-100">{usd(r.premium)}</td>
                  <td className="p-3 text-right font-bold text-gray-700 dark:text-slate-200">{r.apps.toLocaleString()}</td>
                  {rank.lines.map((l) => <td key={l} className="p-3 text-right text-gray-700 dark:text-slate-300">{usd(r.byLine[l] || 0)}</td>)}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-gray-50 dark:bg-slate-800 border-t-2 border-gray-300 dark:border-slate-600">
                <td className="p-3" />
                <td className="p-3 font-black text-gray-900 dark:text-slate-100">Team Total</td>
                <td className="p-3 text-right font-black text-gray-900 dark:text-slate-100">{usd(rank.total.premium)}</td>
                <td className="p-3 text-right font-black text-gray-900 dark:text-slate-100">{rank.total.apps.toLocaleString()}</td>
                {rank.lines.map((l) => <td key={l} className="p-3 text-right font-black text-gray-900 dark:text-slate-100">{usd(rank.total.byLine[l] || 0)}</td>)}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
