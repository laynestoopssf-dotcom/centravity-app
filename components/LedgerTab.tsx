import React, { useEffect, useMemo, useState } from "react";
import { Filter, ShieldCheck, Trash2, FileText, PhoneCall, RefreshCw, RefreshCcw, Pencil, X, Shuffle, MessageSquareHeart, CalendarCheck } from "lucide-react";
import { isManagerLevelRole } from "../utils/roles";
import { canManageAgencyRows, loggedByLabel, memberName } from "../utils/peerLogging";
import { hashIdentifierFull } from "../utils/crypto";
import { encryptIdentifierForAgency } from "../utils/e2ee";
import { cacheIdentifier } from "../utils/identifierCache";
import IdentifierChip from "./ui/IdentifierChip";
import FormattedNumberInput from "./ui/FormattedNumberInput";
import { DATE_RANGE_OPTIONS, resolveDateRange } from "../utils/dateRanges";
import { isReviewAsk, groupCounts, LEDGER_GROUPINGS, type GroupAccessors, type LedgerGrouping } from "../utils/reviewAsks";
import { apptBasisDate, canDeleteIpsAppointment, type IpsAppointment } from "../utils/ipsAppointments";
import { deleteIpsAppointments, fetchLedgerIpsAppointments } from "../utils/ipsAppointmentsApi";
import { resolveIpsLicensing } from "../utils/ipsCommissionMath";
import { DEMO_READ_ONLY_CODE } from "../utils/publicDemoMode";
import { quoteOriginBadge } from "../utils/quoteOrigin";
import { resolveParentLine } from "../utils/productLines";
import { BILLING_FREQUENCY_OPTIONS, paymentCycleForBilling, resolveLifeBillingFrequency, type BillingFrequency } from "../utils/lifeCreditsMath";

// Bulk-Delete row selection - one independent instance per ledger table (Bound Policies,
// Quotes, Complex Resolutions, Calls & Touches, etc.), NOT shared globally, so checking rows
// in one table never bleeds into another and "Select All"/"Delete Selected" always act on
// exactly the table they're rendered under.
function useRowSelection() {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  // "Select All" toggles based on the CURRENTLY VISIBLE (already filtered) rows for this table -
  // if every visible row is already selected, it clears; otherwise it selects all of them.
  const toggleAll = (visibleIds: string[]) => setSelected(prev => {
    const allSelected = visibleIds.length > 0 && visibleIds.every(id => prev.has(id));
    return allSelected ? new Set() : new Set(visibleIds);
  });
  const clear = () => setSelected(new Set());
  return { selected, toggle, toggleAll, clear };
}

type RowSelection = ReturnType<typeof useRowSelection>;

function SelectAllCheckbox({ visibleIds, selection }: { visibleIds: string[]; selection: RowSelection }) {
  const allSelected = visibleIds.length > 0 && visibleIds.every(id => selection.selected.has(id));
  return (
    <input
      type="checkbox"
      checked={allSelected}
      onChange={() => selection.toggleAll(visibleIds)}
      aria-label="Select all rows"
      className="w-4 h-4 rounded border-gray-300 dark:border-slate-600 text-blue-600 dark:text-blue-400 focus:ring-blue-500 cursor-pointer"
    />
  );
}

function RowCheckbox({ id, selection }: { id: string; selection: RowSelection }) {
  return (
    <input
      type="checkbox"
      checked={selection.selected.has(id)}
      onChange={(e) => { e.stopPropagation(); selection.toggle(id); }}
      aria-label="Select row"
      className="w-4 h-4 rounded border-gray-300 dark:border-slate-600 text-blue-600 dark:text-blue-400 focus:ring-blue-500 cursor-pointer"
    />
  );
}

function DeleteSelectedButton({ selection, onDelete }: { selection: RowSelection; onDelete: (ids: string[]) => Promise<boolean> | void }) {
  const count = selection.selected.size;
  if (count === 0) return null;
  return (
    <button
      onClick={async () => {
        const ok = await onDelete(Array.from(selection.selected));
        if (ok) selection.clear();
      }}
      className="flex items-center gap-1.5 text-xs font-bold bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg shadow-sm transition-colors"
    >
      <Trash2 size={14} /> Delete Selected ({count})
    </button>
  );
}

// Converts an ISO timestamp into the "YYYY-MM-DDTHH:mm" shape <input type="datetime-local">
// expects, in the browser's local timezone (so the value the user sees/edits matches what
// toLocaleString() already renders elsewhere in this table).
const toDateTimeLocalValue = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

type EditingEntry =
  | { kind: "activity"; id: string; loggedAt: string }
  | { kind: "policyPremium"; id: string; identifier: string; productLine: string; premiumAmount: number; paymentCycle: string; loggedAt: string; billingFrequency: BillingFrequency | null }
  | { kind: "resolution"; id: string; identifier: string; status: "positive" | "negative"; loggedAt: string };

// Ledger "Type" filter: which tables render. Pivots and Google Review Asks are activities rows
// (activity_type 'pivot' / 'review'); Scheduled IPS Appts are public.ips_appointments rows (IPS agencies only).
type LedgerActivityRow = { id: string; logged_at: string; user_id: string; office_id: string | null };

type LedgerTypeFilter = "all" | "bound" | "quote" | "resolution" | "touches" | "contact" | "pivot" | "review" | "ips_appt" | "other";
const LEDGER_TYPE_OPTIONS: { value: LedgerTypeFilter; label: string }[] = [
  { value: "all", label: "All Types" },
  { value: "bound", label: "Bound" },
  { value: "quote", label: "Quotes" },
  { value: "resolution", label: "Complex Resolutions" },
  { value: "touches", label: "Touches" },
  { value: "contact", label: "Convos" },
  { value: "pivot", label: "Pivots" },
  { value: "review", label: "Google Review Asks" },
  { value: "ips_appt", label: "Scheduled IPS Appts" },
  { value: "other", label: "Other Activity" },
];

// "Totals by" strip above each hot-button table (Pivots, Google Review Asks, Scheduled IPS Appts): the
// table's rows (already scoped by the Producer / date / location filters) counted per Producer, Week,
// Month or Location.
function GroupedTotals<T>({ rows, accessors, tone }: { rows: T[]; accessors: GroupAccessors<T>; tone: "amber" | "teal" | "indigo" }) {
  const [by, setBy] = useState<LedgerGrouping>("producer");
  const groups = useMemo(() => groupCounts(rows, by, accessors), [rows, by, accessors]);
  const chip = {
    amber: "bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-300",
    teal: "bg-teal-50 dark:bg-teal-500/10 border-teal-200 dark:border-teal-500/30 text-teal-800 dark:text-teal-300",
    indigo: "bg-indigo-50 dark:bg-indigo-500/10 border-indigo-200 dark:border-indigo-500/30 text-indigo-800 dark:text-indigo-300",
  }[tone];
  if (rows.length === 0) return null;
  return (
    <div className="px-6 py-3 border-b border-gray-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
      <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400">Totals by</span>
      <div role="group" aria-label="Group totals by" className="inline-flex rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 p-0.5">
        {LEDGER_GROUPINGS.map((g) => (
          <button
            key={g.value}
            type="button"
            aria-pressed={by === g.value}
            onClick={() => setBy(g.value)}
            className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition-colors ${by === g.value ? "bg-white dark:bg-slate-900 text-gray-900 dark:text-slate-100 shadow-sm" : "text-gray-600 dark:text-slate-400 hover:text-gray-900 dark:hover:text-slate-200"}`}
          >
            {g.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {groups.map((g) => (
          <span key={g.key} className={`inline-flex items-center gap-1.5 border rounded-full px-2.5 py-0.5 text-xs font-semibold ${chip}`}>
            {g.label} <span className="font-black">{g.count}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

export default function LedgerTab({ profile, team, offices, agencySettings, ledgerOfficeId = 'all', showToast, ledgerActivities, ledgerPolicies, ledgerDateFilter, setLedgerDateFilter, ledgerCustomStart, setLedgerCustomStart, ledgerCustomEnd, setLedgerCustomEnd, ledgerProducerFilter, setLedgerProducerFilter, ledgerLoading, fetchLedgerData, deleteActivity, deletePolicy, deleteActivitiesBulk, deletePoliciesBulk, updateLedgerActivity, updateLedgerPolicy }: any) {
  
  // FIX 1: Dynamically determine if we should show the Service View
  // It activates if the logged-in user is a Service role OR if an Owner/Manager filters by a Service team member
  const selectedMember = team.find((t: any) => t.id === ledgerProducerFilter);
  const isServiceView = profile?.role === 'service' || selectedMember?.role === 'service';

  const [editingEntry, setEditingEntry] = useState<EditingEntry | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Bulk-Delete selection state - one per rendered table (see useRowSelection above). Declared
  // unconditionally (not inside the isServiceView branch) since hooks can't be called
  // conditionally; only whichever set is actually rendered below ever gets used.
  const serviceOutboundTouchSelection = useRowSelection();
  const serviceInboundTouchSelection = useRowSelection();
  const serviceResolutionSelection = useRowSelection();
  const servicePolicySelection = useRowSelection();
  const boundSelection = useRowSelection();
  const quoteSelection = useRowSelection();
  const resolutionSelection = useRowSelection();
  const outboundTouchSelection = useRowSelection();
  const inboundTouchSelection = useRowSelection();
  const activitySelection = useRowSelection();
  // One selection for the Contacts table - only one layout (Service or Standard) ever renders it.
  const contactSelection = useRowSelection();
  const pivotSelection = useRowSelection();
  const reviewSelection = useRowSelection();
  const ipsApptSelection = useRowSelection();
  const [typeFilter, setTypeFilter] = useState<LedgerTypeFilter>("all");
  const ipsEnabled = resolveIpsLicensing(agencySettings).enabled;
  const typeOptions = LEDGER_TYPE_OPTIONS.filter((o) => o.value !== "ips_appt" || ipsEnabled);
  const show = (t: LedgerTypeFilter) => typeFilter === "all" || typeFilter === t;

  // Mirrors user_can_delete_agency_row(): your own rows, or any row for Owner/Manager-level roles.
  const canManageRows = canManageAgencyRows(profile, agencySettings);
  const canDeleteRow = (row: any) => row.user_id === profile?.id || canManageRows;
  const nameById = (id: string) => {
    const member = (team || []).find((t: any) => t.id === id) || (profile?.id === id ? profile : null);
    return member ? memberName(member) : null;
  };
  const officeName = (id?: string | null) => (offices || []).find((o: any) => o.id === id)?.name || "—";
  // "Logged by [Name]" when a teammate entered the row on the producer's behalf (activities/policies.logged_by).
  const loggedByNote = (row: any) => {
    const label = loggedByLabel(row, nameById);
    return label ? <span className="block text-[10px] font-semibold text-gray-500 dark:text-slate-400">{label}</span> : null;
  };

  const openEditActivity = (act: any) => setEditingEntry({ kind: "activity", id: act.id, loggedAt: act.logged_at });
  // The DB only ever has a hash (or nothing, for legacy rows) - the edit field starts from
  // whatever this browser has locally cached for this policy id, never from the row itself.
  // Prefills from the cache using BOTH keys this browser might know the identifier under: the
  // row's own id (most specific) and, if this row already carries a hash, that hash too (covers a
  // row whose identifier was originally cached under a different row's id - see
  // utils/identifierCache.ts's byHash store for why that happens).
  // Deliberately NOT prefilled from the cache anymore - `saveEdit` below already treats a blank
  // field as "didn't touch it" (only a non-empty value gets hashed/saved/re-cached), so leaving
  // this blank costs nothing functionally and actually matches what the placeholder text has
  // always claimed ("the current (hidden) identifier") instead of contradicting it by quietly
  // populating the real plaintext into the form every time.
  const openEditResolution = (pol: any) => setEditingEntry({ kind: "resolution", id: pol.id, identifier: "", status: pol.status === 'positive' ? 'positive' : 'negative', loggedAt: pol.logged_at });
  // billingFrequency stays null (selector hidden, column never written) for non-Life rows and for rows
  // fetched before migration 20261201000000 added policies.billing_frequency.
  const openEditPolicy = (pol: any) => {
    const isLife = resolveParentLine(pol.product_line || "", agencySettings?.custom_product_lines || []) === "Life";
    const billingFrequency = isLife && pol.billing_frequency !== undefined ? resolveLifeBillingFrequency(pol) : null;
    setEditingEntry({ kind: "policyPremium", id: pol.id, identifier: "", productLine: pol.product_line || "", premiumAmount: Number(pol.premium_amount) || 0, paymentCycle: pol.payment_cycle || "monthly", loggedAt: pol.logged_at, billingFrequency });
  };

  const saveEdit = async () => {
    if (!editingEntry) return;
    setIsSavingEdit(true);
    try {
      if (editingEntry.kind === "activity") {
        await updateLedgerActivity(editingEntry.id, { logged_at: new Date(editingEntry.loggedAt).toISOString() });
      } else if (editingEntry.kind === "resolution") {
        // A blank field here means "didn't touch it," not "clear it" - otherwise saving an
        // unrelated edit (e.g. just the sentiment) would silently wipe out an existing hash every
        // time. Only a non-empty value actually gets hashed, written, and (re-)cached.
        const trimmed = editingEntry.identifier.trim();
        // hashIdentifierFull (not the plain hashIdentifier) so an edited identifier also gets a
        // partial/"contains" search index (client_identifier_trigrams), not just the exact-match
        // hash - see utils/crypto.ts and 20260827030000_add_blind_trigram_search.sql.
        const { hash: newHash, trigrams: newTrigrams } = trimmed ? await hashIdentifierFull(trimmed) : { hash: null, trigrams: null };
        // Encrypted alongside the hash/trigrams (never instead of - see utils/e2ee.ts) so an
        // Owner/Manager viewing this row cross-team can later decrypt the real name instead of
        // seeing a placeholder.
        const { ciphertext: newCiphertext, iv: newIv } = trimmed ? await encryptIdentifierForAgency(trimmed, profile?.agency_id) : { ciphertext: null, iv: null };
        await updateLedgerPolicy(editingEntry.id, {
          ...(trimmed ? { client_identifier_hash: newHash, client_identifier_trigrams: newTrigrams, client_identifier_ciphertext: newCiphertext, client_identifier_iv: newIv } : {}),
          status: editingEntry.status,
          logged_at: new Date(editingEntry.loggedAt).toISOString(),
        });
        if (trimmed) cacheIdentifier(editingEntry.id, trimmed, newHash);
      } else {
        const trimmed = editingEntry.identifier.trim();
        const { hash: newHash, trigrams: newTrigrams } = trimmed ? await hashIdentifierFull(trimmed) : { hash: null, trigrams: null };
        const { ciphertext: newCiphertext, iv: newIv } = trimmed ? await encryptIdentifierForAgency(trimmed, profile?.agency_id) : { ciphertext: null, iv: null };
        await updateLedgerPolicy(editingEntry.id, {
          ...(trimmed ? { client_identifier_hash: newHash, client_identifier_trigrams: newTrigrams, client_identifier_ciphertext: newCiphertext, client_identifier_iv: newIv } : {}),
          premium_amount: Number(editingEntry.premiumAmount) || 0,
          ...(editingEntry.billingFrequency
            ? { billing_frequency: editingEntry.billingFrequency, payment_cycle: paymentCycleForBilling(editingEntry.billingFrequency) }
            : { payment_cycle: editingEntry.paymentCycle }),
          logged_at: new Date(editingEntry.loggedAt).toISOString(),
        });
        if (trimmed) cacheIdentifier(editingEntry.id, trimmed, newHash);
      }
      setEditingEntry(null);
    } finally {
      setIsSavingEdit(false);
    }
  };

  // FIX 2 & 3: Map Complex Resolutions to the Policy table so we can see Customer Name & Sentiment, 
  // and simultaneously remove them from the general Policies table!
  // Split Touches: "Outbound" (producer/service-rep-initiated calls, logged as 'touchpoint')
  // vs. "Inbound" (customer-initiated calls, logged as 'inbound_call') are now two distinct
  // reportable tables/metrics instead of being silently merged into one "Touches" bucket -
  // mirrors the Inbound/Outbound split the Scoreboard's own stats already track separately
  // (see tempStats.todayTouches vs. tempStats.todayInbound in app/dashboard/page.tsx).
  const serviceOutboundTouches = ledgerActivities.filter((a: any) => a.activity_type === 'touchpoint');
  const serviceInboundTouches = ledgerActivities.filter((a: any) => a.activity_type === 'inbound_call');
  const serviceResolutions = ledgerPolicies.filter((p: any) => p.product_line === 'Complex Resolution');
  const servicePolicies = ledgerPolicies.filter((p: any) => p.product_line !== 'Complex Resolution');

  // FIX: Complex Resolutions carry a 'positive'/'negative' status (never bound/issued/quoted), so
  // the Standard layout's "Bound Policies" and "Quotes" tables below - which filter strictly on
  // those three statuses - were silently excluding them entirely whenever an owner/manager viewed
  // the ledger without specifically filtering down to a service team member (e.g. "Entire Agency").
  // Surfaced here as its own dedicated table so resolutions are visible alongside sales instead of
  // falling through every status filter unnoticed.
  const standardResolutions = ledgerPolicies.filter((p: any) => p.product_line === 'Complex Resolution');
  const boundPolicies = ledgerPolicies.filter((p: any) => p.status === 'bound' || p.status === 'issued');
  const quotedPolicies = ledgerPolicies.filter((p: any) => p.status === 'quoted');
  // Standard layout's "Calls & Touches" is now split the same way (see the service-view
  // serviceOutboundTouches/serviceInboundTouches above) into dedicated Outbound/Inbound tables.
  // Anything else that isn't a policy/quote row (e.g. a stray complex_res/cross_sell activity
  // log entry) still falls back into this residual "Other Activity" bucket so it never
  // silently disappears from the Ledger entirely.
  const outboundTouches = ledgerActivities.filter((a: any) => a.activity_type === 'touchpoint');
  const inboundTouches = ledgerActivities.filter((a: any) => a.activity_type === 'inbound_call');
  // Call/Text summary (cards at the top of the page). `ledgerActivities` is already scoped to the
  // selected producer + date range by fetchLedgerData (user_id filter driven by the Producer
  // dropdown - see app/dashboard/page.tsx), so these totals are derived straight from it every
  // render and update the moment that dropdown (or any other filter) refetches. Only
  // 'touchpoint' (outbound) and 'inbound_call' (inbound) rows are touches; quotes/bounds/etc. are
  // ignored. A single pass buckets each touch by DIRECTION (activity_type) x METHOD
  // (communication_method), where Text only if communication_method === 'text' and everything else
  // - 'call' or NULL (legacy rows from before the Call/Text split) - is a Call:
  //   outboundCalls / outboundTexts  <- 'touchpoint' rows
  //   inboundCalls  / inboundTexts   <- 'inbound_call' rows (today the app only logs inbound CALLS,
  //                                     so inboundTexts is 0 until an inbound-text logger exists;
  //                                     it's still tallied so that data would show up automatically)
  // Because every touch lands in exactly one bucket, Calls + Texts === Outbound + Inbound ===
  // Total Touches, and the percentages add up to 100.
  const touchBuckets = ledgerActivities.reduce(
    (acc: { outboundCalls: number; outboundTexts: number; inboundCalls: number; inboundTexts: number }, a: any) => {
      const isText = a.communication_method === 'text';
      if (a.activity_type === 'touchpoint') {
        if (isText) acc.outboundTexts++; else acc.outboundCalls++;
      } else if (a.activity_type === 'inbound_call') {
        if (isText) acc.inboundTexts++; else acc.inboundCalls++;
      }
      return acc;
    },
    { outboundCalls: 0, outboundTexts: 0, inboundCalls: 0, inboundTexts: 0 }
  );
  const { outboundCalls, outboundTexts, inboundCalls, inboundTexts } = touchBuckets;
  const totalOutbound = outboundCalls + outboundTexts;
  const totalInbound = inboundCalls + inboundTexts;
  const totalTouches = totalOutbound + totalInbound;
  const totalCalls = outboundCalls + inboundCalls;
  const totalTexts = outboundTexts + inboundTexts;
  const touchPct = (n: number) => (totalTouches > 0 ? Math.round((n / totalTouches) * 100) : 0);
  // Contacts (successful connections - two-way conversation / answered call / replied text) are
  // their own funnel stage between Touches and Quotes: surfaced in a dedicated table, NOT counted
  // in Total Touches / Calls / Texts above, and kept out of the residual "Other Activity" bucket.
  const contactActivities = ledgerActivities.filter((a: any) => a.activity_type === 'contact');
  const pivotActivities = ledgerActivities.filter((a: any) => a.activity_type === 'pivot');
  const reviewActivities = ledgerActivities.filter(isReviewAsk);
  const callsAndTouches = ledgerActivities.filter((a: any) => a.activity_type !== 'bound' && a.activity_type !== 'quote' && a.activity_type !== 'touchpoint' && a.activity_type !== 'inbound_call' && a.activity_type !== 'contact' && a.activity_type !== 'pivot' && !isReviewAsk(a));

  const activityGroupAccessors: GroupAccessors<LedgerActivityRow> = useMemo(() => ({
    dateOf: (a: LedgerActivityRow) => a.logged_at,
    producerOf: (a: LedgerActivityRow) => a.user_id,
    officeOf: (a: LedgerActivityRow) => a.office_id,
    producerName: (id: string) => nameById(id) || "Unknown",
    officeName: (id: string) => officeName(id),
  // nameById / officeName only read team / offices / profile.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [team, offices, profile]);
  const apptGroupAccessors: GroupAccessors<IpsAppointment> = useMemo(() => ({
    dateOf: (a: IpsAppointment) => apptBasisDate(a, "booked"),
    producerOf: (a: IpsAppointment) => a.producer_id,
    officeOf: (a: IpsAppointment) => a.location_id,
    producerName: (id: string) => nameById(id) || "Unknown",
    officeName: (id: string) => officeName(id),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [team, offices, profile]);

  // Scheduled IPS Appts (IPS agencies only): same Producer / date / location scope as the activity tables,
  // dated by when each appointment was booked. A result is shown only while its key matches the filters.
  const [ipsApptsTick, setIpsApptsTick] = useState(0);
  const ipsApptsKey = JSON.stringify([ipsEnabled, profile?.agency_id, canManageRows ? ledgerProducerFilter : profile?.id, ledgerDateFilter, ledgerCustomStart, ledgerCustomEnd, ledgerOfficeId, ipsApptsTick]);
  const [ipsApptsResult, setIpsApptsResult] = useState<{ key: string; rows: IpsAppointment[] } | null>(null);
  useEffect(() => {
    if (!ipsEnabled || !profile?.agency_id) return;
    let cancelled = false;
    const { start, end } = resolveDateRange(ledgerDateFilter, ledgerCustomStart, ledgerCustomEnd);
    const producerId = !canManageRows ? profile.id : ledgerProducerFilter !== "all" ? ledgerProducerFilter : null;
    fetchLedgerIpsAppointments({ agencyId: profile.agency_id, start, end, producerId, locationId: ledgerOfficeId })
      .then((rows) => { if (!cancelled) setIpsApptsResult({ key: ipsApptsKey, rows }); })
      .catch((err) => {
        console.error("[Ledger] ips_appointments fetch failed", err);
        if (!cancelled) setIpsApptsResult({ key: ipsApptsKey, rows: [] });
      });
    return () => { cancelled = true; };
  // ipsApptsKey already encodes every input above.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipsApptsKey]);
  const ipsAppts = ipsEnabled && ipsApptsResult?.key === ipsApptsKey ? ipsApptsResult.rows : [];
  const ipsApptsLoading = ipsEnabled && ipsApptsResult?.key !== ipsApptsKey;
  const canDeleteAppt = (a: IpsAppointment) => canDeleteIpsAppointment(a, profile?.id, canManageRows);

  const deleteIpsAppts = async (ids: string[]): Promise<boolean> => {
    if (ids.length === 0) return false;
    const noun = ids.length === 1 ? "this IPS appointment" : `${ids.length} IPS appointments`;
    if (!window.confirm(`Are you sure you want to delete ${noun}? This cannot be undone.`)) return false;
    try {
      const removed = await deleteIpsAppointments(ids);
      if (removed.length < ids.length) showToast?.("You can only delete your own appointments (Owners/Managers can delete any).", "error");
      else showToast?.(ids.length === 1 ? "IPS appointment deleted." : `${removed.length} IPS appointments deleted.`, "success");
      setIpsApptsTick((t) => t + 1);
      return removed.length > 0;
    } catch (err) {
      const e = err as { code?: string; message?: string } | null;
      if (e?.code !== DEMO_READ_ONLY_CODE) showToast?.(`Failed to delete: ${e?.message || "unknown error"}`, "error");
      return false;
    }
  };

  // Outbound touches are all activity_type 'touchpoint'; communication_method tells Call from Text.
  // NULL (anything logged before the Call/Text split) is shown as a Call, matching how the
  // Scoreboard's Calls count is derived (Total Touches - Texts).
  const activityTypeLabel = (type: string, communicationMethod?: string | null) => {
    switch (type) {
      case 'touchpoint':
        return communicationMethod === 'text'
          ? { text: '💬 TEXT', className: 'bg-indigo-100 dark:bg-indigo-500/15 text-indigo-800 dark:text-indigo-300' }
          : { text: '📞 CALL', className: 'bg-blue-100 dark:bg-blue-500/15 text-blue-800 dark:text-blue-300' };
      case 'inbound_call': return { text: 'INBOUND CALL', className: 'bg-sky-100 dark:bg-sky-500/15 text-sky-800 dark:text-sky-300' };
      case 'contact': return { text: '🗣️ CONVO', className: 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' };
      case 'complex_res': return { text: 'COMPLEX RESOLUTION', className: 'bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300' };
      case 'cross_sell': return { text: 'CROSS-SELL', className: 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' };
      default: return { text: type?.toUpperCase() || 'ACTIVITY', className: 'bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200' };
    }
  };

  // Contacts table, shared by the Service and Standard layouts (showProducer = Standard only, where
  // an owner/manager can be looking at the whole agency; the Service layout is a single rep's own).
  const renderContactsTable = (showProducer: boolean) => {
    const colCount = showProducer ? 5 : 4;
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
         <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-emerald-50/30 dark:bg-emerald-500/10 flex justify-between items-center gap-3">
           <h3 className="text-lg font-bold text-emerald-900 dark:text-emerald-300 flex items-center gap-2"><span aria-hidden>🗣️</span> Convos</h3>
           <div className="flex items-center gap-2">
             <DeleteSelectedButton selection={contactSelection} onDelete={deleteActivitiesBulk} />
             <span className="bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 text-xs font-bold px-3 py-1 rounded-full">{contactActivities.length} Records</span>
           </div>
         </div>
         <div className="overflow-x-auto max-h-80 overflow-y-auto">
           <table className="w-full text-left text-sm">
             <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
               <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={contactActivities.map((a: any) => a.id)} selection={contactSelection} /></th><th className="px-6 py-4">Date & Time</th>{showProducer && <th className="px-6 py-4">Producer</th>}<th className="px-6 py-4">Action Logged</th><th className="px-6 py-4 text-right">Actions</th></tr>
             </thead>
             <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
               {ledgerLoading ? (<tr><td colSpan={colCount} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : contactActivities.length === 0 ? (<tr><td colSpan={colCount} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No convos logged.</td></tr>) : (
                 contactActivities.map((act: any) => {
                   const label = activityTypeLabel(act.activity_type, act.communication_method);
                   return (
                     <tr key={act.id} className="hover:bg-emerald-50/50 dark:hover:bg-emerald-500/10 transition-colors">
                       <td className="px-6 py-4"><RowCheckbox id={act.id} selection={contactSelection} /></td>
                       <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(act.logged_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                       {showProducer && <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">{act.profiles?.first_name} {act.profiles?.last_name}{loggedByNote(act)}</td>}
                       <td className="px-6 py-4"><span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold ${label.className}`}>{label.text}</span></td>
                       <td className="px-6 py-4 text-right">
                         <button onClick={() => openEditActivity(act)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                         <button onClick={() => deleteActivity(act.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                       </td>
                     </tr>
                   );
                 })
               )}
             </tbody>
           </table>
         </div>
      </div>
    );
  };

  // Pivots table (activity_type 'pivot'), shared by both layouts like renderContactsTable. The identifier
  // is the same E2EE chip as policies: hash for search, ciphertext decrypted on reveal for allowed roles.
  const renderPivotsTable = (showProducer: boolean) => {
    const colCount = showProducer ? 7 : 6;
    const deletableIds = pivotActivities.filter(canDeleteRow).map((a: any) => a.id);
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
         <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-amber-50/30 dark:bg-amber-500/10 flex justify-between items-center gap-3">
           <h3 className="text-lg font-bold text-amber-900 dark:text-amber-300 flex items-center gap-2"><Shuffle size={20} className="text-amber-600 dark:text-amber-400"/> Pivots</h3>
           <div className="flex items-center gap-2">
             <DeleteSelectedButton selection={pivotSelection} onDelete={deleteActivitiesBulk} />
             <span className="bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 text-xs font-bold px-3 py-1 rounded-full">{pivotActivities.length} Records</span>
           </div>
         </div>
         <GroupedTotals rows={pivotActivities} accessors={activityGroupAccessors} tone="amber" />
         <div className="overflow-x-auto max-h-80 overflow-y-auto">
           <table className="w-full text-left text-sm">
             <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
               <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={deletableIds} selection={pivotSelection} /></th><th className="px-6 py-4">Date & Time</th>{showProducer && <th className="px-6 py-4">Producer</th>}<th className="px-6 py-4">Office</th><th className="px-6 py-4">Identifier</th><th className="px-6 py-4">Pivoted To</th><th className="px-6 py-4 text-right">Actions</th></tr>
             </thead>
             <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
               {ledgerLoading ? (<tr><td colSpan={colCount} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : pivotActivities.length === 0 ? (<tr><td colSpan={colCount} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No pivots logged.</td></tr>) : (
                 pivotActivities.map((act: any) => (
                   <tr key={act.id} className="hover:bg-amber-50/50 dark:hover:bg-amber-500/10 transition-colors">
                     <td className="px-6 py-4">{canDeleteRow(act) && <RowCheckbox id={act.id} selection={pivotSelection} />}</td>
                     <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">
                       {new Date(act.logged_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                       {!showProducer && loggedByNote(act)}
                     </td>
                     {showProducer && <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">{act.profiles?.first_name} {act.profiles?.last_name}{loggedByNote(act)}</td>}
                     <td className="px-6 py-4 text-gray-600 dark:text-slate-300 font-medium">{officeName(act.office_id)}</td>
                     <td className="px-6 py-4 font-bold text-gray-700 dark:text-slate-200"><IdentifierChip policyId={act.id} hash={act.client_identifier_hash} ciphertext={act.client_identifier_ciphertext} iv={act.client_identifier_iv} agencyId={profile?.agency_id} /></td>
                     <td className="px-6 py-4"><span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300">{act.pivoted_to_line || 'Unspecified'}</span></td>
                     <td className="px-6 py-4 text-right">
                       {canDeleteRow(act) ? (
                         <button onClick={() => deleteActivity(act.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                       ) : (
                         <span className="text-xs font-semibold text-gray-500 dark:text-slate-400" title="Only the credited producer or an Owner/Manager can delete this pivot">View only</span>
                       )}
                     </td>
                   </tr>
                 ))
               )}
             </tbody>
           </table>
         </div>
      </div>
    );
  };

  // Google Review Asks (activity_type 'review'), shared by both layouts like renderPivotsTable.
  const renderReviewsTable = (showProducer: boolean) => {
    const colCount = showProducer ? 6 : 5;
    const deletableIds = reviewActivities.filter(canDeleteRow).map((a: any) => a.id);
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
         <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-teal-50/30 dark:bg-teal-500/10 flex justify-between items-center gap-3">
           <h3 className="text-lg font-bold text-teal-900 dark:text-teal-300 flex items-center gap-2"><MessageSquareHeart size={20} className="text-teal-600 dark:text-teal-400"/> Google Review Asks</h3>
           <div className="flex items-center gap-2">
             <DeleteSelectedButton selection={reviewSelection} onDelete={deleteActivitiesBulk} />
             <span className="bg-teal-100 dark:bg-teal-500/15 text-teal-800 dark:text-teal-300 text-xs font-bold px-3 py-1 rounded-full">{reviewActivities.length} Records</span>
           </div>
         </div>
         <GroupedTotals rows={reviewActivities} accessors={activityGroupAccessors} tone="teal" />
         <div className="overflow-x-auto max-h-80 overflow-y-auto">
           <table className="w-full text-left text-sm">
             <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
               <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={deletableIds} selection={reviewSelection} /></th><th className="px-6 py-4">Date & Time</th>{showProducer && <th className="px-6 py-4">Producer</th>}<th className="px-6 py-4">Office</th><th className="px-6 py-4">Identifier</th><th className="px-6 py-4 text-right">Actions</th></tr>
             </thead>
             <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
               {ledgerLoading ? (<tr><td colSpan={colCount} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : reviewActivities.length === 0 ? (<tr><td colSpan={colCount} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No review asks logged.</td></tr>) : (
                 reviewActivities.map((act: any) => (
                   <tr key={act.id} className="hover:bg-teal-50/50 dark:hover:bg-teal-500/10 transition-colors">
                     <td className="px-6 py-4">{canDeleteRow(act) && <RowCheckbox id={act.id} selection={reviewSelection} />}</td>
                     <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">
                       {new Date(act.logged_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                       {!showProducer && loggedByNote(act)}
                     </td>
                     {showProducer && <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">{act.profiles?.first_name} {act.profiles?.last_name}{loggedByNote(act)}</td>}
                     <td className="px-6 py-4 text-gray-600 dark:text-slate-300 font-medium">{officeName(act.office_id)}</td>
                     <td className="px-6 py-4 font-bold text-gray-700 dark:text-slate-200"><IdentifierChip policyId={act.id} hash={act.client_identifier_hash} ciphertext={act.client_identifier_ciphertext} iv={act.client_identifier_iv} agencyId={profile?.agency_id} /></td>
                     <td className="px-6 py-4 text-right">
                       {canDeleteRow(act) ? (
                         <button onClick={() => deleteActivity(act.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                       ) : (
                         <span className="text-xs font-semibold text-gray-500 dark:text-slate-400" title="Only the credited producer or an Owner/Manager can delete this review ask">View only</span>
                       )}
                     </td>
                   </tr>
                 ))
               )}
             </tbody>
           </table>
         </div>
      </div>
    );
  };

  // Scheduled IPS Appts (public.ips_appointments), IPS agencies only.
  const renderIpsApptsTable = (showProducer: boolean) => {
    const colCount = showProducer ? 7 : 6;
    const deletableIds = ipsAppts.filter(canDeleteAppt).map((a) => a.id);
    const fmtDay = (key: string) => (key ? new Date(`${key}T00:00:00`).toLocaleDateString([], { dateStyle: 'short' }) : '—');
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
         <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-indigo-50/30 dark:bg-indigo-500/10 flex justify-between items-center gap-3">
           <h3 className="text-lg font-bold text-indigo-900 dark:text-indigo-300 flex items-center gap-2"><CalendarCheck size={20} className="text-indigo-600 dark:text-indigo-400"/> Scheduled IPS Appts</h3>
           <div className="flex items-center gap-2">
             <DeleteSelectedButton selection={ipsApptSelection} onDelete={deleteIpsAppts} />
             <span className="bg-indigo-100 dark:bg-indigo-500/15 text-indigo-800 dark:text-indigo-300 text-xs font-bold px-3 py-1 rounded-full">{ipsAppts.length} Records</span>
           </div>
         </div>
         <GroupedTotals rows={ipsAppts} accessors={apptGroupAccessors} tone="indigo" />
         <div className="overflow-x-auto max-h-80 overflow-y-auto">
           <table className="w-full text-left text-sm">
             <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
               <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={deletableIds} selection={ipsApptSelection} /></th><th className="px-6 py-4">Booked</th>{showProducer && <th className="px-6 py-4">Producer</th>}<th className="px-6 py-4">Office</th><th className="px-6 py-4">Prospect Name</th><th className="px-6 py-4">Appt Date</th><th className="px-6 py-4 text-right">Actions</th></tr>
             </thead>
             <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
               {ipsApptsLoading ? (<tr><td colSpan={colCount} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : ipsAppts.length === 0 ? (<tr><td colSpan={colCount} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No IPS appointments booked.</td></tr>) : (
                 ipsAppts.map((appt) => (
                   <tr key={appt.id} className="hover:bg-indigo-50/50 dark:hover:bg-indigo-500/10 transition-colors">
                     <td className="px-6 py-4">{canDeleteAppt(appt) && <RowCheckbox id={appt.id} selection={ipsApptSelection} />}</td>
                     <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(appt.created_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                     {showProducer && <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">{nameById(appt.producer_id) || 'Unknown'}</td>}
                     <td className="px-6 py-4 text-gray-600 dark:text-slate-300 font-medium">{officeName(appt.location_id)}</td>
                     <td className="px-6 py-4 font-bold text-gray-700 dark:text-slate-200">{appt.prospect_name}</td>
                     <td className="px-6 py-4"><span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold bg-indigo-100 dark:bg-indigo-500/15 text-indigo-800 dark:text-indigo-300">{fmtDay(apptBasisDate(appt, 'appt'))}</span></td>
                     <td className="px-6 py-4 text-right">
                       {canDeleteAppt(appt) ? (
                         <button onClick={() => deleteIpsAppts([appt.id])} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                       ) : (
                         <span className="text-xs font-semibold text-gray-500 dark:text-slate-400" title="Only the booking producer or an Owner/Manager can delete this appointment">View only</span>
                       )}
                     </td>
                   </tr>
                 ))
               )}
             </tbody>
           </table>
         </div>
      </div>
    );
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-in fade-in duration-300 pb-12">
      <header className="mb-8">
        <h2 className="text-3xl font-bold text-gray-900 dark:text-slate-100">Data Ledger</h2>
        <p className="text-gray-500 dark:text-slate-400 mt-1">Review, filter, and manage your raw database entries.</p>
      </header>

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm p-6 mb-6">
        <div className="flex flex-col md:flex-row items-start md:items-center gap-6">
          <div className="flex items-center gap-2"><Filter size={20} className="text-gray-500 dark:text-slate-400" /><h3 className="font-bold text-gray-800 dark:text-slate-200">Filters:</h3></div>
          <div className="flex flex-wrap gap-4 items-center">
            
            {isManagerLevelRole(profile?.role) && (
              <select value={ledgerProducerFilter} onChange={e => setLedgerProducerFilter(e.target.value)} className="p-2.5 bg-gray-50 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-600 text-sm font-bold min-w-[160px] dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">
                <option value="all">Entire Agency</option>
                <option value={profile.id}>Myself</option>
                {team.map((t: any) => <option key={t.id} value={t.id}>{t.first_name} {t.last_name}</option>)}
              </select>
            )}

            <select value={ledgerDateFilter} onChange={e => setLedgerDateFilter(e.target.value as any)} className="p-2.5 bg-gray-50 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-600 text-sm font-bold min-w-[150px] dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">
              {DATE_RANGE_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>

            <select aria-label="Entry type" value={typeFilter} onChange={e => setTypeFilter(e.target.value as LedgerTypeFilter)} className="p-2.5 bg-gray-50 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-600 text-sm font-bold min-w-[150px] text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">
              {typeOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
            
            {ledgerDateFilter === 'custom' && (
              <div className="flex gap-2 items-center">
                <input type="date" value={ledgerCustomStart} onChange={e => setLedgerCustomStart(e.target.value)} className="p-2.5 bg-gray-50 border border-gray-300 rounded-lg text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                <span className="text-gray-400 dark:text-slate-400 font-bold">to</span>
                <input type="date" value={ledgerCustomEnd} onChange={e => setLedgerCustomEnd(e.target.value)} className="p-2.5 bg-gray-50 border border-gray-300 rounded-lg text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
              </div>
            )}

            <button 
              onClick={() => { fetchLedgerData(); setIpsApptsTick((t) => t + 1); }} 
              disabled={ledgerLoading}
              className="flex items-center gap-2 text-sm font-bold bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-700 text-gray-700 dark:text-slate-200 px-4 py-2.5 rounded-lg hover:bg-gray-50 dark:hover:bg-slate-800 shadow-sm transition-colors focus:ring-2 focus:ring-blue-600 outline-none disabled:opacity-50"
            >
              <RefreshCw size={16} className={ledgerLoading ? "animate-spin" : ""} /> 
              {ledgerLoading ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>
      </div>

      {/* Calls vs. Texts summary - reacts to the Producer / date filters above (see totals calc). */}
      <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6 transition-opacity ${ledgerLoading ? 'opacity-60' : ''}`}>
        <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl shadow-sm p-4">
          <p className="text-sm text-gray-500 dark:text-slate-400">Total Touches</p>
          <p className="text-2xl font-bold text-gray-900 dark:text-slate-100">{totalTouches.toLocaleString()}</p>
          <p className="text-sm text-gray-500 dark:text-slate-400 flex flex-wrap items-center"><span className="text-emerald-600 dark:text-emerald-400 font-semibold">&uarr; {totalOutbound} Out</span><span className="mx-2 text-gray-300 dark:text-slate-400">|</span><span className="text-sky-600 dark:text-sky-400 font-semibold">&darr; {totalInbound} In</span></p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl shadow-sm p-4">
          <p className="text-sm text-gray-500 dark:text-slate-400"><span aria-hidden>📞</span> Calls</p>
          <p className="text-2xl font-bold text-gray-900 dark:text-slate-100">{totalCalls.toLocaleString()}</p>
          <p className="text-sm text-gray-500 dark:text-slate-400 flex flex-wrap items-center"><span className="text-emerald-600 dark:text-emerald-400 font-semibold">&uarr; {outboundCalls} Out</span><span className="mx-2 text-gray-300 dark:text-slate-400">|</span><span className="text-sky-600 dark:text-sky-400 font-semibold">&darr; {inboundCalls} In</span><span className="ml-2 text-gray-500 dark:text-slate-400">&middot; {touchPct(totalCalls)}%</span></p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl shadow-sm p-4">
          <p className="text-sm text-gray-500 dark:text-slate-400"><span aria-hidden>💬</span> Texts</p>
          <p className="text-2xl font-bold text-gray-900 dark:text-slate-100">{totalTexts.toLocaleString()}</p>
          <p className="text-sm text-gray-500 dark:text-slate-400 flex flex-wrap items-center"><span className="text-emerald-600 dark:text-emerald-400 font-semibold">&uarr; {outboundTexts} Out</span><span className="mx-2 text-gray-300 dark:text-slate-400">|</span><span className="text-sky-600 dark:text-sky-400 font-semibold">&darr; {inboundTexts} In</span><span className="ml-2 text-gray-500 dark:text-slate-400">&middot; {touchPct(totalTexts)}%</span></p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800/60 rounded-xl shadow-sm p-4">
          <p className="text-sm text-gray-500 dark:text-slate-400"><span aria-hidden>🗣️</span> Convos</p>
          <p className="text-2xl font-bold text-emerald-700 dark:text-emerald-400">{contactActivities.length.toLocaleString()}</p>
          <p className="text-sm text-gray-500 dark:text-slate-400">Quoting conversations (separate from Touches) &middot; {pivotActivities.length.toLocaleString()} {pivotActivities.length === 1 ? 'Pivot' : 'Pivots'} &middot; {reviewActivities.length.toLocaleString()} {reviewActivities.length === 1 ? 'Review Ask' : 'Review Asks'}</p>
        </div>
      </div>

      {isServiceView ? (
        /* ----------------------------------------------------- */
        /* SERVICE ROLE LEDGER LAYOUT                            */
        /* ----------------------------------------------------- */
        <>
          {show('touches') && (<>
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-blue-50/30 dark:bg-blue-500/10 flex justify-between items-center gap-3">
               <h3 className="text-lg font-bold text-blue-900 dark:text-blue-300 flex items-center gap-2"><PhoneCall size={20} className="text-blue-600 dark:text-blue-400"/> Outbound Touches</h3>
               <div className="flex items-center gap-2">
                 <DeleteSelectedButton selection={serviceOutboundTouchSelection} onDelete={deleteActivitiesBulk} />
                 <span className="bg-blue-100 dark:bg-blue-500/15 text-blue-800 dark:text-blue-300 text-xs font-bold px-3 py-1 rounded-full">{serviceOutboundTouches.length} Records</span>
               </div>
             </div>
             <div className="overflow-x-auto max-h-80 overflow-y-auto">
               <table className="w-full text-left text-sm">
                 <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
                   <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={serviceOutboundTouches.map((a: any) => a.id)} selection={serviceOutboundTouchSelection} /></th><th className="px-6 py-4">Date & Time</th><th className="px-6 py-4">Action Logged</th><th className="px-6 py-4 text-right">Actions</th></tr>
                 </thead>
                 <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                   {ledgerLoading ? (<tr><td colSpan={4} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : serviceOutboundTouches.length === 0 ? (<tr><td colSpan={4} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No outbound touches logged.</td></tr>) : (
                     serviceOutboundTouches.map((act: any) => (
                       <tr key={act.id} className="hover:bg-blue-50/50 dark:hover:bg-blue-500/20 transition-colors">
                         <td className="px-6 py-4"><RowCheckbox id={act.id} selection={serviceOutboundTouchSelection} /></td>
                         <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(act.logged_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                         <td className="px-6 py-4"><span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold ${activityTypeLabel(act.activity_type, act.communication_method).className}`}>{activityTypeLabel(act.activity_type, act.communication_method).text}</span></td>
                         <td className="px-6 py-4 text-right">
                           <button onClick={() => openEditActivity(act)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                           <button onClick={() => deleteActivity(act.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                         </td>
                       </tr>
                     ))
                   )}
                 </tbody>
               </table>
             </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-sky-50/30 dark:bg-sky-500/10 flex justify-between items-center gap-3">
               <h3 className="text-lg font-bold text-sky-900 dark:text-sky-300 flex items-center gap-2"><PhoneCall size={20} className="text-sky-600"/> Inbound Touches</h3>
               <div className="flex items-center gap-2">
                 <DeleteSelectedButton selection={serviceInboundTouchSelection} onDelete={deleteActivitiesBulk} />
                 <span className="bg-sky-100 dark:bg-sky-500/15 text-sky-800 dark:text-sky-300 text-xs font-bold px-3 py-1 rounded-full">{serviceInboundTouches.length} Records</span>
               </div>
             </div>
             <div className="overflow-x-auto max-h-80 overflow-y-auto">
               <table className="w-full text-left text-sm">
                 <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
                   <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={serviceInboundTouches.map((a: any) => a.id)} selection={serviceInboundTouchSelection} /></th><th className="px-6 py-4">Date & Time</th><th className="px-6 py-4">Action Logged</th><th className="px-6 py-4 text-right">Actions</th></tr>
                 </thead>
                 <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                   {ledgerLoading ? (<tr><td colSpan={4} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : serviceInboundTouches.length === 0 ? (<tr><td colSpan={4} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No inbound touches logged.</td></tr>) : (
                     serviceInboundTouches.map((act: any) => (
                       <tr key={act.id} className="hover:bg-sky-50/50 dark:hover:bg-sky-500/20 transition-colors">
                         <td className="px-6 py-4"><RowCheckbox id={act.id} selection={serviceInboundTouchSelection} /></td>
                         <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(act.logged_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                         <td className="px-6 py-4"><span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold bg-sky-100 dark:bg-sky-500/15 text-sky-800 dark:text-sky-300">INBOUND CALL</span></td>
                         <td className="px-6 py-4 text-right">
                           <button onClick={() => openEditActivity(act)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                           <button onClick={() => deleteActivity(act.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                         </td>
                       </tr>
                     ))
                   )}
                 </tbody>
               </table>
             </div>
          </div>

          </>)}

          {show('contact') && renderContactsTable(false)}
          {show('pivot') && renderPivotsTable(false)}
          {show('review') && renderReviewsTable(false)}
          {ipsEnabled && show('ips_appt') && renderIpsApptsTable(false)}

          {show('resolution') && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-amber-50/30 dark:bg-amber-500/10 flex justify-between items-center gap-3">
               <h3 className="text-lg font-bold text-amber-900 dark:text-amber-300 flex items-center gap-2"><RefreshCcw size={20} className="text-amber-600"/> Complex Resolutions</h3>
               <div className="flex items-center gap-2">
                 <DeleteSelectedButton selection={serviceResolutionSelection} onDelete={deletePoliciesBulk} />
                 <span className="bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 text-xs font-bold px-3 py-1 rounded-full">{serviceResolutions.length} Records</span>
               </div>
             </div>
             <div className="overflow-x-auto max-h-80 overflow-y-auto">
               <table className="w-full text-left text-sm">
                 <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
                   <tr>
                     <th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={serviceResolutions.map((p: any) => p.id)} selection={serviceResolutionSelection} /></th>
                     <th className="px-6 py-4">Date & Time</th>
                     <th className="px-6 py-4">Identifier</th>
                     <th className="px-6 py-4">Sentiment</th>
                     <th className="px-6 py-4 text-right">Actions</th>
                   </tr>
                 </thead>
                 <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                   {ledgerLoading ? (<tr><td colSpan={5} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : serviceResolutions.length === 0 ? (<tr><td colSpan={5} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No resolutions logged.</td></tr>) : (
                     serviceResolutions.map((pol: any) => (
                       <tr key={pol.id} className="hover:bg-amber-50/50 dark:hover:bg-amber-500/20 transition-colors">
                         <td className="px-6 py-4"><RowCheckbox id={pol.id} selection={serviceResolutionSelection} /></td>
                         <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(pol.logged_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                         <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100"><IdentifierChip policyId={pol.id} hash={pol.client_identifier_hash} ciphertext={pol.client_identifier_ciphertext} iv={pol.client_identifier_iv} agencyId={profile?.agency_id} /></td>
                         <td className="px-6 py-4">
                           <span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold ${pol.status === 'positive' ? 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' : 'bg-red-100 dark:bg-red-500/15 text-red-800 dark:text-red-300'}`}>
                             {pol.status.toUpperCase()}
                           </span>
                         </td>
                         <td className="px-6 py-4 text-right">
                           <button onClick={() => openEditResolution(pol)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                           <button onClick={() => deletePolicy(pol.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                         </td>
                       </tr>
                     ))
                   )}
                 </tbody>
               </table>
             </div>
          </div>

          )}

          {(show('bound') || show('quote')) && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-emerald-50/30 dark:bg-emerald-500/10 flex justify-between items-center gap-3">
               <h3 className="text-lg font-bold text-emerald-900 dark:text-emerald-300 flex items-center gap-2"><ShieldCheck size={20} className="text-emerald-600"/> Policies (Quoted, Bound & Issued)</h3>
               <div className="flex items-center gap-2">
                 <DeleteSelectedButton selection={servicePolicySelection} onDelete={deletePoliciesBulk} />
                 <span className="bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 text-xs font-bold px-3 py-1 rounded-full">{servicePolicies.length} Records</span>
               </div>
             </div>
             <div className="overflow-x-auto max-h-80 overflow-y-auto">
               <table className="w-full text-left text-sm">
                 <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
                   <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={servicePolicies.map((p: any) => p.id)} selection={servicePolicySelection} /></th><th className="px-6 py-4">Date</th><th className="px-6 py-4">Identifier</th><th className="px-6 py-4">Line & Premium</th><th className="px-6 py-4">Status</th><th className="px-6 py-4 text-right">Actions</th></tr>
                 </thead>
                 <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                   {ledgerLoading ? (<tr><td colSpan={6} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : servicePolicies.length === 0 ? (<tr><td colSpan={6} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No policies found.</td></tr>) : (
                     servicePolicies.map((pol: any) => (
                       <tr key={pol.id} className="hover:bg-emerald-50/50 dark:hover:bg-emerald-500/20 transition-colors">
                         <td className="px-6 py-4"><RowCheckbox id={pol.id} selection={servicePolicySelection} /></td>
                         <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(pol.logged_at).toLocaleDateString()}</td>
                         <td className="px-6 py-4 font-bold text-gray-700 dark:text-slate-200"><IdentifierChip policyId={pol.id} hash={pol.client_identifier_hash} ciphertext={pol.client_identifier_ciphertext} iv={pol.client_identifier_iv} agencyId={profile?.agency_id} /></td>
                         <td className="px-6 py-4"><div className="font-bold text-gray-900 dark:text-slate-100">{pol.product_line}</div><div className="text-xs font-semibold text-emerald-600">${Number(pol.premium_amount).toLocaleString()}</div></td>
                         <td className="px-6 py-4">
                            <span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold 
                              ${pol.status === 'issued' ? 'bg-blue-100 dark:bg-blue-500/15 text-blue-800 dark:text-blue-300' : 
                                pol.status === 'bound' ? 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' : 
                                pol.status === 'not_taken' ? 'bg-red-100 dark:bg-red-500/15 text-red-800 dark:text-red-300' :
                                pol.status === 'not_sold' ? 'bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300' :
                                'bg-purple-100 dark:bg-purple-500/15 text-purple-800 dark:text-purple-300'}`
                            }>
                              {pol.status === 'not_taken' ? 'DECLINED' : pol.status === 'not_sold' ? 'NOT SOLD' : pol.status.toUpperCase()}
                            </span>
                         </td>
                         <td className="px-6 py-4 text-right">
                           <button onClick={() => openEditPolicy(pol)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                           <button onClick={() => deletePolicy(pol.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                         </td>
                       </tr>
                     ))
                   )}
                 </tbody>
               </table>
             </div>
          </div>
          )}
        </>
      ) : (
        /* ----------------------------------------------------- */
        /* STANDARD PRODUCER/MANAGER LEDGER LAYOUT               */
        /* ----------------------------------------------------- */
        <>
          {show('bound') && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-emerald-50/30 dark:bg-emerald-500/10 flex justify-between items-center gap-3">
               <h3 className="text-lg font-bold text-emerald-900 dark:text-emerald-300 flex items-center gap-2"><ShieldCheck size={20} className="text-emerald-600"/> Bound Policies</h3>
               <div className="flex items-center gap-2">
                 <DeleteSelectedButton selection={boundSelection} onDelete={deletePoliciesBulk} />
                 <span className="bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 text-xs font-bold px-3 py-1 rounded-full">{boundPolicies.length} Records</span>
               </div>
             </div>
             <div className="overflow-x-auto max-h-80 overflow-y-auto">
               <table className="w-full text-left text-sm">
                 <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
                   <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={boundPolicies.map((p: any) => p.id)} selection={boundSelection} /></th><th className="px-6 py-4">Date</th><th className="px-6 py-4">Producer</th><th className="px-6 py-4">Identifier</th><th className="px-6 py-4">Origin</th><th className="px-6 py-4">Line & Premium</th><th className="px-6 py-4">Status</th><th className="px-6 py-4 text-right">Actions</th></tr>
                 </thead>
                 <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                   {ledgerLoading ? (<tr><td colSpan={8} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : boundPolicies.length === 0 ? (<tr><td colSpan={8} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No bound policies found.</td></tr>) : (
                     boundPolicies.map((pol: any) => (
                       <tr key={pol.id} className="hover:bg-emerald-50/50 dark:hover:bg-emerald-500/20 transition-colors">
                         <td className="px-6 py-4"><RowCheckbox id={pol.id} selection={boundSelection} /></td>
                         <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(pol.logged_at).toLocaleDateString()}</td>
                         <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">{pol.profiles?.first_name} {pol.profiles?.last_name}{loggedByNote(pol)}</td>
                         <td className="px-6 py-4 font-bold text-gray-700 dark:text-slate-200"><IdentifierChip policyId={pol.id} hash={pol.client_identifier_hash} ciphertext={pol.client_identifier_ciphertext} iv={pol.client_identifier_iv} agencyId={profile?.agency_id} /></td>
                         <td className="px-6 py-4">{(() => { const o = quoteOriginBadge(pol.bound_origin); return o ? <span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold whitespace-nowrap ${o.className}`}>{o.text}</span> : <span className="text-gray-300 dark:text-slate-400 font-bold" title="Logged before Bound Origin was tracked">&mdash;</span>; })()}</td>
                         <td className="px-6 py-4"><div className="font-bold text-gray-900 dark:text-slate-100">{pol.product_line}</div><div className="text-xs font-semibold text-emerald-600">${Number(pol.premium_amount).toLocaleString()}</div></td>
                         <td className="px-6 py-4"><span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold ${pol.status === 'issued' ? 'bg-blue-100 dark:bg-blue-500/15 text-blue-800 dark:text-blue-300' : 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'}`}>{pol.status.toUpperCase()}</span></td>
                         <td className="px-6 py-4 text-right">
                           <button onClick={() => openEditPolicy(pol)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                           <button onClick={() => deletePolicy(pol.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                         </td>
                       </tr>
                     ))
                   )}
                 </tbody>
               </table>
             </div>
          </div>

          )}

          {show('quote') && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-purple-50/30 dark:bg-purple-500/10 flex justify-between items-center gap-3">
               <h3 className="text-lg font-bold text-purple-900 dark:text-purple-300 flex items-center gap-2"><FileText size={20} className="text-purple-600 dark:text-purple-400"/> Quotes</h3>
               <div className="flex items-center gap-2">
                 <DeleteSelectedButton selection={quoteSelection} onDelete={deletePoliciesBulk} />
                 <span className="bg-purple-100 dark:bg-purple-500/15 text-purple-800 dark:text-purple-300 text-xs font-bold px-3 py-1 rounded-full">{quotedPolicies.length} Records</span>
               </div>
             </div>
             <div className="overflow-x-auto max-h-80 overflow-y-auto">
               <table className="w-full text-left text-sm">
                 <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
                   <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={quotedPolicies.map((p: any) => p.id)} selection={quoteSelection} /></th><th className="px-6 py-4">Date</th><th className="px-6 py-4">Producer</th><th className="px-6 py-4">Identifier</th><th className="px-6 py-4">Origin</th><th className="px-6 py-4">Line & Premium</th><th className="px-6 py-4 text-right">Actions</th></tr>
                 </thead>
                 <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                   {ledgerLoading ? (<tr><td colSpan={7} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : quotedPolicies.length === 0 ? (<tr><td colSpan={7} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No quotes found.</td></tr>) : (
                     quotedPolicies.map((pol: any) => (
                       <tr key={pol.id} className="hover:bg-purple-50/50 dark:hover:bg-purple-500/20 transition-colors">
                         <td className="px-6 py-4"><RowCheckbox id={pol.id} selection={quoteSelection} /></td>
                         <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(pol.logged_at).toLocaleDateString()}</td>
                         <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">{pol.profiles?.first_name} {pol.profiles?.last_name}{loggedByNote(pol)}</td>
                         <td className="px-6 py-4 font-bold text-gray-700 dark:text-slate-200"><IdentifierChip policyId={pol.id} hash={pol.client_identifier_hash} ciphertext={pol.client_identifier_ciphertext} iv={pol.client_identifier_iv} agencyId={profile?.agency_id} /></td>
                         <td className="px-6 py-4">{(() => { const o = quoteOriginBadge(pol.quote_origin); return o ? <span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold whitespace-nowrap ${o.className}`}>{o.text}</span> : <span className="text-gray-300 dark:text-slate-400 font-bold" title="Logged before Quote Origin was tracked">&mdash;</span>; })()}</td>
                         <td className="px-6 py-4"><div className="font-bold text-gray-900 dark:text-slate-100">{pol.product_line}</div><div className="text-xs font-semibold text-purple-600 dark:text-purple-400">${Number(pol.premium_amount).toLocaleString()}</div></td>
                         <td className="px-6 py-4 text-right">
                           <button onClick={() => openEditPolicy(pol)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                           <button onClick={() => deletePolicy(pol.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                         </td>
                       </tr>
                     ))
                   )}
                 </tbody>
               </table>
             </div>
          </div>

          )}

          {show('resolution') && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-amber-50/30 dark:bg-amber-500/10 flex justify-between items-center gap-3">
               <h3 className="text-lg font-bold text-amber-900 dark:text-amber-300 flex items-center gap-2"><RefreshCcw size={20} className="text-amber-600"/> Complex Resolutions</h3>
               <div className="flex items-center gap-2">
                 <DeleteSelectedButton selection={resolutionSelection} onDelete={deletePoliciesBulk} />
                 <span className="bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 text-xs font-bold px-3 py-1 rounded-full">{standardResolutions.length} Records</span>
               </div>
             </div>
             <div className="overflow-x-auto max-h-80 overflow-y-auto">
               <table className="w-full text-left text-sm">
                 <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
                   <tr>
                     <th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={standardResolutions.map((p: any) => p.id)} selection={resolutionSelection} /></th>
                     <th className="px-6 py-4">Date & Time</th>
                     <th className="px-6 py-4">Producer</th>
                     <th className="px-6 py-4">Identifier</th>
                     <th className="px-6 py-4">Sentiment</th>
                     <th className="px-6 py-4 text-right">Actions</th>
                   </tr>
                 </thead>
                 <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                   {ledgerLoading ? (<tr><td colSpan={6} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : standardResolutions.length === 0 ? (<tr><td colSpan={6} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No resolutions logged.</td></tr>) : (
                     standardResolutions.map((pol: any) => (
                       <tr key={pol.id} className="hover:bg-amber-50/50 dark:hover:bg-amber-500/20 transition-colors">
                         <td className="px-6 py-4"><RowCheckbox id={pol.id} selection={resolutionSelection} /></td>
                         <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(pol.logged_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                         <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">{pol.profiles?.first_name} {pol.profiles?.last_name}{loggedByNote(pol)}</td>
                         <td className="px-6 py-4 font-bold text-gray-700 dark:text-slate-200"><IdentifierChip policyId={pol.id} hash={pol.client_identifier_hash} ciphertext={pol.client_identifier_ciphertext} iv={pol.client_identifier_iv} agencyId={profile?.agency_id} /></td>
                         <td className="px-6 py-4">
                           <span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold ${pol.status === 'positive' ? 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' : 'bg-red-100 dark:bg-red-500/15 text-red-800 dark:text-red-300'}`}>
                             {pol.status.toUpperCase()}
                           </span>
                         </td>
                         <td className="px-6 py-4 text-right">
                           <button onClick={() => openEditResolution(pol)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                           <button onClick={() => deletePolicy(pol.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                         </td>
                       </tr>
                     ))
                   )}
                 </tbody>
               </table>
             </div>
          </div>

          )}

          {show('touches') && (<>
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-blue-50/30 dark:bg-blue-500/10 flex justify-between items-center gap-3">
               <h3 className="text-lg font-bold text-blue-900 dark:text-blue-300 flex items-center gap-2"><PhoneCall size={20} className="text-blue-600 dark:text-blue-400"/> Outbound Touches</h3>
               <div className="flex items-center gap-2">
                 <DeleteSelectedButton selection={outboundTouchSelection} onDelete={deleteActivitiesBulk} />
                 <span className="bg-blue-100 dark:bg-blue-500/15 text-blue-800 dark:text-blue-300 text-xs font-bold px-3 py-1 rounded-full">{outboundTouches.length} Records</span>
               </div>
             </div>
             <div className="overflow-x-auto max-h-80 overflow-y-auto">
               <table className="w-full text-left text-sm">
                 <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
                   <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={outboundTouches.map((a: any) => a.id)} selection={outboundTouchSelection} /></th><th className="px-6 py-4">Date & Time</th><th className="px-6 py-4">Producer</th><th className="px-6 py-4">Action Logged</th><th className="px-6 py-4 text-right">Actions</th></tr>
                 </thead>
                 <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                   {ledgerLoading ? (<tr><td colSpan={5} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : outboundTouches.length === 0 ? (<tr><td colSpan={5} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No outbound touches found.</td></tr>) : (
                     outboundTouches.map((act: any) => {
                       const label = activityTypeLabel(act.activity_type, act.communication_method);
                       return (
                       <tr key={act.id} className="hover:bg-blue-50/50 dark:hover:bg-blue-500/20 transition-colors">
                         <td className="px-6 py-4"><RowCheckbox id={act.id} selection={outboundTouchSelection} /></td>
                         <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(act.logged_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                         <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">{act.profiles?.first_name} {act.profiles?.last_name}{loggedByNote(act)}</td>
                         <td className="px-6 py-4"><span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold ${label.className}`}>{label.text}</span></td>
                         <td className="px-6 py-4 text-right">
                           <button onClick={() => openEditActivity(act)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                           <button onClick={() => deleteActivity(act.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                         </td>
                       </tr>
                       );
                     })
                   )}
                 </tbody>
               </table>
             </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-sky-50/30 dark:bg-sky-500/10 flex justify-between items-center gap-3">
               <h3 className="text-lg font-bold text-sky-900 dark:text-sky-300 flex items-center gap-2"><PhoneCall size={20} className="text-sky-600"/> Inbound Touches</h3>
               <div className="flex items-center gap-2">
                 <DeleteSelectedButton selection={inboundTouchSelection} onDelete={deleteActivitiesBulk} />
                 <span className="bg-sky-100 dark:bg-sky-500/15 text-sky-800 dark:text-sky-300 text-xs font-bold px-3 py-1 rounded-full">{inboundTouches.length} Records</span>
               </div>
             </div>
             <div className="overflow-x-auto max-h-80 overflow-y-auto">
               <table className="w-full text-left text-sm">
                 <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
                   <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={inboundTouches.map((a: any) => a.id)} selection={inboundTouchSelection} /></th><th className="px-6 py-4">Date & Time</th><th className="px-6 py-4">Producer</th><th className="px-6 py-4">Action Logged</th><th className="px-6 py-4 text-right">Actions</th></tr>
                 </thead>
                 <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                   {ledgerLoading ? (<tr><td colSpan={5} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">Querying database...</td></tr>) : inboundTouches.length === 0 ? (<tr><td colSpan={5} className="px-6 py-8 text-center text-gray-400 dark:text-slate-400 font-medium">No inbound touches found.</td></tr>) : (
                     inboundTouches.map((act: any) => {
                       const label = activityTypeLabel(act.activity_type, act.communication_method);
                       return (
                       <tr key={act.id} className="hover:bg-sky-50/50 dark:hover:bg-sky-500/20 transition-colors">
                         <td className="px-6 py-4"><RowCheckbox id={act.id} selection={inboundTouchSelection} /></td>
                         <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(act.logged_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                         <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">{act.profiles?.first_name} {act.profiles?.last_name}{loggedByNote(act)}</td>
                         <td className="px-6 py-4"><span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold ${label.className}`}>{label.text}</span></td>
                         <td className="px-6 py-4 text-right">
                           <button onClick={() => openEditActivity(act)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                           <button onClick={() => deleteActivity(act.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                         </td>
                       </tr>
                       );
                     })
                   )}
                 </tbody>
               </table>
             </div>
          </div>

          </>)}

          {show('contact') && renderContactsTable(true)}
          {show('pivot') && renderPivotsTable(true)}
          {show('review') && renderReviewsTable(true)}
          {ipsEnabled && show('ips_appt') && renderIpsApptsTable(true)}

          {/* Residual "Other Activity" - anything that isn't a policy/quote row and isn't a
              touchpoint/inbound_call either (e.g. a stray complex_res/cross_sell activity log
              entry surfaced outside the Service layout). Kept so a row like that never silently
              disappears from the standard Ledger view entirely; ordinarily empty for pure
              producer/manager agencies since complex_res/cross_sell are logged exclusively by
              Service reps (see isServiceView above). */}
          {show('other') && callsAndTouches.length > 0 && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex justify-between items-center gap-3">
               <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2"><PhoneCall size={20} className="text-gray-500 dark:text-slate-400"/> Other Activity</h3>
               <div className="flex items-center gap-2">
                 <DeleteSelectedButton selection={activitySelection} onDelete={deleteActivitiesBulk} />
                 <span className="bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200 text-xs font-bold px-3 py-1 rounded-full">{callsAndTouches.length} Records</span>
               </div>
             </div>
             <div className="overflow-x-auto max-h-80 overflow-y-auto">
               <table className="w-full text-left text-sm">
                 <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800 sticky top-0 z-10 shadow-sm">
                   <tr><th className="px-6 py-4 w-8"><SelectAllCheckbox visibleIds={callsAndTouches.map((a: any) => a.id)} selection={activitySelection} /></th><th className="px-6 py-4">Date & Time</th><th className="px-6 py-4">Producer</th><th className="px-6 py-4">Action Logged</th><th className="px-6 py-4 text-right">Actions</th></tr>
                 </thead>
                 <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                   {callsAndTouches.map((act: any) => {
                       const label = activityTypeLabel(act.activity_type, act.communication_method);
                       return (
                       <tr key={act.id} className="hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors">
                         <td className="px-6 py-4"><RowCheckbox id={act.id} selection={activitySelection} /></td>
                         <td className="px-6 py-4 text-gray-500 dark:text-slate-400 font-medium">{new Date(act.logged_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                         <td className="px-6 py-4 font-bold text-gray-900 dark:text-slate-100">{act.profiles?.first_name} {act.profiles?.last_name}{loggedByNote(act)}</td>
                         <td className="px-6 py-4"><span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold ${label.className}`}>{label.text}</span></td>
                         <td className="px-6 py-4 text-right">
                           <button onClick={() => openEditActivity(act)} className="text-gray-400 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors p-2 hover:bg-blue-50 dark:hover:bg-blue-500/20 rounded-lg inline-flex items-center" title="Edit Record"><Pencil size={18}/></button>
                           <button onClick={() => deleteActivity(act.id)} className="text-gray-400 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors p-2 hover:bg-red-50 dark:hover:bg-red-500/20 rounded-lg inline-flex items-center" title="Delete Record"><Trash2 size={18}/></button>
                         </td>
                       </tr>
                       );
                     })}
                 </tbody>
               </table>
             </div>
          </div>
          )}
        </>
      )}

      {editingEntry && (
        <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-md w-full p-6 animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold text-gray-900 dark:text-slate-100">Edit Ledger Entry</h2>
              <button onClick={() => setEditingEntry(null)} className="text-gray-400 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200 p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700"><X size={20}/></button>
            </div>

            <div className="space-y-4">
              {editingEntry.kind === "policyPremium" && (
                <>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="flex items-center gap-1.5 text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">
                        Identifier (Optional)
                        <span title="For compliance, this identifier is cryptographically scrambled before leaving your browser and is never stored in plain text." className="cursor-help">
                          <ShieldCheck size={12} className="text-blue-500" />
                        </span>
                      </label>
                      <input type="text" placeholder="Leave blank to keep the current (hidden) identifier" value={editingEntry.identifier} onChange={e => setEditingEntry({ ...editingEntry, identifier: e.target.value })} className="w-full p-2.5 bg-gray-50 border border-gray-300 rounded-lg text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Product Line</label>
                      <input type="text" value={editingEntry.productLine} disabled className="w-full p-2.5 bg-gray-100 dark:bg-slate-700 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold text-gray-500 dark:text-slate-300 cursor-not-allowed" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Premium Amount</label>
                      <FormattedNumberInput allowDecimal value={editingEntry.premiumAmount} onChange={v => setEditingEntry({ ...editingEntry, premiumAmount: v === '' ? 0 : v })} className="w-full p-2.5 bg-gray-50 dark:bg-slate-800 border border-gray-300 dark:border-slate-700 rounded-lg text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 dark:text-slate-100" />
                    </div>
                    {editingEntry.billingFrequency ? (
                      <div>
                        <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Billing Frequency</label>
                        <select value={editingEntry.billingFrequency} onChange={e => setEditingEntry({ ...editingEntry, billingFrequency: e.target.value as BillingFrequency })} className="w-full p-2.5 bg-gray-50 border border-gray-300 rounded-lg text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">
                          {BILLING_FREQUENCY_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                        </select>
                      </div>
                    ) : (
                      <div>
                        <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Renewal Cycle</label>
                        <select value={editingEntry.paymentCycle} onChange={e => setEditingEntry({ ...editingEntry, paymentCycle: e.target.value })} className="w-full p-2.5 bg-gray-50 border border-gray-300 rounded-lg text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">
                          <option value="monthly">6-Month Term</option>
                          <option value="annual">12-Month Term</option>
                        </select>
                      </div>
                    )}
                  </div>
                  {editingEntry.billingFrequency && (
                    <p className="-mt-2 text-[11px] text-gray-400 dark:text-slate-400">Sets how this Life premium splits between its issue year and next year&apos;s Life credit.</p>
                  )}
                </>
              )}

              {editingEntry.kind === "resolution" && (
                <>
                  <div>
                    <label className="flex items-center gap-1.5 text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">
                      Identifier (Optional)
                      <span title="For compliance, this identifier is cryptographically scrambled before leaving your browser and is never stored in plain text." className="cursor-help">
                        <ShieldCheck size={12} className="text-blue-500" />
                      </span>
                    </label>
                    <input type="text" placeholder="Leave blank to keep the current (hidden) identifier" value={editingEntry.identifier} onChange={e => setEditingEntry({ ...editingEntry, identifier: e.target.value })} className="w-full p-2.5 bg-gray-50 border border-gray-300 rounded-lg text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">Sentiment</label>
                    <div className="flex gap-3">
                      <button type="button" onClick={() => setEditingEntry({ ...editingEntry, status: 'negative' })} className={`flex-1 py-2.5 rounded-lg border-2 font-bold text-sm transition-all ${editingEntry.status === 'negative' ? 'border-red-500 bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-300' : 'border-gray-200 dark:border-slate-800 text-gray-400 dark:text-slate-400 hover:bg-gray-50 dark:hover:bg-slate-800'}`}>Negative</button>
                      <button type="button" onClick={() => setEditingEntry({ ...editingEntry, status: 'positive' })} className={`flex-1 py-2.5 rounded-lg border-2 font-bold text-sm transition-all ${editingEntry.status === 'positive' ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-gray-200 dark:border-slate-800 text-gray-400 dark:text-slate-400 hover:bg-gray-50 dark:hover:bg-slate-800'}`}>Positive</button>
                    </div>
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Date & Time</label>
                <input
                  type="datetime-local"
                  value={toDateTimeLocalValue(editingEntry.loggedAt)}
                  max={toDateTimeLocalValue(new Date().toISOString())}
                  onChange={e => setEditingEntry({ ...editingEntry, loggedAt: e.target.value } as EditingEntry)}
                  className="w-full p-2.5 bg-gray-50 border border-gray-300 rounded-lg text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                />
              </div>
            </div>

            <div className="flex gap-3 mt-6 pt-4 border-t border-gray-100 dark:border-slate-800">
              <button type="button" onClick={() => setEditingEntry(null)} disabled={isSavingEdit} className="flex-1 py-3 px-4 bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors disabled:opacity-50">Cancel</button>
              <button type="button" onClick={saveEdit} disabled={isSavingEdit} className="flex-1 py-3 px-4 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition-colors disabled:opacity-50">{isSavingEdit ? 'Saving...' : 'Save Changes'}</button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
