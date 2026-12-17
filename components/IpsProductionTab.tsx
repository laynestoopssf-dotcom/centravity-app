"use client";

import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AlertTriangle, CalendarClock, DollarSign, Loader2, PiggyBank, Plus, Repeat, Trash2, TrendingUp, Users, Wallet, X } from "lucide-react";
import FormattedNumberInput from "./ui/FormattedNumberInput";
import InfoTooltip from "./ui/InfoTooltip";
import LogIpsAccountModal, { type IpsRepOption } from "./ips/LogIpsAccountModal";
import IpsCompFields, { toNullableRate, type IpsCompDraft } from "./ips/IpsCompFields";
import ScheduledIpsAppointmentsTile from "./ips/ScheduledIpsAppointmentsTile";
import type { LeaderboardSettings } from "../utils/gameplanMath";
import type { PeerAgencySettings } from "../utils/peerLogging";
import { addIpsDeposit, deleteIpsAccount, fetchIpsData, setIpsAccountStatus, setIpsMonthlyContribution, updateIpsAccountComp } from "../utils/ipsApi";
import {
  IPS_COMP_SCHEDULE_LABELS,
  compScheduleOf,
  computeIpsRevenue,
  computeIpsRunRates,
  isIarAuthorized,
  isZeroUpfrontSchedule,
  isIpsEligibleRep,
  normalizeIpsCommissionConfig,
  resolveIpsLicensing,
  type IpsAgencySettings,
  type IpsLicensing,
  type IpsRunRate,
} from "../utils/ipsCommissionMath";
import {
  IPS_ACCOUNT_TYPE_LABELS,
  accountRelevantToYear,
  computeIpsKpis,
  filterIpsData,
  firstOfMonth,
  summarizeAccounts,
  toIsoDate,
  type IpsAccountRow,
  type IpsAccountType,
  type IpsData,
  type IpsStatus,
} from "../utils/ipsMath";
import { isOwnerLevelRole } from "../utils/roles";
import { formatDollars, formatNumber } from "../utils/formatNumber";
import { isPublicDemoMode, rosterWithViewer, subscribePublicDemoMode } from "../utils/publicDemoMode";

// =============================================================================
// IPS Production - investment New Money (lump sums + monthly systematic drafts) for Registered Reps.
// Mounted by app/dashboard/page.tsx ONLY when canAccessIps(profile) is true, so for everyone else this file's
// queries never run; RLS (user_has_ips_access) independently returns nothing for them anyway.
// Deliberately separate from every insurance surface: nothing here writes policies rows, so IPS never moves
// Team Scoreboard Bound Apps. New Money math lives in utils/ipsMath.ts, commission math in utils/ipsCommissionMath.ts.
// =============================================================================

type RowAction =
  | { kind: "deposit"; row: IpsAccountRow }
  | { kind: "contribution"; row: IpsAccountRow }
  | { kind: "status"; row: IpsAccountRow }
  | { kind: "comp"; row: IpsAccountRow };

const STATUS_BADGES: Record<string, string> = {
  active: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300",
  paused: "bg-amber-100 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300",
  closed: "bg-gray-200 text-gray-600 dark:bg-slate-700 dark:text-slate-300",
  transferred: "bg-gray-200 text-gray-600 dark:bg-slate-700 dark:text-slate-300",
};

const inputCls =
  "w-full p-2.5 bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 rounded-lg outline-none focus:ring-2 focus:ring-teal-600 text-sm font-bold text-gray-900 dark:text-slate-100 dark:placeholder:text-slate-400";
const labelCls = "block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1";
const selectCls =
  "p-2 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 rounded-xl text-sm font-bold text-gray-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-teal-600";

const money = (n: number) => formatDollars(n, { decimals: Number.isInteger(n) ? 0 : 2 });
const cents = (n: number) => Math.round(n * 100) / 100;
const fmtMonth = (iso: string) => new Date(`${iso.slice(0, 7)}-01T00:00:00`).toLocaleDateString(undefined, { month: "short", year: "numeric" });

export default function IpsProductionTab({
  profile,
  team,
  offices,
  initialOfficeId,
  agencySettings,
  showToast,
}: {
  profile: any;
  team: any[];
  offices: { id: string; name: string }[];
  initialOfficeId?: string;
  agencySettings: (IpsAgencySettings & LeaderboardSettings & PeerAgencySettings) | null;
  showToast: (msg: string, type?: "success" | "error") => void;
}) {
  const [now] = useState(() => new Date());
  const currentYear = now.getFullYear();
  const agencyId: string = profile?.agency_id;
  const licensing = useMemo(() => resolveIpsLicensing(agencySettings), [agencySettings]);
  const config = useMemo(() => normalizeIpsCommissionConfig(agencySettings?.ips_commission_config), [agencySettings]);

  const [data, setData] = useState<IpsData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [officeFilter, setOfficeFilter] = useState(initialOfficeId || "all");
  // Follow the dashboard's Global Location View when it changes; the picker below stays a local override.
  useEffect(() => { setOfficeFilter(initialOfficeId || "all"); }, [initialOfficeId]);
  const [repFilter, setRepFilter] = useState("all");
  const [year, setYear] = useState(currentYear);
  const [showLogModal, setShowLogModal] = useState(false);
  const [action, setAction] = useState<RowAction | null>(null);
  const [deleting, setDeleting] = useState<IpsAccountRow | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const load = () => setReloadKey((k) => k + 1);

  useEffect(() => {
    if (!agencyId) return;
    let cancelled = false;
    fetchIpsData(agencyId)
      .then((rows) => {
        if (cancelled) return;
        setData(rows);
        setLoadError(null);
      })
      .catch((err: any) => {
        console.error("[IPS] fetch failed", err);
        if (!cancelled) setLoadError(err?.message || "Could not load IPS Production.");
      });
    return () => {
      cancelled = true;
    };
  }, [agencyId, reloadKey]);

  const teamNameById = useMemo(() => new Map<string, string>((team || []).map((m: any) => [m.id, `${m.first_name || ""} ${m.last_name || ""}`.trim()])), [team]);
  const officeNameById = useMemo(() => new Map(offices.map((o) => [o.id, o.name])), [offices]);

  // Creditable reps (mirrors ips_accounts_enforce_comp_rules): the Owner and active, non-bookkeeper Registered Reps.
  const demo = useSyncExternalStore(subscribePublicDemoMode, isPublicDemoMode, () => false);
  const members = useMemo(() => rosterWithViewer<any>(team, profile, demo), [team, profile, demo]);
  const reps: IpsRepOption[] = useMemo(
    () =>
      members
        .filter((m: any) => isIpsEligibleRep(m))
        .map((m: any) => ({ id: m.id, name: teamNameById.get(m.id) || `${m.first_name || ""} ${m.last_name || ""}`.trim() || "Unnamed", office_id: m.office_id, iar: isIarAuthorized(m, licensing) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [members, teamNameById, licensing]
  );
  // The Rep filter also lists anyone already credited on an account (e.g. a rep whose flag was later removed).
  const filterReps = useMemo(() => {
    const ids = new Set(reps.map((r) => r.id));
    const extra = Array.from(new Set((data?.accounts || []).map((a) => a.producer_id)))
      .filter((id) => !ids.has(id))
      .map((id) => ({ id, name: teamNameById.get(id) || "Former rep" }));
    return [...reps, ...extra].sort((a, b) => a.name.localeCompare(b.name));
  }, [reps, data, teamNameById]);

  const years = useMemo(() => {
    const set = new Set<number>([currentYear - 1, currentYear, currentYear + 1]);
    (data?.accounts || []).forEach((a) => set.add(Number(a.opened_date.slice(0, 4))));
    return Array.from(set).sort((a, b) => b - a);
  }, [data, currentYear]);

  const filtered = useMemo(() => (data ? filterIpsData(data, { officeId: officeFilter, producerId: repFilter }) : null), [data, officeFilter, repFilter]);
  const kpis = useMemo(() => (filtered ? computeIpsKpis(filtered, year, now) : null), [filtered, year, now]);
  const rows = useMemo(() => (filtered ? summarizeAccounts(filtered, year, now).filter((r) => accountRelevantToYear(r.account, year)) : []), [filtered, year, now]);
  const revenue = useMemo(
    () => (filtered ? computeIpsRevenue({ data: filtered, config, licensing, offices: [], year, asOf: now }) : null),
    [filtered, config, licensing, year, now]
  );
  const runRates = useMemo(
    () => (filtered ? computeIpsRunRates({ data: filtered, config, licensing, year, asOf: now }) : null),
    [filtered, config, licensing, year, now]
  );
  // Mirrors the ips_accounts_delete RLS policy (20261202000000).
  const canDelete = (accountProducerId: string) => isOwnerLevelRole(profile?.role) || accountProducerId === profile?.id;

  const isCurrentYear = year === currentYear;
  const ytdLabel = isCurrentYear ? "YTD" : year < currentYear ? `${year} Total` : `${year} To Date`;

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-gray-900 dark:text-slate-100 flex items-center gap-2">
            <PiggyBank className="text-teal-600" /> IPS Production
          </h1>
          <p className="text-gray-500 dark:text-slate-400 mt-1 text-sm">
            Investment New Money from lump-sum deposits and monthly systematic drafts. Separate from insurance apps and commissions.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
            <span className="block mb-1">Office</span>
            <select value={officeFilter} onChange={(e) => setOfficeFilter(e.target.value)} className={selectCls}>
              <option value="all">All Locations</option>
              {offices.map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
          </label>
          <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
            <span className="block mb-1">Rep</span>
            <select value={repFilter} onChange={(e) => setRepFilter(e.target.value)} className={selectCls}>
              <option value="all">All Reps</option>
              {filterReps.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </label>
          <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
            <span className="block mb-1">Year</span>
            <select value={year} onChange={(e) => setYear(Number(e.target.value))} className={selectCls}>
              {years.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => setShowLogModal(true)}
            disabled={!data}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-sm font-bold shadow-sm"
          >
            <Plus size={16} /> Log New IPS Account / Funding
          </button>
        </div>
      </div>

      {loadError ? (
        <div className="p-6 rounded-2xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 text-sm font-semibold text-red-700 dark:text-red-300">{loadError}</div>
      ) : !kpis ? (
        <div className="p-10 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5 gap-4">
            <KpiCard
              icon={<Wallet size={18} />}
              title={`${ytdLabel} IPS New Money`}
              value={money(kpis.ytd.total)}
              lines={[`Lump sums ${money(kpis.ytd.lumpSum)}`, `Monthly drafts ${money(kpis.ytd.systematic)}`]}
              tooltip="Eligible new money only: non-commissionable dollars are excluded."
            />
            {revenue && (
              <KpiCard
                icon={<DollarSign size={18} />}
                title={`${ytdLabel} Earned Commission`}
                value={money(cents(revenue.upfront + revenue.ongoing))}
                lines={[
                  `Upfront ${money(Math.round(revenue.upfront))}`,
                  `Trails ${money(Math.round(revenue.trails))}${licensing.advisory65 ? ` · Advisory ${money(Math.round(revenue.advisory))}` : ""}`,
                ]}
                secondary={
                  runRates
                    ? {
                        label: licensing.advisory65 ? "Annualized Ongoing / Advisory Run-Rate" : "Annualized Ongoing Run-Rate",
                        value: `${money(cents(runRates.annual))}/yr`,
                        detail: `${money(cents(runRates.annual / 4))}/qtr${licensing.advisory65 ? ` · Advisory ${money(cents(runRates.advisoryAnnual))}/yr` : ""} · Trails ${money(cents(runRates.trailAnnual))}/yr`,
                      }
                    : undefined
                }
                tooltip="Earned: estimated gross agency commission on these accounts so far this year, from the commission schedules in Settings → IPS & Securities. Trails accrue monthly (current month pro-rated); advisory fees accrue quarterly, pro-rated by days. Run-rate: what today's balances pay per year going forward (advisory tier fee + trail %). Existing books are not included here."
              />
            )}
            <KpiCard
              icon={<TrendingUp size={18} />}
              title={`${year} Full-Year Pacing`}
              value={money(kpis.fullYear.total)}
              lines={[
                `${money(kpis.ytd.total)} collected`,
                `+ ${money(kpis.remainingProjected)} still scheduled through Dec 31`,
              ]}
              tooltip="Projected IPS New Money for the full calendar year: everything collected so far plus every monthly draft still scheduled through December 31 under today's contribution schedules."
            />
            <KpiCard
              icon={<Users size={18} />}
              title={`${ytdLabel} IPS Accounts Funded`}
              value={formatNumber(kpis.accountsOpenedYtd)}
              lines={[`Accounts opened in ${year}${isCurrentYear ? " through today" : ""}`]}
              tooltip="Separate account tally - never added to insurance Bound Apps."
            />
            <KpiCard
              icon={<Repeat size={18} />}
              title="Active Monthly Run-Rate"
              value={`${money(kpis.activeMonthlyRunRate)}/mo`}
              lines={[`${year + 1} carryover preview ${money(kpis.nextYearAnnualizedCarryover)}/yr`]}
              tooltip={`Active systematic drafts in ${isCurrentYear ? "the current month" : year < currentYear ? `December ${year}` : `January ${year}`}. The carryover preview annualizes it (x12). Already-scheduled ${year + 1} drafts: ${money(kpis.nextYearScheduled)}.`}
            />
          </div>

          {licensing.enabled && (
            <ScheduledIpsAppointmentsTile
              profile={profile}
              members={members}
              agencySettings={agencySettings}
              officeFilter={officeFilter}
              year={year}
              demo={demo}
              showToast={showToast}
            />
          )}

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 dark:border-slate-800 flex items-center justify-between">
              <h2 className="font-bold text-gray-900 dark:text-slate-100">IPS Accounts · {year}</h2>
              <span className="text-xs font-semibold text-gray-400">{rows.length} account{rows.length === 1 ? "" : "s"}</span>
            </div>
            {rows.length === 0 ? (
              <p className="p-10 text-center text-sm text-gray-400 dark:text-slate-400">No IPS accounts for this view yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 dark:bg-slate-800 text-[10px] uppercase tracking-wider text-gray-500 dark:text-slate-400">
                    <tr>
                      <th className="text-left px-4 py-3">Client Ref</th>
                      <th className="text-left px-4 py-3">Type</th>
                      <th className="text-left px-4 py-3">Rep</th>
                      <th className="text-left px-4 py-3">Office</th>
                      <th className="text-left px-4 py-3">Opened</th>
                      <th className="text-left px-4 py-3">Status</th>
                      <th className="text-right px-4 py-3">Current $/mo</th>
                      <th className="text-right px-4 py-3">{ytdLabel} Lump Sums</th>
                      <th className="text-right px-4 py-3">{ytdLabel} Drafts</th>
                      <th className="text-right px-4 py-3">Est. Comm</th>
                      <th className="text-right px-4 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                    {rows.map((row) => {
                      const a = row.account;
                      const terminal = a.status === "closed" || a.status === "transferred";
                      return (
                        <tr key={a.id} className="hover:bg-gray-50/60 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-3 font-bold text-gray-900 dark:text-slate-100">
                            {a.client_reference}
                          </td>
                          <td className="px-4 py-3 text-gray-600 dark:text-slate-300">
                            {IPS_ACCOUNT_TYPE_LABELS[a.account_type as IpsAccountType] || a.account_type}
                            <span className="block text-[10px] font-semibold text-gray-500 dark:text-slate-400">{IPS_COMP_SCHEDULE_LABELS[compScheduleOf(a)]}</span>
                          </td>
                          <td className="px-4 py-3 text-gray-600 dark:text-slate-300">{teamNameById.get(a.producer_id) || "—"}</td>
                          <td className="px-4 py-3 text-gray-600 dark:text-slate-300">{(a.office_id && officeNameById.get(a.office_id)) || "—"}</td>
                          <td className="px-4 py-3 text-gray-600 dark:text-slate-300">{a.opened_date}</td>
                          <td className="px-4 py-3">
                            <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${STATUS_BADGES[a.status] || STATUS_BADGES.closed}`}>{a.status}</span>
                            {a.closed_date && <span className="block text-[10px] text-gray-400 mt-0.5">{a.closed_date}</span>}
                          </td>
                          <td className="px-4 py-3 text-right font-bold text-gray-900 dark:text-slate-100">{money(row.currentMonthly)}</td>
                          <td className="px-4 py-3 text-right text-gray-700 dark:text-slate-200">{money(row.yearLumpSumYtd)}</td>
                          <td className="px-4 py-3 text-right text-gray-700 dark:text-slate-200">{money(row.yearSystematicYtd)}</td>
                          <td className="px-4 py-3 text-right font-bold text-teal-700 dark:text-teal-300">
                            <EstCommCell earned={revenue?.byAccount.get(a.id)} runRate={runRates?.byAccount.get(a.id)} ytdLabel={ytdLabel} />
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex justify-end gap-1.5 whitespace-nowrap">
                              <RowButton onClick={() => setAction({ kind: "deposit", row })}>+ Add Lump-Sum Deposit</RowButton>
                              <RowButton onClick={() => setAction({ kind: "comp", row })}>Edit Commission</RowButton>
                              {!terminal && <RowButton onClick={() => setAction({ kind: "contribution", row })}>Update Monthly Contribution</RowButton>}
                              {!terminal && <RowButton onClick={() => setAction({ kind: "status", row })}>Pause / Close / Transfer</RowButton>}
                              {canDelete(a.producer_id) && (
                                <RowButton danger onClick={() => setDeleting(row)}>
                                  <Trash2 size={12} className="inline -mt-0.5 mr-1" />Delete
                                </RowButton>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {showLogModal && (
        <LogIpsAccountModal
          defaultProducerId={reps.some((r) => r.id === profile.id) ? profile.id : reps[0]?.id || ""}
          defaultOfficeId={officeFilter !== "all" ? officeFilter : profile.office_id || null}
          reps={reps}
          offices={offices}
          licensing={licensing}
          config={config}
          onClose={() => setShowLogModal(false)}
          onSaved={load}
          showToast={showToast}
        />
      )}

      {action && action.kind !== "comp" && <RowActionModal action={action} agencyId={agencyId} onClose={() => setAction(null)} onSaved={load} showToast={showToast} />}
      {action && action.kind === "comp" && (
        <EditCommissionModal row={action.row} agencyId={agencyId} licensing={licensing} reps={reps} onClose={() => setAction(null)} onSaved={load} showToast={showToast} />
      )}
      {deleting && data && (
        <DeleteAccountModal
          row={deleting}
          agencyId={agencyId}
          depositCount={data.deposits.filter((d) => d.account_id === deleting.account.id).length}
          scheduleCount={data.schedules.filter((s) => s.account_id === deleting.account.id).length}
          onClose={() => setDeleting(null)}
          onDeleted={(id) => {
            setData((prev) =>
              prev && {
                accounts: prev.accounts.filter((x) => x.id !== id),
                deposits: prev.deposits.filter((d) => d.account_id !== id),
                schedules: prev.schedules.filter((s) => s.account_id !== id),
              }
            );
            load();
          }}
          showToast={showToast}
        />
      )}
    </div>
  );
}

function KpiCard({
  icon,
  title,
  value,
  lines,
  tooltip,
  secondary,
}: {
  icon: React.ReactNode;
  title: string;
  value: string;
  lines: string[];
  tooltip?: string;
  secondary?: { label: string; value: string; detail?: string };
}) {
  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-5">
      <div className="flex items-center gap-2 text-teal-600 mb-2">
        {icon}
        <p className="text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400">{title}</p>
        {tooltip && <InfoTooltip text={tooltip} />}
      </div>
      <p className="text-3xl font-black text-gray-900 dark:text-slate-100">{value}</p>
      {secondary && (
        <div className="mt-3 pt-3 border-t border-gray-100 dark:border-slate-800">
          <p className="text-[10px] font-bold uppercase tracking-wider text-teal-700 dark:text-teal-300">{secondary.label}</p>
          <p className="text-xl font-black text-gray-900 dark:text-slate-100">{secondary.value}</p>
          {secondary.detail && <p className="text-xs font-semibold text-gray-500 dark:text-slate-400">{secondary.detail}</p>}
        </div>
      )}
      <div className="mt-2 space-y-0.5">
        {lines.map((l) => (
          <p key={l} className="text-xs font-semibold text-gray-500 dark:text-slate-400">{l}</p>
        ))}
      </div>
    </div>
  );
}

// $0-upfront schedules (advisory, 12b-1 trail-only) lead with the ongoing run-rate; upfront schedules lead with
// the upfront earned this year and show the trail run-rate underneath.
function EstCommCell({
  earned,
  runRate,
  ytdLabel,
}: {
  earned?: { upfront: number; trails: number; advisory: number; total: number };
  runRate?: IpsRunRate;
  ytdLabel: string;
}) {
  const annual = runRate?.annual ?? 0;
  if (runRate && isZeroUpfrontSchedule(runRate.schedule)) {
    return (
      <div className="whitespace-nowrap">
        <span>{money(cents(annual))}/yr · {money(cents(annual / 4))}/qtr</span>
        <span className="block text-[10px] font-semibold text-gray-500 dark:text-slate-400">{money(cents(earned?.total ?? 0))} {ytdLabel} accrued</span>
      </div>
    );
  }
  return (
    <div className="whitespace-nowrap">
      <span>{money(cents(earned?.upfront ?? 0))}</span>
      {annual > 0 && <span className="block text-[10px] font-semibold text-gray-500 dark:text-slate-400">+ {money(cents(annual))}/yr trail</span>}
    </div>
  );
}

function RowButton({ onClick, danger, children }: { onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  const tone = danger
    ? "bg-red-50 hover:bg-red-100 text-red-700 dark:bg-red-500/10 dark:text-red-300 dark:hover:bg-red-500/20"
    : "bg-gray-100 hover:bg-teal-50 hover:text-teal-700 dark:hover:text-teal-300 text-gray-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-teal-500/10";
  return (
    <button type="button" onClick={onClick} className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold ${tone}`}>
      {children}
    </button>
  );
}

function DeleteAccountModal({
  row,
  agencyId,
  depositCount,
  scheduleCount,
  onClose,
  onDeleted,
  showToast,
}: {
  row: IpsAccountRow;
  agencyId: string;
  depositCount: number;
  scheduleCount: number;
  onClose: () => void;
  onDeleted: (accountId: string) => void;
  showToast: (msg: string, type?: "success" | "error") => void;
}) {
  const a = row.account;
  const [deleting, setDeleting] = useState(false);
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

  const confirmDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await deleteIpsAccount(a.id, agencyId);
      showToast(`${a.client_reference} deleted. IPS New Money has been recalculated.`, "success");
      onDeleted(a.id);
      onClose();
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "Could not delete this IPS account.", "error");
      setDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50" onMouseDown={(e) => e.target === e.currentTarget && !deleting && onClose()}>
      <div role="alertdialog" aria-modal="true" aria-label="Delete IPS Account" className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-md w-full p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
            <Trash2 size={18} className="text-red-600" /> Delete IPS Account
          </h2>
          <button type="button" onClick={onClose} disabled={deleting} aria-label="Close" className="p-1 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-3 text-sm text-gray-700 dark:text-slate-300">
          <p>
            Deleting permanently removes <span className="font-bold text-gray-900 dark:text-slate-100">{a.client_reference}</span> along with all logged
            lump-sum deposits and monthly contribution schedules, recalculating YTD and Projected IPS New Money immediately.
          </p>
          <p className="text-xs text-gray-500 dark:text-slate-400">
            {IPS_ACCOUNT_TYPE_LABELS[a.account_type as IpsAccountType] || a.account_type} · opened {a.opened_date} · {plural(depositCount, "deposit")} ·{" "}
            {plural(scheduleCount, "contribution schedule")}
          </p>
          <p className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200 text-xs font-semibold">
            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            <span>
              Tip: If a real client stopped contributing or moved their account, use <strong>Pause / Close / Transfer</strong> instead so prior months&apos;
              New Money stays intact.
            </span>
          </p>
          <p className="text-xs font-bold text-red-600 dark:text-red-400">This can&apos;t be undone.</p>
        </div>

        <div className="flex gap-3 pt-4 mt-4 border-t border-gray-100 dark:border-slate-800">
          <button type="button" onClick={onClose} disabled={deleting} className="flex-1 py-2.5 bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-200 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-slate-700">
            Cancel
          </button>
          <button
            type="button"
            onClick={confirmDelete}
            disabled={deleting}
            className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold rounded-xl inline-flex items-center justify-center gap-2"
          >
            {deleting && <Loader2 size={14} className="animate-spin" />} Delete Permanently
          </button>
        </div>
      </div>
    </div>
  );
}

const rateDraft = (v: unknown): number | "" => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? "" : Number(v));

function EditCommissionModal({
  row,
  agencyId,
  licensing,
  reps,
  onClose,
  onSaved,
  showToast,
}: {
  row: IpsAccountRow;
  agencyId: string;
  licensing: IpsLicensing;
  reps: IpsRepOption[];
  onClose: () => void;
  onSaved: () => void;
  showToast: (msg: string, type?: "success" | "error") => void;
}) {
  const a = row.account;
  const [saving, setSaving] = useState(false);
  const [comp, setComp] = useState<IpsCompDraft>(() => ({
    schedule: compScheduleOf(a),
    customUpfront: rateDraft(a.custom_upfront_rate),
    customTrail: rateDraft(a.custom_annual_trail_rate),
    nonCommissionable: rateDraft(a.non_commissionable_amount) || "",
  }));
  const advisoryNeedsIar = comp.schedule === "advisory_aum" && !reps.some((r) => r.id === a.producer_id && r.iar);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (advisoryNeedsIar) return showToast("Advisory accounts can only be credited to the Owner or an IAR-authorized rep.", "error");
    const upfront = toNullableRate(comp.customUpfront);
    const trail = toNullableRate(comp.customTrail);
    if ((upfront !== null && upfront > 100) || (trail !== null && trail > 100)) return showToast("Custom rates are percentages between 0 and 100.", "error");
    setSaving(true);
    try {
      await updateIpsAccountComp(a.id, agencyId, {
        compSchedule: comp.schedule,
        customUpfrontRate: comp.schedule === "zero_comp" || comp.schedule === "advisory_aum" ? null : upfront,
        customAnnualTrailRate: comp.schedule === "zero_comp" ? null : trail,
        nonCommissionableAmount: Number(comp.nonCommissionable) || 0,
      });
      showToast(`Commission settings saved for ${a.client_reference}.`, "success");
      onSaved();
      onClose();
    } catch (err: any) {
      showToast(err?.message || "Could not save commission settings.", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Edit commission" className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-md w-full p-6">
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-lg font-bold text-gray-900 dark:text-slate-100">Edit Commission</h2>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="p-1 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800">
            <X size={18} />
          </button>
        </div>
        <p className="text-xs text-gray-500 dark:text-slate-400 mb-5">
          {a.client_reference} · {IPS_ACCOUNT_TYPE_LABELS[a.account_type as IpsAccountType] || a.account_type}
        </p>
        <form onSubmit={submit} className="space-y-4">
          <IpsCompFields accountType={a.account_type} licensing={licensing} value={comp} onChange={setComp} />
          {advisoryNeedsIar && (
            <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">This account&apos;s credited rep isn&apos;t the Owner or IAR-authorized.</p>
          )}
          <p className="text-[11px] text-gray-500 dark:text-slate-400">Changes recalculate this account&apos;s commission for every period, including past months.</p>
          <div className="flex gap-3 pt-3 border-t border-gray-100 dark:border-slate-800">
            <button type="button" onClick={onClose} disabled={saving} className="flex-1 py-2.5 bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-200 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-slate-700">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white font-bold rounded-xl inline-flex items-center justify-center gap-2">
              {saving && <Loader2 size={14} className="animate-spin" />} Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function RowActionModal({
  action,
  agencyId,
  onClose,
  onSaved,
  showToast,
}: {
  action: RowAction;
  agencyId: string;
  onClose: () => void;
  onSaved: () => void;
  showToast: (msg: string, type?: "success" | "error") => void;
}) {
  const a = action.row.account;
  const today = toIsoDate(new Date());
  const [saving, setSaving] = useState(false);
  const [amount, setAmount] = useState<number | "">(action.kind === "contribution" ? action.row.currentMonthly || "" : "");
  const [date, setDate] = useState(today);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [notes, setNotes] = useState("");
  const [depositRate, setDepositRate] = useState<number | "">("");
  const [status, setStatus] = useState<IpsStatus>(a.status === "paused" ? "active" : "paused");
  const schedule = compScheduleOf(a);
  const hasUpfront = schedule !== "advisory_aum" && schedule !== "zero_comp";

  const title =
    action.kind === "deposit" ? "Add Lump-Sum Deposit" : action.kind === "contribution" ? "Update Monthly Contribution" : "Pause / Close / Transfer Account";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    try {
      if (action.kind === "deposit") {
        const n = Number(amount) || 0;
        if (n <= 0) return showToast("Enter a deposit amount.", "error");
        if (date < a.opened_date) return showToast("Deposit date can't be before the account was opened.", "error");
        if (a.closed_date && date > a.closed_date) return showToast("Deposit date can't be after the account closed.", "error");
        const override = hasUpfront ? toNullableRate(depositRate) : null;
        if (override !== null && override > 100) return showToast("Upfront % must be between 0 and 100.", "error");
        setSaving(true);
        await addIpsDeposit({ agencyId, accountId: a.id, amount: n, fundedDate: date, notes, customUpfrontRate: override });
        showToast(`${money(n)} deposit logged for ${a.client_reference}.`, "success");
      } else if (action.kind === "contribution") {
        const n = Number(amount) || 0;
        if (n < 0) return showToast("Monthly contribution can't be negative.", "error");
        if (month < a.opened_date.slice(0, 7)) return showToast("Effective month can't be before the account was opened.", "error");
        setSaving(true);
        await setIpsMonthlyContribution(a.id, n, firstOfMonth(month));
        showToast(n > 0 ? `${a.client_reference}: ${money(n)}/mo from ${fmtMonth(month)}.` : `${a.client_reference}: drafts stop from ${fmtMonth(month)}.`, "success");
      } else {
        const effective = status === "paused" ? firstOfMonth(month) : status === "active" ? today : date;
        if (effective < a.opened_date.slice(0, status === "paused" ? 7 : 10)) return showToast("Effective date can't be before the account was opened.", "error");
        setSaving(true);
        await setIpsAccountStatus(a.id, status, effective);
        showToast(`${a.client_reference} is now ${status}.`, "success");
      }
      onSaved();
      onClose();
    } catch (err: any) {
      showToast(err?.message || "Could not save.", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-md w-full p-6">
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-lg font-bold text-gray-900 dark:text-slate-100">{title}</h2>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="p-1 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800">
            <X size={18} />
          </button>
        </div>
        <p className="text-xs text-gray-500 dark:text-slate-400 mb-5">
          {a.client_reference} · {IPS_ACCOUNT_TYPE_LABELS[a.account_type as IpsAccountType] || a.account_type}
        </p>

        <form onSubmit={submit} className="space-y-4">
          {action.kind === "deposit" && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Amount</label>
                  <FormattedNumberInput allowDecimal value={amount} onChange={setAmount} placeholder="$0" className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Funded Date</label>
                  <input type="date" required min={a.opened_date} max={a.closed_date || undefined} value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
                </div>
              </div>
              {hasUpfront && (
                <div>
                  <label className={labelCls}>
                    Custom Upfront % for this purchase (Optional)
                  </label>
                  <FormattedNumberInput allowDecimal prefix="" value={depositRate} onChange={setDepositRate} placeholder="Account / schedule rate" className={inputCls} />
                  <p className="mt-1 text-[11px] text-gray-500 dark:text-slate-400">E.g. 0 for a NAV purchase. Leave blank to use the account&apos;s rate.</p>
                </div>
              )}
              <div>
                <label className={labelCls}>Notes (Optional)</label>
                <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
              </div>
            </>
          )}

          {action.kind === "contribution" && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>New Monthly ($/mo)</label>
                  <FormattedNumberInput allowDecimal value={amount} onChange={setAmount} placeholder="$0" className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Effective Month</label>
                  <input type="month" required min={a.opened_date.slice(0, 7)} value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls} />
                </div>
              </div>
              <p className="flex items-start gap-1.5 text-[11px] text-gray-500 dark:text-slate-400">
                <CalendarClock size={13} className="shrink-0 mt-0.5" />
                Months before {fmtMonth(month)} keep their recorded rate - past months and years never change. Enter $0 to stop drafts from that month.
              </p>
            </>
          )}

          {action.kind === "status" && (
            <>
              <div>
                <label className={labelCls}>New Status</label>
                <select value={status} onChange={(e) => setStatus(e.target.value as IpsStatus)} className={inputCls}>
                  {a.status === "paused" && <option value="active">Resume (Active)</option>}
                  {a.status !== "paused" && <option value="paused">Paused</option>}
                  <option value="closed">Closed</option>
                  <option value="transferred">Transferred</option>
                </select>
              </div>
              {status === "paused" && (
                <div>
                  <label className={labelCls}>First Paused Month</label>
                  <input type="month" required min={a.opened_date.slice(0, 7)} value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls} />
                  <p className="mt-1 text-[11px] text-gray-500 dark:text-slate-400">No drafts from {fmtMonth(month)} on. Resume later and set a new rate with Update Monthly Contribution.</p>
                </div>
              )}
              {(status === "closed" || status === "transferred") && (
                <div>
                  <label className={labelCls}>{status === "closed" ? "Closed" : "Transferred"} Date</label>
                  <input type="date" required min={a.opened_date} max={today} value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
                  <p className="mt-1 text-[11px] text-gray-500 dark:text-slate-400">The draft for this month still counts; nothing is drafted after it. This can&apos;t be undone.</p>
                </div>
              )}
              {status === "active" && <p className="text-[11px] text-gray-500 dark:text-slate-400">Resumes the account. Restart drafts with Update Monthly Contribution.</p>}
            </>
          )}

          <div className="flex gap-3 pt-3 border-t border-gray-100 dark:border-slate-800">
            <button type="button" onClick={onClose} disabled={saving} className="flex-1 py-2.5 bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-200 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-slate-700">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white font-bold rounded-xl inline-flex items-center justify-center gap-2">
              {saving && <Loader2 size={14} className="animate-spin" />} Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
