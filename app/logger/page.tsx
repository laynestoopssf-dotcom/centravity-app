"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Zap, TriangleAlert, Loader2 } from "lucide-react";
import QuickActionsBar from "../../components/dashboard/QuickActionsBar";
import LogActivityModal, {
  type LoggingType,
  type LogActivityModalProfile,
  type LogActivityModalAgencySettings,
  type LogActivityModalOffice,
  type LogActivityModalQuote,
  type BoundSubmission,
} from "../../components/dashboard/LogActivityModal";
import BindCommissionPopup from "../../components/dashboard/BindCommissionPopup";
import { loadBindCommissionEstimate, type BindEstimateResult } from "../../utils/bindCommissionEstimate";
import { writeWithContactFallback } from "../../utils/contactMethod";
import { isManagerLevelRole } from "../../utils/roles";
import { supabase } from "../../utils/supabase";
import { postLoggerAction, postLoggerDataChanged, type LoggerAction } from "../../utils/loggerBridge";
import { CONVO_GUIDANCE, CONVO_LABEL } from "../../utils/funnelCopy";
import { canLogForOthers, memberName, peerRecipients, type PeerAgencySettings, type PeerMember } from "../../utils/peerLogging";
import CreditToSelect from "../../components/dashboard/CreditToSelect";

// =============================================================================
// Standalone "Launch Logger" pop-out (see the "Pop Out" button in
// DashboardTab.tsx, wired via window.open in components/DashboardTab.tsx).
// -----------------------------------------------------------------------------
// Deliberately outside app/dashboard/ so it does NOT inherit that route's
// layout.tsx (dark sidebar + top header + content padding - see
// app/dashboard/layout.tsx) - Next.js layouts are scoped by directory, so a
// page here only ever picks up the root app/layout.tsx (just <html>/<body> +
// fonts, no dashboard chrome at all).
//
// "Inbound"/"Outbound" stay simple one-tap relays to window.opener (see
// utils/loggerBridge.ts) - there's no form for those, so re-implementing them
// here would just be duplicated plumbing for zero benefit.
//
// "Quote"/"Bound" now render the exact same shared LogActivityModal the main
// dashboard tab uses, entirely within THIS window - this popup carries its
// own same-origin Supabase client (session is shared via cookies, since
// `utils/supabase.ts`'s createBrowserClient persists it there), and fetches
// just enough of its own data (profile/agencySettings/offices/quoted
// pipeline) to render and submit that form independently, with no dependency
// on window.opener at submit time. Once a submission succeeds, it pings
// window.opener with a "dataChanged" message so the dashboard tab (if still
// open) knows to refetch its own stats/pipeline - that's the only remaining
// use of the postMessage bridge for these two actions.
// =============================================================================

interface PopoutData {
  profile: LogActivityModalProfile & PeerMember;
  agencySettings: (LogActivityModalAgencySettings & PeerAgencySettings) | null;
  offices: LogActivityModalOffice[];
  quotedPipeline: LogActivityModalQuote[];
  creditOptions: PeerMember[];
}

type DataStatus = "loading" | "ready" | "signed_out" | "error";

function LoggerContent() {
  const searchParams = useSearchParams();
  const isService = searchParams.get("service") === "1";
  const agencyName = searchParams.get("agency") || "Centravity";

  const [openerAvailable, setOpenerAvailable] = useState(true);
  const [flash, setFlash] = useState<{ msg: string; type: "success" | "error" } | null>(null);

  const [dataStatus, setDataStatus] = useState<DataStatus>("loading");
  const [popoutData, setPopoutData] = useState<PopoutData | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [loggingType, setLoggingType] = useState<LoggingType>("quote");
  const [creditToId, setCreditToId] = useState("");

  useEffect(() => {
    setOpenerAvailable(!!window.opener && !window.opener.closed);
  }, []);

  const flashTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(flashTimerRef.current), []);
  const flashMessage = (msg: string, type: "success" | "error" = "success") => {
    setFlash({ msg, type });
    window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlash(null), type === "error" ? 4000 : 1800);
  };

  // Own, lightweight data layer - only the columns LogActivityModal actually needs, not the full
  // dashboard's stats/pipeline. Re-callable (not just a mount-time effect) so a successful submit
  // can refresh the quoted-pipeline slice for the "bind from existing quote" picker without
  // requiring a full page reload.
  const loadData = useCallback(async () => {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.user?.id) {
      setDataStatus("signed_out");
      return;
    }

    const { data: profileRow, error: profileErr } = await supabase
      .from("profiles")
      .select("id, agency_id, office_id, is_floater, role, is_archived, first_name, last_name")
      .eq("id", session.user.id)
      .maybeSingle();
    if (profileErr || !profileRow) {
      console.error("[logger] profile fetch failed:", profileErr);
      setDataStatus("error");
      return;
    }

    const [agencyRes, ipsRes, peerRes, officesRes, quotedRes] = await Promise.all([
      supabase.from("agencies").select("name, custom_product_lines").eq("id", profileRow.agency_id).maybeSingle(),
      // Separate so a database without the IPS licensing columns still loads the logger (VUL fields just stay hidden).
      supabase.from("agencies").select("ips_enabled, ips_license_variable_products").eq("id", profileRow.agency_id).maybeSingle(),
      // Same for peer activity logging (migration 20261204000000): without the column there's no "Credit To".
      supabase.from("agencies").select("allow_peer_activity_logging, custom_roles").eq("id", profileRow.agency_id).maybeSingle(),
      supabase.from("offices").select("id, name").eq("agency_id", profileRow.agency_id),
      // Scoped to this signed-in user's own quotes (not agency-wide) - the popup is a personal
      // quick-launch tool for whoever is signed in, not a management console, so "bind from
      // existing quote" here only ever needs to offer up your own open quotes.
      // contact_method carries forward when a quote is bound from the picker; a database without
      // migration 20261216000000 just loads the quotes without it.
      writeWithContactFallback((strip) =>
        supabase
          .from("policies")
          .select(`id, client_identifier_hash, product_line, premium_amount, payment_cycle, billing_frequency, logged_at${strip ? "" : ", contact_method"}`)
          .eq("agency_id", profileRow.agency_id)
          .eq("user_id", profileRow.id)
          .eq("status", "quoted")
          .order("logged_at", { ascending: false })
          .limit(500)
      ),
    ]);

    if (agencyRes.error) console.error("[logger] agency fetch failed:", agencyRes.error);
    if (officesRes.error) console.error("[logger] offices fetch failed:", officesRes.error);
    if (quotedRes.error) console.error("[logger] quoted-pipeline fetch failed:", quotedRes.error);

    const agencySettings = agencyRes.data
      ? { ...agencyRes.data, ...(ipsRes.error ? {} : ipsRes.data || {}), ...(peerRes.error ? {} : peerRes.data || {}) }
      : null;
    let creditOptions: PeerMember[] = [];
    if (canLogForOthers(profileRow, agencySettings)) {
      const { data: teamRows, error: teamErr } = await supabase
        .from("profiles")
        .select("id, first_name, last_name, role, is_archived, is_registered_rep, office_id")
        .eq("agency_id", profileRow.agency_id)
        .eq("is_archived", false);
      if (teamErr) console.error("[logger] team fetch failed:", teamErr);
      creditOptions = peerRecipients(teamRows || [], profileRow);
    }

    setPopoutData({
      profile: profileRow,
      agencySettings,
      offices: officesRes.data || [],
      quotedPipeline: (quotedRes.data || []) as unknown as LogActivityModalQuote[],
      creditOptions,
    });
    setCreditToId((prev) => (creditOptions.some((m) => m.id === prev) ? prev : profileRow.id));
    setDataStatus("ready");
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const dispatch = (action: Exclude<LoggerAction, "outbound"> | "quote" | "bound") => {
    if (action === "inbound" || action === "outbound_call" || action === "outbound_text" || action === "contact") {
      if (!window.opener || window.opener.closed) {
        setOpenerAvailable(false);
        return;
      }
      const peer = popoutData && creditToId && creditToId !== popoutData.profile.id ? popoutData.creditOptions.find((m) => m.id === creditToId) : undefined;
      postLoggerAction(window.opener, action, peer?.id);
      // Instant actions need no further input, so just flash a local confirmation - the real
      // toast lands in the (possibly minimized/backgrounded) dashboard tab, which the user has no
      // reason to jump back to for these two.
      const forWhom = peer ? ` for ${memberName(peer)}` : "";
      flashMessage(
        action === "inbound" ? `Inbound Call Logged${forWhom}!` : action === "contact" ? `🗣️ +1 Convo${forWhom}!` : action === "outbound_text" ? `Text Logged${forWhom}!` : `Call Logged${forWhom}!`
      );
      return;
    }

    // Quote/Bound render fully locally now - no window.opener dependency at all to open the
    // form (only the post-submit "dataChanged" ping below wants it, and that's best-effort).
    if (dataStatus !== "ready") return;
    setLoggingType(action === "bound" ? (isService ? "cross_sell" : "bound") : isService ? "complex_res" : "quote");
    setModalOpen(true);
  };

  const handleModalSuccess = (message: string) => {
    setModalOpen(false);
    flashMessage(message);
    // This window just wrote directly to Supabase on its own - the dashboard tab (if still open)
    // has no other way to find out, so ping it to refetch. Best-effort: if it's been closed since
    // this popup launched, there's simply nothing to refresh.
    if (window.opener && !window.opener.closed) {
      postLoggerDataChanged(window.opener);
    }
    // Refresh this window's own quoted-pipeline slice too, so back-to-back Binds in the same
    // session see whatever was just quoted/bound reflected in the household picker.
    loadData();
  };

  const handleModalError = (message: string) => {
    flashMessage(message, "error");
  };

  // The commission estimate is shown in this window only (the dashboard tab just gets "dataChanged").
  const [bindEstimate, setBindEstimate] = useState<BindEstimateResult | null>(null);
  const handleBound = ({ creditUserId, policyIds }: BoundSubmission) => {
    if (!popoutData) return;
    const viewer = popoutData.profile;
    const perms = (popoutData.agencySettings as { custom_roles?: { id: string; permissions?: Record<string, boolean> }[] } | null)
      ?.custom_roles?.find((r) => r.id === viewer.role)?.permissions;
    const canViewTeamComm = perms?.view_team_comm ?? (isManagerLevelRole(viewer.role) || viewer.role === "bookkeeper");
    const producer = creditUserId === viewer.id ? viewer : popoutData.creditOptions.find((m) => m.id === creditUserId);
    loadBindCommissionEstimate(supabase, {
      agencyId: viewer.agency_id, creditUserId, policyIds,
      viewer: { id: viewer.id, role: viewer.role }, viewerCanViewTeamComm: Boolean(canViewTeamComm), producerRole: producer?.role,
    })
      .then((res) => setBindEstimate("skip" in res ? null : res))
      .catch((err) => console.error("[logger] bind commission estimate failed", err));
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-slate-800/50 flex flex-col">
      <header className="flex items-center gap-2 px-4 py-3 border-b border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600 text-white">
          <Zap size={14} />
        </div>
        <div className="min-w-0">
          <p className="text-xs font-black text-gray-900 dark:text-slate-100 uppercase tracking-wide truncate">Quick Actions</p>
          <p className="text-[10px] text-gray-400 truncate">{agencyName}</p>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center gap-3 p-4">
        {!openerAvailable && (
          <div className="w-full flex items-start gap-2 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 p-3 text-amber-800 dark:text-amber-300">
            <TriangleAlert size={16} className="shrink-0 mt-0.5" />
            <p className="text-xs font-semibold leading-snug">
              Your Centravity dashboard tab isn&apos;t open anymore. Inbound/Call/Text need it open to log - Quote/Bind still work here, but won&apos;t sync back until it is.
            </p>
          </div>
        )}

        {dataStatus === "signed_out" && (
          <div className="w-full flex items-start gap-2 rounded-xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 p-3 text-red-800 dark:text-red-300">
            <TriangleAlert size={16} className="shrink-0 mt-0.5" />
            <p className="text-xs font-semibold leading-snug">
              You&apos;re not signed in to Centravity in this window. Sign in on your dashboard tab, then relaunch this popup.
            </p>
          </div>
        )}

        {dataStatus === "error" && (
          <div className="w-full flex items-start gap-2 rounded-xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 p-3 text-red-800 dark:text-red-300">
            <TriangleAlert size={16} className="shrink-0 mt-0.5" />
            <p className="text-xs font-semibold leading-snug">Couldn&apos;t load your profile. Close this popup and relaunch it.</p>
          </div>
        )}

        {dataStatus === "loading" && <Loader2 size={20} className="animate-spin text-gray-400" />}

        {popoutData && popoutData.creditOptions.length > 1 && (
          <div className="w-full">
            <CreditToSelect id="popoutCreditTo" members={popoutData.creditOptions} selfId={popoutData.profile.id} value={creditToId} onChange={setCreditToId} />
          </div>
        )}

        <QuickActionsBar
          standalone
          isService={isService}
          onLogInboundCall={() => dispatch("inbound")}
          onLogOutboundCall={() => dispatch("outbound_call")}
          onLogOutboundText={() => dispatch("outbound_text")}
          onLogContact={() => dispatch("contact")}
          onOpenQuoteModal={() => dispatch("quote")}
          onOpenBoundModal={() => dispatch("bound")}
        />
        <p className="w-full text-center text-[10px] font-semibold text-gray-500 dark:text-slate-400 leading-snug">
          <span aria-hidden>🗣️</span> {CONVO_LABEL}: {CONVO_GUIDANCE}
        </p>

        {flash && (
          <div
            className={`w-full text-center rounded-xl border text-xs font-bold py-2 animate-in fade-in duration-150 ${
              flash.type === "error" ? "bg-red-50 dark:bg-red-500/10 border-red-100 dark:border-red-500/30 text-red-700 dark:text-red-300" : "bg-emerald-50 dark:bg-emerald-500/10 border-emerald-100 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
            }`}
          >
            {flash.msg}
          </div>
        )}
      </main>

      {dataStatus === "ready" && popoutData && (
        <LogActivityModal
          isOpen={modalOpen}
          loggingType={loggingType}
          profile={popoutData.profile}
          agencySettings={popoutData.agencySettings}
          offices={popoutData.offices}
          quotedPipeline={popoutData.quotedPipeline}
          onClose={() => setModalOpen(false)}
          onSuccess={handleModalSuccess}
          onError={handleModalError}
          creditOptions={popoutData.creditOptions}
          defaultCreditToId={creditToId}
          onBound={handleBound}
        />
      )}
      <BindCommissionPopup result={bindEstimate} onClose={() => setBindEstimate(null)} />
    </div>
  );
}

export default function LoggerPage() {
  return (
    <Suspense fallback={null}>
      <LoggerContent />
    </Suspense>
  );
}
