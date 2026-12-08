"use client";

import React, { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { supabase } from "../../utils/supabase";
import { isOwnerLevelRole, isManagerLevelRole, canAccessIps } from "../../utils/roles";
import { resolveIpsLicensing } from "../../utils/ipsCommissionMath";
import { DashboardShellContext, type DashboardTabId } from "../../components/dashboard/DashboardShellContext";
import DashboardSidebar, { type DashboardSidebarPermissions } from "../../components/dashboard/DashboardSidebar";
import DashboardTopHeader, { type DashboardShellUser } from "../../components/dashboard/DashboardTopHeader";
import AiSupportChat from "../../components/dashboard/AiSupportChat";
import BetaCompleteModal from "../../components/dashboard/BetaCompleteModal";
import AnnualPlanBanner from "../../components/dashboard/AnnualPlanBanner";
import { requestSettingsSection, requestAnnualPlanYear } from "../../utils/settingsDeepLink";
import { isBetaAccessLocked } from "../../utils/billing";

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
};

interface ShellData {
  user: DashboardShellUser;
  permissions: DashboardSidebarPermissions;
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
  const [betaLock, setBetaLock] = useState<{ checked: boolean; locked: boolean; isOwner: boolean }>({
    checked: false,
    locked: false,
    isOwner: false,
  });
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
    const isOwnerLevel = isOwnerLevelRole(profileRow.role);
    const isBookkeeper = profileRow.role === "bookkeeper";
    const canViewAgencyDash = roleConfig?.permissions?.view_agency_dash ?? isOwnerOrManager;
    // Bookkeeper needs the Agency Payroll view (Commission tab) even though
    // it isn't a manager-level role - explicit OR here means this stays
    // correct even for an agency whose custom_roles JSON predates the
    // 'bookkeeper' role (so roleConfig is undefined and this falls through
    // to the default).
    const canViewTeamComm = roleConfig?.permissions?.view_team_comm ?? (isOwnerOrManager || isBookkeeper);
    const canManageSettings = roleConfig?.permissions?.manage_settings ?? isOwnerLevel;

    // Owners land on their Agent Dashboard master command center by default;
    // Bookkeepers land directly on Commissions (the only tab they can see);
    // everyone else (Team Members, Managers, etc.) lands on the Team
    // Scoreboard, same as before this tab existed.
    if (!hasSetDefaultTabRef.current) {
      hasSetDefaultTabRef.current = true;
      setActiveTab(profileRow.role === "owner" ? "agent" : isBookkeeper ? "commission" : "dashboard");
    }

    setShellData({
      role: (profileRow.role as string | null) ?? null,
      agencyId: (profileRow.agency_id as string | null) ?? null,
      user: {
        firstName: profileRow.first_name || "",
        lastName: profileRow.last_name || "",
        email: user.email || "",
        agencyName: (agencyRow?.name as string) || "",
        avatarUrl: (profileRow as { avatar_url?: string | null }).avatar_url || null,
      },
      permissions: {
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
      },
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
  // cheap (two single-row selects), and means switching from e.g. Cockpit
  // back to the main dashboard picks up a subscription that just synced in
  // via the Stripe webhook without needing a hard refresh.
  useEffect(() => {
    let mounted = true;
    (async () => {
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData.session?.user;
      if (!user?.id) {
        if (mounted) setBetaLock({ checked: true, locked: false, isOwner: false });
        return;
      }

      const { data: profileRow, error: profileError } = await supabase
        .from("profiles")
        .select("role, agency_id")
        .eq("id", user.id)
        .maybeSingle();

      if (profileError || !profileRow?.agency_id) {
        if (profileError) console.error("[DashboardLayout] beta-lock profile fetch failed", profileError);
        if (mounted) setBetaLock({ checked: true, locked: false, isOwner: false });
        return;
      }

      const { data: agencyRow, error: agencyError } = await supabase
        .from("agencies")
        .select("beta_expires_at, subscription_status")
        .eq("id", profileRow.agency_id)
        .maybeSingle();

      if (agencyError) {
        console.error("[DashboardLayout] beta-lock agency fetch failed", agencyError);
        if (mounted) setBetaLock({ checked: true, locked: false, isOwner: false });
        return;
      }

      if (mounted) {
        setBetaLock({
          checked: true,
          locked: isBetaAccessLocked(agencyRow),
          // Deliberately the same narrow, hardcoded 'owner' check as
          // app/actions/stripeAdmin.ts's resolveBillingContext (no
          // custom_roles override, no 'admin' inclusion) — this decides who
          // sees a Subscribe button vs. an "ask your owner" message, and
          // must match the server's own idea of who's actually allowed to
          // start checkout.
          isOwner: profileRow.role === "owner",
        });
      }
    })();
    return () => {
      mounted = false;
    };
  }, [pathname]);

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
  if (betaLock.checked && betaLock.locked) {
    return (
      <DashboardShellContext.Provider value={contextValue}>
        <BetaCompleteModal isOwner={betaLock.isOwner} />
      </DashboardShellContext.Provider>
    );
  }

  // `{children}` must keep the same position in the tree whether or not the shell is showing:
  // moving it remounts app/dashboard/page.tsx, which re-runs its entire data boot the moment
  // shellData resolves. Without the shell the wrappers are `display: contents` (layout-neutral).
  const shell = isShellRoute ? shellData : null;
  return (
    <DashboardShellContext.Provider value={contextValue}>
      <div className={shell ? "min-h-screen bg-gray-50 dark:bg-slate-950 flex flex-col md:flex-row" : "contents"}>
        {shell && <DashboardSidebar permissions={shell.permissions || emptyPermissions} />}
        <div className={shell ? "flex-1 flex flex-col min-w-0" : "contents"}>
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
      {showAiChat && <AiSupportChat />}
    </DashboardShellContext.Provider>
  );
}
