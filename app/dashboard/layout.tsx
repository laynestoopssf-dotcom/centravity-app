"use client";

import React, { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { supabase } from "../../utils/supabase";
import { isOwnerLevelRole, isManagerLevelRole, canAccessIps, canManageAgencySettings } from "../../utils/roles";
import { resolveIpsLicensing } from "../../utils/ipsCommissionMath";
import { DashboardShellContext, type DashboardTabId } from "../../components/dashboard/DashboardShellContext";
import DashboardSidebar, { isTabAllowed, type DashboardSidebarPermissions } from "../../components/dashboard/DashboardSidebar";
import { gameplanAccess, isDashboardTabId, resolveDefaultDashboardTab } from "../../utils/gameplanMath";
import DashboardTopHeader, { type DashboardShellUser } from "../../components/dashboard/DashboardTopHeader";
import AiSupportChat from "../../components/dashboard/AiSupportChat";
import BetaCompleteModal from "../../components/dashboard/BetaCompleteModal";
import AnnualPlanBanner from "../../components/dashboard/AnnualPlanBanner";
import DemoModeBanner from "../../components/dashboard/DemoModeBanner";
import { requestSettingsSection, requestAnnualPlanYear } from "../../utils/settingsDeepLink";
import { billingGate, type AgencyBetaFields, type BillingGate } from "../../utils/billing";
import { confirmCheckoutSession } from "../actions/billing";
import { isPublicDemoUser } from "../../utils/publicDemoMode";
import { canViewWhatsNew } from "../../utils/platformUpdates";
import { WhatsNewProvider } from "../../components/whatsnew/WhatsNewContext";

// =============================================================================
// Persistent App Shell for everything under /dashboard.
// -----------------------------------------------------------------------------
// This physically wraps FOUR routes: /dashboard itself (the tab-based "Agent
// View", still app/dashboard/page.tsx), /dashboard/help (the FAQ / Help
// Center — see app/dashboard/help/page.tsx's header comment), /dashboard/reveal
// (the one-time post-onboarding welcome page), and /dashboard/cockpit (the
// full-bleed Executive Cockpit). Only the first two want this shell's dark
// sidebar/header wrapped around them — Help & FAQ used to be a bare, chrome-
// less route reached via a router.push() that made it feel like the whole app
// had been swapped out from under the user; it's now included in
// `isShellRoute` below (and reached via a real <Link>, not a router.push, in
// components/dashboard/DashboardSidebar.tsx) specifically so the main sidebar
// and nav tabs stay visible while reading it. reveal and cockpit remain
// deliberately full-screen, self-contained experiences with their own chrome.
// This renders bare `{children}` for any other path, and also renders bare
// `{children}` on a shell route until its own independent session/profile/
// agency fetch below actually resolves to a real signed-in, onboarded user —
// that keeps this shell out of the way of app/dashboard/page.tsx's OWN
// fallback states (dead session, profile load error, or its legacy inline
// login form), none of which should ever get a "Sign Out" button wrapped
// around them.
//
// Deliberately does its OWN lightweight fetch here rather than reaching into
// app/dashboard/page.tsx's state — a layout physically can't read a child
// page's local state (wrong direction in the tree), and every other route
// under /dashboard already fetches its own header-ish data independently
// (see app/dashboard/reveal/page.tsx, app/dashboard/cockpit/page.tsx). The
// one piece of state that DOES need to be shared downward — which tab is
// active — is lifted up into DashboardShellContext instead; see that file's
// header comment for why.
// =============================================================================

const emptyPermissions: DashboardSidebarPermissions = {
  canViewAgencyDash: false,
  canViewTeamComm: false,
  canManageSettings: false,
  canViewWeeklyRank: false,
  canViewAgencyMtd: false,
  canViewLifeModule: false,
  canViewReports: false,
  isOwner: false,
  isBookkeeper: false,
  canViewIps: false,
  gameplan: null,
  canViewWhatsNew: false,
};

interface ShellData {
  user: DashboardShellUser;
  permissions: DashboardSidebarPermissions;
  userId: string;
  // Centravity staff (is_godmode_admin): authors What's New posts.
  isStaff: boolean;
  demoUser: boolean;
  // profiles.role / agency_id of the signed-in user, straight from loadShellData()'s profiles read.
  // Used by <AnnualPlanBanner> to decide (owner/admin only) whether to render at all.
  role: string | null;
  agencyId: string | null;
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isShellRoute = pathname === "/dashboard" || pathname === "/dashboard/help";

  const [activeTab, setActiveTab] = useState<DashboardTabId>("dashboard");
  const [shellData, setShellData] = useState<ShellData | null>(null);
  // Beta Conversion Gate — deliberately its OWN independent, minimal fetch
  // (profiles.role + agencies.beta_expires_at/subscription_status only)
  // rather than folding into loadShellData below, for two reasons: (1)
  // loadShellData only ever runs for isShellRoute (/dashboard, /dashboard/help)
  // — see that effect's own guard — but the lockout has to apply to EVERY
  // route this layout wraps, including /dashboard/cockpit and
  // /dashboard/reveal; (2) it needs to resolve before ANY of this layout's
  // children render (sidebar, page content, cockpit, reveal, AI chat), so
  // gating it on the heavier custom_roles-derived permissions fetch would
  // mean briefly flashing real dashboard content for a locked-out agency
  // while that fetch is still in flight.
  const [betaLock, setBetaLock] = useState<{ checked: boolean; gate: BillingGate; isOwner: boolean; archived: boolean; officeCount: number; cohortTier: string | null }>({
    checked: false,
    gate: { locked: false },
    isOwner: false,
    archived: false,
    officeCount: 1,
    cohortTier: null,
  });
  // Return leg of Stripe Checkout (`?checkout=success&session_id=cs_...`): sync right away instead of waiting
  // on the webhook, so a new trial never lands on the paywall it just paid through.
  const [confirmingCheckout, setConfirmingCheckout] = useState(false);
  const [gateRefresh, setGateRefresh] = useState(0);
  // Only ever applies the role-based default ONCE per mount of this layout —
  // this effect re-runs any time `isShellRoute` flips (e.g. Cockpit -> back
  // to /dashboard), and without this guard that would silently snap an owner
  // back to the Agent Dashboard tab every time, even after they'd
  // deliberately switched to something else.
  const hasSetDefaultTabRef = React.useRef(false);

  // Extracted from the mount effect below so the "My Profile" tab (a CHILD of this
  // layout, via app/dashboard/page.tsx) can trigger a targeted re-fetch after saving a
  // new name/avatar — otherwise the header (owned up here) would keep showing the
  // stale photo/name until a full reload. Exposed through DashboardShellContext as
  // `refreshShellUser`. Takes no "mounted" guard of its own since callers (the mount
  // effect, and the profile tab's post-save call) are each responsible for only
  // invoking this while still mounted.
  const loadShellData = React.useCallback(async () => {
    const { data: sessionData } = await supabase.auth.getSession();
    const user = sessionData.session?.user;
    if (!user?.id) return;

    // Explicit column list (unlike app/dashboard/page.tsx's fetchProfile, which uses
    // select('*') and so never errors on a missing column) means a schema drift on
    // `avatar_url` - e.g. the 20260826010000_add_profile_avatars.sql migration not
    // yet applied against this database - turns into a hard PostgREST error here
    // instead of just an empty field. Left unhandled, that silently left `profileRow`
    // null forever, which in turn left `shellData` null forever, which hid the ENTIRE
    // sidebar/top header (both gated on `shellData` below) even though the rest of the
    // dashboard kept working fine off its own separate select('*') fetch - exactly the
    // "sidebar and log out button vanished" regression this comment is here to prevent
    // from happening silently again. Falls back to a request without avatar_url so a
    // missing migration degrades to "no photo" instead of "no shell at all".
    let { data: profileRow, error: profileError } = await supabase
      .from("profiles")
      .select("first_name, last_name, role, agency_id, avatar_url")
      .eq("id", user.id)
      .maybeSingle();

    if (profileError) {
      console.error("[DashboardLayout] profiles select with avatar_url failed, retrying without it", profileError);
      const fallback = await supabase
        .from("profiles")
        .select("first_name, last_name, role, agency_id")
        .eq("id", user.id)
        .maybeSingle();
      if (fallback.error) {
        console.error("[DashboardLayout] fallback profiles select also failed - shell will stay hidden", fallback.error);
        return;
      }
      profileRow = fallback.data ? { ...fallback.data, avatar_url: null } : null;
    }

    if (!profileRow?.agency_id) return;

    // Separate, tolerant read: a missing is_registered_rep column (migration 20261201000000 not applied yet)
    // must only mean "no IPS access", never a hidden shell like the avatar_url case above.
    let isRegisteredRep = false;
    if (!isOwnerLevelRole(profileRow.role) && profileRow.role !== "bookkeeper") {
      const { data: repRow, error: repError } = await supabase.from("profiles").select("is_registered_rep").eq("id", user.id).maybeSingle();
      if (repError) console.error("[DashboardLayout] is_registered_rep read failed - treating as no IPS access", repError);
      isRegisteredRep = !repError && (repRow as { is_registered_rep?: boolean } | null)?.is_registered_rep === true;
    }

    const { data: agencyRow, error: agencyError } = await supabase
      .from("agencies")
      .select("name, custom_roles")
      .eq("id", profileRow.agency_id)
      .maybeSingle();

    if (agencyError) {
      console.error("[DashboardLayout] agencies select failed - shell will stay hidden", agencyError);
      return;
    }

    // Separate, tolerant read like is_registered_rep above: missing IPS licensing columns only hide the IPS tab.
    const { data: ipsRow, error: ipsError } = await supabase
      .from("agencies")
      .select("ips_enabled, ips_license_series_6_63, ips_license_variable_products, ips_license_advisory_65")
      .eq("id", profileRow.agency_id)
      .maybeSingle();
    if (ipsError) console.error("[DashboardLayout] IPS licensing read failed - hiding IPS Production", ipsError);
    const ipsUnlocked = !ipsError && resolveIpsLicensing(ipsRow).productionUnlocked;

    // Mirrors app/dashboard/page.tsx's own permission derivation exactly
    // (userRoleConfig lookup + fallbacks) — see that file if this ever
    // needs to change, and change both together.
    const roleConfig = (agencyRow?.custom_roles as { id: string; permissions?: Record<string, boolean> }[] | null)?.find(
      (r) => r.id === profileRow.role
    );
    const isOwnerOrManager = isManagerLevelRole(profileRow.role);
    const isBookkeeper = profileRow.role === "bookkeeper";
    const canViewAgencyDash = roleConfig?.permissions?.view_agency_dash ?? isOwnerOrManager;
    // Bookkeeper needs the Agency Payroll view (Commission tab) even though
    // it isn't a manager-level role - explicit OR here means this stays
    // correct even for an agency whose custom_roles JSON predates the
    // 'bookkeeper' role (so roleConfig is undefined and this falls through
    // to the default).
    const canViewTeamComm = roleConfig?.permissions?.view_team_comm ?? (isOwnerOrManager || isBookkeeper);
    const canManageSettings = canManageAgencySettings(profileRow, agencyRow);
    const { data: staffFlag } = await supabase.rpc("is_godmode_admin");
    const isStaff = staffFlag === true;

    const permissions: DashboardSidebarPermissions = {
      canViewAgencyDash,
      canViewTeamComm,
      canManageSettings,
      canViewWeeklyRank: roleConfig?.permissions?.view_weekly_rank ?? canViewAgencyDash,
      canViewAgencyMtd: roleConfig?.permissions?.view_agency_mtd ?? canViewAgencyDash,
      canViewLifeModule: roleConfig?.permissions?.view_life_module ?? canViewAgencyDash,
      canViewReports: roleConfig?.permissions?.view_reports ?? isOwnerOrManager,
      // Strictly the literal agency owner — no custom_roles override, no
      // 'admin' inclusion. See DashboardSidebarPermissions.isOwner and
      // components/AgentDashboardTab.tsx's header comment for why.
      isOwner: profileRow.role === "owner",
      isBookkeeper,
      canViewIps: ipsUnlocked && canAccessIps({ role: profileRow.role, is_registered_rep: isRegisteredRep }),
      gameplan: gameplanAccess(profileRow.role),
      canViewWhatsNew: !isBookkeeper && canViewWhatsNew(profileRow.role, isStaff),
    };

    // Owners land on their Agent Dashboard master command center by default;
    // Bookkeepers land directly on Commissions (the only tab they can see);
    // Producers land on My Gameplan; everyone else (Managers, Service, etc.)
    // lands on the Team Scoreboard. A `?tab=` deep link to a tab this user can
    // open wins over all of them.
    if (!hasSetDefaultTabRef.current) {
      hasSetDefaultTabRef.current = true;
      const urlTab = new URLSearchParams(window.location.search).get("tab");
      const allowedUrlTab = isDashboardTabId(urlTab) && isTabAllowed(urlTab, permissions) ? urlTab : null;
      setActiveTab(resolveDefaultDashboardTab(isBookkeeper ? "bookkeeper" : profileRow.role, allowedUrlTab));
    }

    setShellData({
      userId: user.id,
      isStaff,
      demoUser: isPublicDemoUser(user),
      role: (profileRow.role as string | null) ?? null,
      agencyId: (profileRow.agency_id as string | null) ?? null,
      user: {
        firstName: profileRow.first_name || "",
        lastName: profileRow.last_name || "",
        email: user.email || "",
        agencyName: (agencyRow?.name as string) || "",
        avatarUrl: (profileRow as { avatar_url?: string | null }).avatar_url || null,
      },
      permissions,
    });
  }, []);

  useEffect(() => {
    if (!isShellRoute) return;
    let mounted = true;
    (async () => {
      if (mounted) await loadShellData();
    })();
    return () => {
      mounted = false;
    };
  }, [isShellRoute, loadShellData]);

  // Re-checked on every navigation within /dashboard/* (pathname changes) —
  // cheap (a few single-row selects), and means switching from e.g. Cockpit
  // back to the main dashboard picks up a subscription that just synced in
  // via the Stripe webhook without needing a hard refresh.
  useEffect(() => {
    let mounted = true;
    const unlocked = { checked: true, gate: { locked: false } as BillingGate, isOwner: false, archived: false, officeCount: 1, cohortTier: null };
    (async () => {
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData.session?.user;
      if (!user?.id) {
        if (mounted) setBetaLock(unlocked);
        return;
      }

      const { data: profileRow, error: profileError } = await supabase
        .from("profiles")
        .select("role, agency_id, is_archived")
        .eq("id", user.id)
        .maybeSingle();

      // Archived seat: never render the dashboard, end the session.
      if (profileRow?.is_archived === true) {
        if (mounted) setBetaLock({ ...unlocked, archived: true });
        await supabase.auth.signOut({ scope: "local" });
        return;
      }

      if (profileError || !profileRow?.agency_id) {
        if (profileError) console.error("[DashboardLayout] beta-lock profile fetch failed", profileError);
        if (mounted) setBetaLock(unlocked);
        return;
      }

      // cohort_tier arrives with migration 20261216020000; before it exists, fall back to the original columns.
      const readGateRow = (columns: string) =>
        supabase.from("agencies").select(columns).eq("id", profileRow.agency_id).maybeSingle<AgencyBetaFields>();
      let { data: agencyRow, error: agencyError } = await readGateRow("beta_expires_at, subscription_status, cohort_tier");
      if (agencyError) ({ data: agencyRow, error: agencyError } = await readGateRow("beta_expires_at, subscription_status"));

      if (agencyError) {
        console.error("[DashboardLayout] beta-lock agency fetch failed", agencyError);
        if (mounted) setBetaLock(unlocked);
        return;
      }

      let gate = billingGate(agencyRow);
      // Deliberately the same narrow, hardcoded 'owner' check as
      // app/actions/stripeAdmin.ts's resolveBillingContext (no
      // custom_roles override, no 'admin' inclusion) — this decides who
      // sees a Subscribe button vs. an "ask your owner" message, and
      // must match the server's own idea of who's actually allowed to
      // start checkout.
      const isOwner = profileRow.role === "owner";
      const params = new URLSearchParams(window.location.search);
      const sessionId = params.get("session_id");
      if (gate.locked && isOwner && params.get("checkout") === "success" && sessionId && sessionData.session?.access_token) {
        if (mounted) setConfirmingCheckout(true);
        const confirmed = await confirmCheckoutSession({ accessToken: sessionData.session.access_token, sessionId });
        if (confirmed.success) gate = billingGate({ ...agencyRow, subscription_status: confirmed.status ?? null });
        if (mounted) setConfirmingCheckout(false);
      }

      let officeCount = 1;
      if (gate.locked && isOwner) {
        const { count } = await supabase.from("offices").select("id", { count: "exact", head: true }).eq("agency_id", profileRow.agency_id);
        officeCount = Math.max(count ?? 1, 1);
      }

      if (mounted) setBetaLock({ checked: true, gate, isOwner, archived: false, officeCount, cohortTier: agencyRow?.cohort_tier ?? null });
    })();
    return () => {
      mounted = false;
    };
  }, [pathname, gateRefresh]);

  // A finished checkout normally arrives via the webhook within seconds: re-check a few times before settling.
  useEffect(() => {
    if (!betaLock.gate.locked || typeof window === "undefined") return;
    if (new URLSearchParams(window.location.search).get("checkout") !== "success" || gateRefresh >= 3) return;
    const timer = window.setTimeout(() => setGateRefresh((n) => n + 1), 3000);
    return () => window.clearTimeout(timer);
  }, [betaLock.gate.locked, gateRefresh]);

  // Re-resolve shell data on sign-out/sign-in so this doesn't keep showing a
  // stale agency/name (or the chrome at all) after app/dashboard/page.tsx's
  // own SIGNED_OUT handling drops it back to its login form.
  useEffect(() => {
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        setShellData(null);
        hasSetDefaultTabRef.current = false;
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  const shellPermissions = shellData?.permissions;
  const canOpenTab = React.useCallback(
    (tab: DashboardTabId) => !!shellPermissions && isTabAllowed(tab, shellPermissions),
    [shellPermissions]
  );

  const contextValue = useMemo(
    () => ({ activeTab, setActiveTab, refreshShellUser: loadShellData }),
    [activeTab, loadShellData]
  );

  // Mounted once here (not per-tab in app/dashboard/page.tsx, not per-route)
  // so it persists across every /dashboard/* route without losing its local
  // conversation state — proxy.ts already gates the entire /dashboard/*
  // prefix behind authentication, so no extra session check is needed here.
  // Excluded only from the one-time post-onboarding "/dashboard/reveal"
  // celebration screen, which wants to stay a clean, chrome-free moment.
  const showAiChat = pathname !== "/dashboard/reveal";

  // Beta Conversion Gate — takes over EVERY route this layout wraps (no
  // sidebar, no page content, no AI chat) the instant the lockout check
  // above resolves to locked. Checked before both branches below so it
  // applies uniformly to shell routes (/dashboard, /dashboard/help) and
  // full-screen routes (/dashboard/cockpit, /dashboard/reveal) alike.
  // Renders nothing extra while `checked` is still false (initial fetch in
  // flight) — same "don't flash a lockout state before we actually know"
  // principle as `!shellData` below.
  if (betaLock.archived) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-900 px-4">
        <div role="alert" className="w-full max-w-md rounded-2xl border border-slate-700/80 bg-slate-800/90 p-8 text-center shadow-2xl shadow-black/40">
          <h1 className="text-xl font-bold text-white">Access Deactivated</h1>
          <p className="mt-3 text-sm text-slate-300">Your agency account access has been deactivated. Contact your agency administrator.</p>
          <a href="/" className="mt-6 inline-flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-500">
            Return to Sign In
          </a>
        </div>
      </div>
    );
  }

  if (confirmingCheckout || (betaLock.checked && betaLock.gate.locked)) {
    return (
      <DashboardShellContext.Provider value={contextValue}>
        <BetaCompleteModal
          isOwner={betaLock.isOwner}
          reason={betaLock.gate.locked ? betaLock.gate.reason : "subscribe"}
          officeCount={betaLock.officeCount}
          cohortTier={betaLock.cohortTier}
          confirming={confirmingCheckout}
        />
      </DashboardShellContext.Provider>
    );
  }

  // `{children}` must keep the same position in the tree whether or not the shell is showing:
  // moving it remounts app/dashboard/page.tsx, which re-runs its entire data boot the moment
  // shellData resolves. Without the shell the wrappers are `display: contents` (layout-neutral).
  const shell = isShellRoute ? shellData : null;
  return (
    <DashboardShellContext.Provider value={contextValue}>
      <WhatsNewProvider
        enabled={!!shell?.permissions.canViewWhatsNew}
        isStaff={!!shell?.isStaff}
        demoUser={!!shell?.demoUser}
        userId={shell?.userId ?? null}
        canOpenTab={canOpenTab}
      >
      <div className={shell ? "min-h-screen bg-gray-50 dark:bg-slate-950 flex flex-col md:flex-row" : "contents"}>
        {shell && <DashboardSidebar permissions={shell.permissions || emptyPermissions} />}
        <div className={shell ? "flex-1 flex flex-col min-w-0" : "contents"}>
          {shell && <DemoModeBanner />}
          {/* Owner/admin-only (role check lives inside the component) - see AnnualPlanBanner.tsx. */}
          {shell && (
            <AnnualPlanBanner
              role={shell.role}
              agencyId={shell.agencyId}
              canManageSettings={shell.permissions.canManageSettings}
              onFinalizeClick={(year) => {
                requestAnnualPlanYear(year);
                requestSettingsSection("annual_plan");
                setActiveTab("settings");
                if (pathname !== "/dashboard") router.push("/dashboard");
              }}
            />
          )}
          {shell && <DashboardTopHeader user={shell.user} />}
          <div className={shell ? "flex-1" : "contents"}>{children}</div>
        </div>
      </div>
      </WhatsNewProvider>
      {showAiChat && <AiSupportChat />}
    </DashboardShellContext.Provider>
  );
}
