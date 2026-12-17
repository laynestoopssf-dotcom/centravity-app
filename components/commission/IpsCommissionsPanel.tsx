"use client";

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Briefcase, Loader2, Pencil, X } from "lucide-react";
import InfoTooltip from "../ui/InfoTooltip";
import FormattedNumberInput from "../ui/FormattedNumberInput";
import { isOwnerLevelRole } from "../../utils/roles";
import { isPublicDemoMode, rosterWithViewer, subscribePublicDemoMode } from "../../utils/publicDemoMode";
import type { IpsData } from "../../utils/ipsMath";
import {
  DEFAULT_REP_COMP_PLAN,
  REP_COMP_BUCKETS,
  REP_COMP_BUCKET_LABELS,
  computeRepIpsPayout,
  isIpsEligibleRep,
  normalizeIpsCommissionConfig,
  repBucketAccess,
  resolveIpsLicensing,
  summarizeIpsPayroll,
  type RepCompBucket,
  type RepCompPlan,
  type RepPayout,
  type VulPolicyRow,
} from "../../utils/ipsCommissionMath";
import { fetchIpsCommissionFeed, fetchIpsRepCompPlans, fetchVulPolicies, saveIpsRepCompPlan } from "../../utils/ipsPayrollApi";

// =============================================================================
// IPS & Securities payroll on the Commissions tab. Renders nothing unless the agency has IPS on and the member
// is the Owner or an active Registered Rep. The data feed (ips_commission_feed) and ips_rep_comp_plans RLS scope
// what each viewer can load: payroll viewers see the agency, a Registered Rep only their own accounts and plan.
// Payouts follow utils/ipsCommissionMath.ts computeRepIpsPayout; the Owner's figures are production, not payroll.
// =============================================================================

const CONTROL =
  "w-full p-2 rounded-lg outline-none text-sm font-bold bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500";

const money = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const fullName = (m: any) => `${m?.first_name || ""} ${m?.last_name || ""}`.trim() || "Unnamed";

const FLAT_HINT: Record<RepCompBucket, string> = {
  funds: "% of funded new money",
  annuities: "% of funded new money",
  vul: "% of collected premium",
  advisory: "annual % of balance (paid quarterly)",
  trails: "annual % of balance (paid monthly)",
};

interface FeedState {
  data: IpsData;
  plans: Record<string, RepCompPlan>;
  vul: VulPolicyRow[];
}

function useIpsPayrollFeed(agencyId: string | undefined, year: number, enabled: boolean, reloadKey: number) {
  const [state, setState] = useState<FeedState | null>(null);
  useEffect(() => {
    if (!enabled || !agencyId) return;
    let cancelled = false;
    Promise.all([fetchIpsCommissionFeed(), fetchIpsRepCompPlans(agencyId), fetchVulPolicies(agencyId, year)]).then(([data, plans, vul]) => {
      if (!cancelled) setState({ data, plans, vul });
    });
    return () => {
      cancelled = true;
    };
  }, [agencyId, year, enabled, reloadKey]);
  return enabled ? state : null;
}

export default function IpsCommissionsPanel({
  mode,
  profile,
  team,
  member,
  agencySettings,
  commissionMonth,
  onPayouts,
}: {
  /** "team": payroll overview (payroll viewers). "member": one person's statement. */
  mode: "team" | "member";
  profile: any;
  team: any[];
  member?: any;
  agencySettings: any;
  commissionMonth: string;
  /** Receives the computed payouts once the IPS feed has loaded (and on every recompute). */
  onPayouts?: (payouts: Map<string, RepPayout>) => void;
}) {
  const licensing = useMemo(() => resolveIpsLicensing(agencySettings), [agencySettings]);
  const config = useMemo(() => normalizeIpsCommissionConfig(agencySettings?.ips_commission_config), [agencySettings]);
  const [year, month] = useMemo(() => {
    const [y, m] = (commissionMonth || "").split("-").map(Number);
    const now = new Date();
    return [y || now.getFullYear(), m || now.getMonth() + 1];
  }, [commissionMonth]);
  const [reloadKey, setReloadKey] = useState(0);
  const [editing, setEditing] = useState<any | null>(null);
  const canEditPlans = isOwnerLevelRole(profile?.role);

  const demo = useSyncExternalStore(subscribePublicDemoMode, isPublicDemoMode, () => false);
  const members = useMemo(() => rosterWithViewer<any>(team, profile, demo).filter((m: any) => isIpsEligibleRep(m)), [team, profile, demo]);

  const relevant = licensing.enabled && (mode === "team" ? members.length > 0 : isIpsEligibleRep(member));
  const feed = useIpsPayrollFeed(profile?.agency_id, year, relevant, reloadKey);

  const payouts = useMemo(() => {
    if (!feed) return new Map<string, RepPayout>();
    const out = new Map<string, RepPayout>();
    const targets = mode === "team" ? members : member ? [member] : [];
    for (const m of targets) {
      out.set(
        m.id,
        computeRepIpsPayout({ member: m, plan: feed.plans[m.id] ?? null, licensing, config, data: feed.data, vulPolicies: feed.vul, year, month })
      );
    }
    return out;
  }, [feed, mode, members, member, licensing, config, year, month]);

  const onPayoutsRef = useRef(onPayouts);
  onPayoutsRef.current = onPayouts;
  useEffect(() => {
    if (!relevant) onPayoutsRef.current?.(new Map());
    else if (feed) onPayoutsRef.current?.(payouts);
  }, [relevant, feed, payouts]);

  if (!relevant) return null;

  const header = (
    <div className="p-5 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800/50 flex items-center justify-between gap-3">
      <div>
        <h3 className="font-bold text-gray-900 dark:text-slate-100 text-sm tracking-wide flex items-center gap-2">
          <Briefcase size={16} className="text-teal-600 dark:text-teal-400" /> IPS &amp; SECURITIES COMMISSIONS
          <InfoTooltip text="Upfront lands in the month a purchase is funded (lump sums) or drafted (monthly). Advisory fees land in the quarter's last month, pro-rated by days. VUL lands as premium is collected. The Owner's IPS figures are tracked as production, separate from payroll." />
        </h3>
        <p className="text-[10px] font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider mt-0.5">
          {new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" })}
        </p>
      </div>
    </div>
  );

  if (!feed) {
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
        {header}
        <div className="p-8 flex justify-center">
          <Loader2 className="animate-spin text-gray-400 dark:text-slate-400" />
        </div>
      </div>
    );
  }

  const planEditor = editing && (
    <RepPlanModal
      member={editing}
      agencyId={profile.agency_id}
      plan={feed.plans[editing.id] ?? null}
      access={repBucketAccess(editing, licensing)}
      onClose={() => setEditing(null)}
      onSaved={() => setReloadKey((k) => k + 1)}
    />
  );

  if (mode === "team") {
    const all = members.map((m: any) => ({ m, p: payouts.get(m.id) })).filter((r): r is { m: any; p: RepPayout } => !!r.p);
    const totals = summarizeIpsPayroll(all.map((r) => r.p));
    const staff = all.filter((r) => !r.p.isOwner);
    const owners = all.filter((r) => r.p.isOwner);
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
        {header}
        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="rounded-xl ui-tint-emerald border p-4">
            <p className="text-[10px] font-bold uppercase tracking-wider">Staff IPS Payroll</p>
            <p className="text-2xl font-black">{money(totals.staffPayroll)}</p>
            <p className="text-[11px] font-semibold opacity-80">Registered Reps only</p>
          </div>
          <div className="rounded-xl ui-tint-purple border p-4">
            <p className="text-[10px] font-bold uppercase tracking-wider">Owner IPS Production (tracked separately)</p>
            <p className="text-2xl font-black">{money(totals.ownerProduction)}</p>
            <p className="text-[11px] font-semibold opacity-80">{owners.map((r) => fullName(r.m)).join(", ") || "—"} · not payroll</p>
          </div>
        </div>
        {staff.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-gray-500 dark:text-slate-400">No active Registered Reps. Flag one in Settings → Team Management.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-slate-800 text-[10px] uppercase tracking-wider text-gray-500 dark:text-slate-400">
                <tr>
                  <th className="text-left px-5 py-2.5">Rep</th>
                  <th className="text-right px-5 py-2.5">Agency Commission</th>
                  <th className="text-right px-5 py-2.5">Rep Payout</th>
                  {canEditPlans && <th className="text-right px-5 py-2.5">Plan</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                {staff.map(({ m, p }) => (
                  <tr key={m.id}>
                    <td className="px-5 py-3 font-bold text-gray-900 dark:text-slate-100">
                      {fullName(m)}
                      {p.missingPlan && <span className="ml-2 text-[10px] font-bold uppercase text-amber-700 dark:text-amber-300">No plan set</span>}
                    </td>
                    <td className="px-5 py-3 text-right text-gray-700 dark:text-slate-200">{money(p.agencyCommission)}</td>
                    <td className="px-5 py-3 text-right font-black text-emerald-700 dark:text-emerald-300">{money(p.payout)}</td>
                    {canEditPlans && (
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setEditing(m)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-gray-100 hover:bg-teal-50 text-gray-700 hover:text-teal-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-teal-500/10 dark:hover:text-teal-300"
                        >
                          <Pencil size={12} /> Edit Plan
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {planEditor}
      </div>
    );
  }

  const p = payouts.get(member.id);
  if (!p) return null;
  const lines = p.lines.filter((l) => l.allowed);
  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
      {header}
      <div className="p-4 space-y-2">
        {p.isOwner && (
          <p className="text-xs font-semibold rounded-lg ui-tint-purple border px-3 py-2">Owner production: the agency keeps 100% of this commission. It's not payroll.</p>
        )}
        {p.missingPlan && (
          <p className="text-xs font-semibold rounded-lg ui-tint-amber border px-3 py-2">
            No IPS & Securities Commission Plan is set for this rep yet, so payouts show $0.{canEditPlans ? " Set one below." : " Ask an owner or admin to set one."}
          </p>
        )}
        {lines.map((l) => (
          <div key={l.bucket} className="flex items-center justify-between p-3 rounded-xl border border-gray-100 dark:border-slate-800">
            <div className="w-2/5">
              <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-0.5">{REP_COMP_BUCKET_LABELS[l.bucket]}</p>
              <p className="font-black text-gray-900 dark:text-slate-100">{money(l.base)}</p>
            </div>
            <div className="w-1/3 text-center">
              <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-0.5">Agency Comm</p>
              <p className="text-sm font-bold text-gray-700 dark:text-slate-200">{money(l.agencyCommission)}</p>
            </div>
            <div className="w-1/3 text-right">
              <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-0.5">
                {p.isOwner ? "Production" : l.mode === "flat" ? `${l.rate}% ${FLAT_HINT[l.bucket]}` : `${l.rate}% of agency`}
              </p>
              <p className="font-black text-emerald-700 dark:text-emerald-300">{money(l.payout)}</p>
            </div>
          </div>
        ))}
        <div className="pt-3 mt-1 border-t border-gray-100 dark:border-slate-800 flex items-center justify-between">
          <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">{p.isOwner ? "Owner IPS Production" : "IPS & Securities Payout"}</span>
          <span className="text-xl font-black text-emerald-700 dark:text-emerald-300">{money(p.payout)}</span>
        </div>
        {canEditPlans && !p.isOwner && (
          <button
            type="button"
            onClick={() => setEditing(member)}
            className="w-full mt-2 inline-flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-bold bg-gray-100 hover:bg-teal-50 text-gray-700 hover:text-teal-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-teal-500/10 dark:hover:text-teal-300"
          >
            <Pencil size={14} /> Edit IPS &amp; Securities Commission Plan
          </button>
        )}
      </div>
      {planEditor}
    </div>
  );
}

function RepPlanModal({
  member,
  agencyId,
  plan,
  access,
  onClose,
  onSaved,
}: {
  member: any;
  agencyId: string;
  plan: RepCompPlan | null;
  access: Record<RepCompBucket, boolean>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<RepCompPlan>(() => plan ?? DEFAULT_REP_COMP_PLAN);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (b: RepCompBucket, patch: Partial<RepCompPlan[RepCompBucket]>) => setDraft((d) => ({ ...d, [b]: { ...d[b], ...patch } }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (REP_COMP_BUCKETS.some((b) => !(draft[b].rate >= 0 && draft[b].rate <= 100))) return setError("Rates are percentages between 0 and 100.");
    setSaving(true);
    setError(null);
    try {
      await saveIpsRepCompPlan(agencyId, member.id, draft);
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err?.message || "Could not save the plan.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="IPS & Securities Commission Plan" className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-lg font-bold text-gray-900 dark:text-slate-100">IPS &amp; Securities Commission Plan</h2>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="p-1 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800">
            <X size={18} />
          </button>
        </div>
        <p className="text-xs text-gray-500 dark:text-slate-400 mb-5">{fullName(member)} · applies to every month, including past months.</p>
        <form onSubmit={save} className="space-y-3">
          {REP_COMP_BUCKETS.map((b) => (
            <div key={b} className={`rounded-xl border border-gray-200 dark:border-slate-800 p-3 ${access[b] ? "" : "opacity-60"}`}>
              <div className="flex items-center justify-between mb-2">
                <p className="text-xs font-bold text-gray-900 dark:text-slate-100">{REP_COMP_BUCKET_LABELS[b]}</p>
                {!access[b] && (
                  <span className="text-[10px] font-bold uppercase text-gray-500 dark:text-slate-400">
                    {b === "advisory" || b === "trails" ? "IAR only" : "License off"}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <select value={draft[b].mode} onChange={(e) => set(b, { mode: e.target.value === "flat" ? "flat" : "split" })} className={CONTROL}>
                    <option value="split">% of agency commission</option>
                    <option value="flat">{FLAT_HINT[b]}</option>
                  </select>
                </div>
                <FormattedNumberInput allowDecimal prefix="" value={draft[b].rate} onChange={(v) => set(b, { rate: v === "" ? 0 : v })} placeholder="%" className={CONTROL} />
              </div>
            </div>
          ))}
          {error && <p className="text-xs font-semibold text-red-700 dark:text-red-300">{error}</p>}
          <div className="flex gap-3 pt-3 border-t border-gray-100 dark:border-slate-800">
            <button type="button" onClick={onClose} disabled={saving} className="flex-1 py-2.5 bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-200 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-slate-700">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white font-bold rounded-xl inline-flex items-center justify-center gap-2">
              {saving && <Loader2 size={14} className="animate-spin" />} Save Plan
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
