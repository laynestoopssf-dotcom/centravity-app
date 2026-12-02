"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Loader2, PiggyBank, ShieldAlert, X } from "lucide-react";
import FormattedNumberInput from "../ui/FormattedNumberInput";
import InfoTooltip from "../ui/InfoTooltip";
import { createIpsAccount, fetchLinkableLifePolicies, type LinkableLifePolicy } from "../../utils/ipsApi";
import { IPS_ACCOUNT_TYPES, IPS_ACCOUNT_TYPE_LABELS, firstOfMonth, toIsoDate, type IpsAccountType } from "../../utils/ipsMath";
import { formatDollars } from "../../utils/formatNumber";

// "Log New IPS Account / Funding". One atomic ips_create_account RPC call creates the account, its initial
// lump-sum deposit and its first monthly schedule. Choosing Account Type = VUL lets the rep link an existing,
// not-yet-linked Life policy so the Life app (policies row) and the IPS New Money (this account) are each
// counted once.

const inputCls =
  "w-full p-2.5 bg-white dark:bg-slate-950 border border-gray-300 dark:border-slate-700 rounded-lg outline-none focus:ring-2 focus:ring-teal-600 text-sm font-bold text-gray-900 dark:text-slate-100";
const labelCls = "flex items-center gap-1 text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1";

export interface IpsRepOption {
  id: string;
  name: string;
  office_id?: string | null;
}

export default function LogIpsAccountModal({
  agencyId,
  defaultProducerId,
  defaultOfficeId,
  reps,
  offices,
  productLines,
  linkedPolicyIds,
  teamNameById,
  onClose,
  onSaved,
  showToast,
}: {
  agencyId: string;
  defaultProducerId: string;
  defaultOfficeId: string | null;
  reps: IpsRepOption[];
  offices: { id: string; name: string }[];
  productLines: { name: string; parent: string }[];
  linkedPolicyIds: Set<string>;
  teamNameById: Map<string, string>;
  onClose: () => void;
  onSaved: () => void;
  showToast: (msg: string, type?: "success" | "error") => void;
}) {
  const today = toIsoDate(new Date());
  const [clientReference, setClientReference] = useState("");
  const [officeId, setOfficeId] = useState<string>(defaultOfficeId || offices[0]?.id || "");
  const [producerId, setProducerId] = useState(defaultProducerId);
  const [accountType, setAccountType] = useState<IpsAccountType>("other");
  const [openedDate, setOpenedDate] = useState(today);
  const [initialAmount, setInitialAmount] = useState<number | "">("");
  const [monthlyAmount, setMonthlyAmount] = useState<number | "">("");
  // "" = follow the funded month until the user picks a First Draft Month explicitly.
  const [firstDraftChoice, setFirstDraftChoice] = useState("");
  const firstDraftMonth = firstDraftChoice || openedDate.slice(0, 7);
  const [linkedPolicyId, setLinkedPolicyId] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [linkable, setLinkable] = useState<LinkableLifePolicy[] | null>(null);

  useEffect(() => {
    if (accountType !== "vul" || linkable) return;
    let cancelled = false;
    fetchLinkableLifePolicies(agencyId, productLines, linkedPolicyIds)
      .then((rows) => !cancelled && setLinkable(rows))
      .catch((err) => {
        console.error("[IPS] linkable Life policies fetch failed", err);
        if (!cancelled) setLinkable([]);
      });
    return () => {
      cancelled = true;
    };
  }, [accountType, linkable, agencyId, productLines, linkedPolicyIds]);

  const linkableForRep = useMemo(() => (linkable || []).filter((p) => !producerId || p.user_id === producerId), [linkable, producerId]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const initial = Number(initialAmount) || 0;
    const monthly = Number(monthlyAmount) || 0;
    if (!clientReference.trim()) return showToast("Enter a client / household reference.", "error");
    if (initial <= 0 && monthly <= 0) return showToast("Enter an initial lump sum, a monthly contribution, or both.", "error");
    if (openedDate > today) return showToast("Funded / opened date can't be in the future.", "error");
    if (monthly > 0 && firstDraftMonth < openedDate.slice(0, 7)) return showToast("First draft month can't be before the funded month.", "error");
    setSaving(true);
    try {
      await createIpsAccount({
        officeId: officeId || null,
        producerId,
        clientReference: clientReference.trim(),
        accountType,
        openedDate,
        initialAmount: initial,
        monthlyAmount: monthly,
        firstDraftMonth: monthly > 0 ? firstOfMonth(firstDraftMonth) : null,
        linkedPolicyId: accountType === "vul" && linkedPolicyId ? linkedPolicyId : null,
        notes,
      });
      showToast("IPS account logged.", "success");
      onSaved();
      onClose();
    } catch (err: any) {
      const dupLink = err?.code === "23505";
      showToast(dupLink ? "That Life policy is already linked to another IPS account." : err?.message || "Could not log the IPS account.", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Log new IPS account" className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-xl font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
            <PiggyBank className="text-teal-600" /> Log New IPS Account / Funding
          </h2>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="p-1 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800">
            <X size={20} />
          </button>
        </div>

        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className={labelCls} htmlFor="ips-client-ref">
              Client / Household Reference <span className="text-red-500">*</span>
            </label>
            <input id="ips-client-ref" type="text" maxLength={120} required value={clientReference} onChange={(e) => setClientReference(e.target.value)} placeholder="e.g. Smith Household or REF-1042" className={inputCls} />
            <p className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-amber-600">
              <ShieldAlert size={12} /> No SSNs, account numbers or other client PII.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Office</label>
              <select value={officeId} onChange={(e) => setOfficeId(e.target.value)} className={inputCls}>
                {offices.map((o) => (
                  <option key={o.id} value={o.id}>{o.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Credited Rep</label>
              <select value={producerId} onChange={(e) => { setProducerId(e.target.value); setLinkedPolicyId(""); }} className={inputCls}>
                {reps.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Account Type</label>
              <select value={accountType} onChange={(e) => setAccountType(e.target.value as IpsAccountType)} className={inputCls}>
                {IPS_ACCOUNT_TYPES.map((t) => (
                  <option key={t} value={t}>{IPS_ACCOUNT_TYPE_LABELS[t]}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Funded / Opened Date</label>
              <input type="date" required max={today} value={openedDate} onChange={(e) => setOpenedDate(e.target.value)} className={inputCls} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>
                Initial Lump Sum
                <InfoTooltip text="One-time funded amount on the opened date. Leave blank for a monthly-only account." />
              </label>
              <FormattedNumberInput allowDecimal value={initialAmount} onChange={setInitialAmount} placeholder="$0" className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>
                Monthly Contribution ($/mo)
                <InfoTooltip text="Recurring systematic draft. Leave blank for a lump-sum-only account. Change it later with Update Monthly Contribution - past months keep their original rate." />
              </label>
              <FormattedNumberInput allowDecimal value={monthlyAmount} onChange={setMonthlyAmount} placeholder="$0" className={inputCls} />
            </div>
          </div>

          {Number(monthlyAmount) > 0 && (
            <div>
              <label className={labelCls}>First Draft Month</label>
              <input type="month" min={openedDate.slice(0, 7)} value={firstDraftMonth} onChange={(e) => setFirstDraftChoice(e.target.value)} className={inputCls} />
            </div>
          )}

          {accountType === "vul" && (
            <div className="p-3 rounded-xl border border-teal-200 bg-teal-50/60 dark:bg-teal-500/10 dark:border-teal-500/30">
              <label className={labelCls}>
                Link VUL Life Policy (Optional)
                <InfoTooltip text="Link the Life policy this VUL was written on. The policy keeps its Life app credit; this account adds the IPS New Money. Each policy can only be linked once." />
              </label>
              {linkable === null ? (
                <p className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-slate-400"><Loader2 size={12} className="animate-spin" /> Loading Life policies…</p>
              ) : linkableForRep.length === 0 ? (
                <p className="text-xs text-gray-500 dark:text-slate-400">No unlinked bound/issued Life policies for this rep.</p>
              ) : (
                <select value={linkedPolicyId} onChange={(e) => setLinkedPolicyId(e.target.value)} className={inputCls}>
                  <option value="">Don&apos;t link a policy</option>
                  {linkableForRep.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.product_line} · {formatDollars(p.premium_amount)} · {teamNameById.get(p.user_id) || "Unknown rep"} · {p.status} {(p.issued_at || p.bound_at || "").slice(0, 10)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <div>
            <label className={labelCls}>Notes (Optional)</label>
            <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
          </div>

          <div className="flex gap-3 pt-3 border-t border-gray-100 dark:border-slate-800">
            <button type="button" onClick={onClose} disabled={saving} className="flex-1 py-3 bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-200 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-slate-700">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="flex-1 py-3 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white font-bold rounded-xl inline-flex items-center justify-center gap-2">
              {saving && <Loader2 size={16} className="animate-spin" />} Save IPS Account
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
