"use client";

import React, { useEffect, useMemo, useState } from "react";
import { CalendarCheck, ChevronDown, ChevronUp, Loader2, Trash2 } from "lucide-react";
import { notifyDemoBlocked, DEMO_READ_ONLY_CODE } from "../../utils/publicDemoMode";
import { canManageAgencyRows, type PeerAgencySettings } from "../../utils/peerLogging";
import type { LeaderboardSettings } from "../../utils/gameplanMath";
import {
  apptBasisDate,
  canDeleteIpsAppointment,
  filterIpsAppointments,
  rankIpsAppointments,
  sortIpsAppointments,
  type IpsAppointment,
  type IpsApptBasis,
  type IpsRosterMember,
} from "../../utils/ipsAppointments";
import { deleteIpsAppointments, fetchIpsAppointmentsWindow } from "../../utils/ipsAppointmentsApi";

// IPS Production → "Scheduled IPS Appointments": appointments booked from the Team Scoreboard hot button,
// counted by the day they were booked (default) or the day they're scheduled for, inside the page's
// Office + Year filters (plus a month within that year). Team members rank most → least under the same
// leaderboard rules as Weekly Rank (demo viewer never listed, owner rows per owner_visible_on_leaderboards,
// Stealth Mode labels for non-managers). The total always includes every appointment in scope.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const fmtDay = (key: string) => (key ? new Date(`${key}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—");

const selectCls =
  "p-1.5 bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 rounded-lg text-xs font-bold text-gray-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500";

interface Props {
  profile: IpsRosterMember & { agency_id: string; is_archived?: boolean | null };
  /** The roster rows may come from (already without the public demo viewer). */
  members: IpsRosterMember[];
  /** Full agency row: stealth_mode_active, owner_visible_on_leaderboards, custom_roles. */
  agencySettings: (LeaderboardSettings & PeerAgencySettings) | null;
  officeFilter: string;
  year: number;
  demo: boolean;
  showToast: (msg: string, type?: "success" | "error") => void;
}

export default function ScheduledIpsAppointmentsTile({ profile, members, agencySettings, officeFilter, year, demo, showToast }: Props) {
  const [now] = useState(() => new Date());
  const [basis, setBasis] = useState<IpsApptBasis>("booked");
  const [month, setMonth] = useState<string>(() => (year === now.getFullYear() ? pad(now.getMonth() + 1) : "all"));
  const [rows, setRows] = useState<IpsAppointment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [monthYear, setMonthYear] = useState(year);
  if (monthYear !== year) {
    setMonthYear(year);
    setMonth(year === now.getFullYear() ? pad(now.getMonth() + 1) : "all");
  }

  useEffect(() => {
    if (!profile?.agency_id) return;
    let cancelled = false;
    fetchIpsAppointmentsWindow(profile.agency_id, new Date(year, 0, 1), new Date(year + 1, 0, 1))
      .then((data) => {
        if (cancelled) return;
        setRows(data);
        setError(null);
      })
      .catch((err) => {
        console.error("[IPS] appointments fetch failed", err);
        if (!cancelled) setError((err as { message?: string } | null)?.message || "Could not load scheduled appointments.");
      });
    return () => {
      cancelled = true;
    };
  }, [profile?.agency_id, year, reloadKey]);

  const range = useMemo(() => {
    if (month === "all") return { start: `${year}-01-01`, end: `${year}-12-31` };
    const last = new Date(year, Number(month), 0).getDate();
    return { start: `${year}-${month}-01`, end: `${year}-${month}-${pad(last)}` };
  }, [year, month]);

  const inScope = useMemo(
    () => sortIpsAppointments(filterIpsAppointments(rows || [], { basis, start: range.start, end: range.end, officeId: officeFilter }), basis),
    [rows, basis, range, officeFilter]
  );
  const memberIds = useMemo(() => new Set(members.map((m) => m.id)), [members]);
  const countable = useMemo(() => inScope.filter((a) => memberIds.has(a.producer_id)), [inScope, memberIds]);
  const ranking = useMemo(
    () => rankIpsAppointments(countable, { roster: members, viewer: profile, settings: agencySettings }),
    [countable, members, profile, agencySettings]
  );
  const labelById = useMemo(() => new Map(ranking.map((r) => [r.producerId, r.name])), [ranking]);
  const maxCount = ranking[0]?.count || 0;
  const canManage = canManageAgencyRows(profile, agencySettings);
  const periodLabel = month === "all" ? `All of ${year}` : `${MONTHS[Number(month) - 1]} ${year}`;

  const remove = async (appt: IpsAppointment) => {
    if (demo) {
      notifyDemoBlocked();
      return;
    }
    if (!window.confirm(`Delete the IPS appointment with ${appt.prospect_name}? This cannot be undone.`)) return;
    setDeletingId(appt.id);
    try {
      const removed = await deleteIpsAppointments([appt.id]);
      if (removed.length === 0) {
        showToast("You can only delete your own appointments (Owners/Managers can delete any).", "error");
        return;
      }
      showToast("IPS appointment deleted.");
      setReloadKey((k) => k + 1);
    } catch (err) {
      const e = err as { code?: string; message?: string } | null;
      if (e?.code !== DEMO_READ_ONLY_CODE) showToast(`Couldn't delete the appointment: ${e?.message || "unknown error"}`, "error");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section aria-label="Scheduled IPS Appointments" className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="p-2 rounded-lg bg-indigo-50 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"><CalendarCheck size={18} /></span>
          <div>
            <h2 className="font-bold text-gray-900 dark:text-slate-100">Scheduled IPS Appointments</h2>
            <p className="text-xs text-gray-500 dark:text-slate-400">{periodLabel} · {basis === "booked" ? "counted on the day booked" : "counted on the appointment day"}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Count appointments by" className="inline-flex rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 p-0.5">
            {([["booked", "By Date Booked"], ["appt", "By Appt Date"]] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={basis === value}
                onClick={() => setBasis(value)}
                className={`px-2.5 py-1 rounded-md text-xs font-bold transition-colors ${basis === value ? "bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm" : "text-gray-600 dark:text-slate-400 hover:text-gray-900 dark:hover:text-slate-200"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="sr-only" htmlFor="ipsApptMonth">Month</label>
          <select id="ipsApptMonth" value={month} onChange={(e) => setMonth(e.target.value)} className={selectCls}>
            <option value="all">All of {year}</option>
            {MONTHS.map((m, i) => (
              <option key={m} value={pad(i + 1)}>{m} {year}</option>
            ))}
          </select>
        </div>
      </div>

      {error ? (
        <p className="px-6 py-5 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>
      ) : rows === null ? (
        <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-gray-400 dark:text-slate-400" /></div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-0 lg:divide-x divide-gray-100 dark:divide-slate-800">
          <div className="px-6 py-5">
            <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Total Scheduled</p>
            <p className="text-4xl font-black text-indigo-700 dark:text-indigo-300 mt-1" data-testid="ips-appt-total">{countable.length.toLocaleString()}</p>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">{officeFilter === "all" ? "All locations" : "This location"}</p>
          </div>
          <div className="px-6 py-5">
            <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">Team Ranking</p>
            {ranking.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-slate-400">No appointments {basis === "booked" ? "booked" : "scheduled"} in {periodLabel}.</p>
            ) : (
              <ol className="space-y-2">
                {ranking.map((r, i) => (
                  <li key={r.producerId} className="flex items-center gap-3">
                    <span className="w-5 text-xs font-black text-gray-500 dark:text-slate-400 text-right">{i + 1}</span>
                    <span className="w-36 shrink-0 truncate text-sm font-bold text-gray-900 dark:text-slate-100" title={r.name}>{r.name}</span>
                    <span className="flex-1 h-2 rounded-full bg-gray-100 dark:bg-slate-800 overflow-hidden" aria-hidden>
                      <span className="block h-full rounded-full bg-indigo-500" style={{ width: `${maxCount > 0 ? (r.count / maxCount) * 100 : 0}%` }} />
                    </span>
                    <span className="w-8 text-right text-sm font-black text-indigo-700 dark:text-indigo-300">{r.count}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}

      {rows !== null && !error && countable.length > 0 && (
        <div className="border-t border-gray-100 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="w-full px-6 py-3 flex items-center justify-between text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 transition-colors"
          >
            <span>{expanded ? "Hide" : "Show"} appointments ({countable.length})</span>
            {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
          {expanded && (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-white dark:bg-slate-900 text-gray-500 dark:text-slate-400 text-[10px] uppercase font-bold tracking-wider border-y border-gray-100 dark:border-slate-800 sticky top-0">
                  <tr>
                    <th className="px-6 py-2.5">Prospect Name</th>
                    <th className="px-6 py-2.5">Appt Date</th>
                    <th className="px-6 py-2.5">Booked</th>
                    <th className="px-6 py-2.5">Team Member</th>
                    <th className="px-6 py-2.5 text-right"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                  {countable.map((a) => (
                    <tr key={a.id} className="hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors">
                      <td className="px-6 py-2.5 font-bold text-gray-900 dark:text-slate-100">{a.prospect_name}</td>
                      <td className="px-6 py-2.5 text-gray-700 dark:text-slate-200">{fmtDay(apptBasisDate(a, "appt"))}</td>
                      <td className="px-6 py-2.5 text-gray-600 dark:text-slate-400">{fmtDay(apptBasisDate(a, "booked"))}</td>
                      <td className="px-6 py-2.5 text-gray-700 dark:text-slate-200">{labelById.get(a.producer_id) || "Agency Owner"}</td>
                      <td className="px-6 py-2.5 text-right">
                        {canDeleteIpsAppointment(a, profile.id, canManage) && (
                          <button
                            type="button"
                            onClick={() => remove(a)}
                            disabled={deletingId === a.id}
                            aria-label={`Delete appointment with ${a.prospect_name}`}
                            className="p-1.5 rounded-lg text-gray-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/20 disabled:opacity-50 transition-colors"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
