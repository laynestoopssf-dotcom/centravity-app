"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Mail, MessageSquare, MoreHorizontal, Phone, Radio } from "lucide-react";
import { supabase } from "../../utils/supabase";
import { contactMethodBreakdown, loadContactMethodRows, type ContactMethod, type ContactMethodRow } from "../../utils/contactMethod";

const ICONS: Record<ContactMethod, React.ComponentType<{ size?: number; className?: string }>> = {
  phone: Phone, text: MessageSquare, email: Mail, other: MoreHorizontal,
};

const pct = (n: number) => `${n.toFixed(1)}%`;
const usd = (n: number) => `$${Math.round(n).toLocaleString()}`;

export default function ContactMethodCard({
  agencyId, startDate, endDate, userId, officeId, officeLabel,
}: {
  agencyId: string;
  startDate: string;
  endDate: string;
  userId: string;
  officeId: string;
  officeLabel: string;
}) {
  const [state, setState] = useState<{ status: "loading" | "ready" | "unavailable" | "error"; rows: ContactMethodRow[]; error?: string }>({ status: "loading", rows: [] });

  useEffect(() => {
    let cancelled = false;
    setState((s) => ({ ...s, status: "loading" }));
    loadContactMethodRows(supabase, {
      agencyId,
      startIso: new Date(`${startDate}T00:00:00`).toISOString(),
      endIso: new Date(`${endDate}T23:59:59.999`).toISOString(),
      userId,
      officeId,
    }).then((res) => {
      if (cancelled) return;
      if ("rows" in res) setState({ status: "ready", rows: res.rows });
      else if ("unavailable" in res) setState({ status: "unavailable", rows: [] });
      else setState({ status: "error", rows: [], error: res.error });
    });
    return () => { cancelled = true; };
  }, [agencyId, startDate, endDate, userId, officeId]);

  const b = useMemo(() => contactMethodBreakdown(state.rows), [state.rows]);
  const untracked = b.untrackedQuotes + b.untrackedApps;

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden print:hidden">
      <div className="p-6 border-b border-gray-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <h3 className="font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
          <Radio size={18} className="text-purple-500" /> Quotes &amp; Binds by Contact Method
        </h3>
        <p className="text-xs font-semibold text-gray-500 dark:text-slate-400">{officeLabel} · {startDate} to {endDate}</p>
      </div>

      {state.status === "loading" && <p className="p-8 text-center text-sm font-semibold text-gray-500 dark:text-slate-400 animate-pulse">Loading contact methods…</p>}
      {state.status === "unavailable" && <p className="p-8 text-center text-sm font-semibold text-gray-500 dark:text-slate-400">Contact Method tracking isn&apos;t enabled for this agency yet.</p>}
      {state.status === "error" && <p className="p-8 text-center text-sm font-semibold text-red-600 dark:text-red-400">{state.error}</p>}

      {state.status === "ready" && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-gray-50 dark:bg-slate-800 border-b border-gray-200 dark:border-slate-700">
                <tr className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400">
                  <th scope="col" className="p-3 text-left">Method</th>
                  <th scope="col" className="p-3 text-right">Quotes Provided</th>
                  <th scope="col" className="p-3 text-right">Policies Bound</th>
                  <th scope="col" className="p-3 text-right">Close Rate</th>
                </tr>
              </thead>
              <tbody>
                {b.buckets.map((row) => {
                  const Icon = ICONS[row.method];
                  return (
                    <tr key={row.method} className="border-b border-gray-100 dark:border-slate-800">
                      <td className="p-3 font-bold text-gray-900 dark:text-slate-100"><span className="inline-flex items-center gap-2"><Icon size={14} className="text-purple-500 dark:text-purple-400" />{row.label}</span></td>
                      <td className="p-3 text-right">
                        <span className="font-black text-gray-900 dark:text-slate-100">{row.quotes.toLocaleString()}</span>
                        <span className="ml-2 text-xs font-semibold text-gray-500 dark:text-slate-400">{pct(row.quoteShare)}</span>
                      </td>
                      <td className="p-3 text-right">
                        <span className="font-black text-gray-900 dark:text-slate-100">{row.apps.toLocaleString()} apps</span>
                        <span className="ml-2 font-semibold text-gray-700 dark:text-slate-300">{usd(row.premium)}</span>
                        <span className="ml-2 text-xs font-semibold text-gray-500 dark:text-slate-400">{pct(row.bindShare)}</span>
                      </td>
                      <td className="p-3 text-right font-black text-emerald-700 dark:text-emerald-300">{row.quotes > 0 ? pct(row.closeRate) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-gray-50 dark:bg-slate-800 border-t-2 border-gray-300 dark:border-slate-600 font-black text-gray-900 dark:text-slate-100">
                  <td className="p-3">Tracked Total</td>
                  <td className="p-3 text-right">{b.trackedQuotes.toLocaleString()}</td>
                  <td className="p-3 text-right">{b.trackedApps.toLocaleString()} apps <span className="ml-2">{usd(b.trackedPremium)}</span></td>
                  <td className="p-3 text-right">{b.trackedQuotes > 0 ? pct(b.overallCloseRate) : "—"}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {untracked > 0 && (
            <p className="px-6 py-3 text-xs text-gray-500 dark:text-slate-400 border-t border-gray-100 dark:border-slate-800">
              Shares and close rates use tracked rows only. {b.untrackedQuotes.toLocaleString()} quote{b.untrackedQuotes === 1 ? "" : "s"} and {b.untrackedApps.toLocaleString()} bind{b.untrackedApps === 1 ? "" : "s"} in this range have no contact method recorded.
            </p>
          )}
        </>
      )}
    </div>
  );
}
