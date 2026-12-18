// =============================================================================
// Shared role-tier helpers.
// -----------------------------------------------------------------------------
// `profiles.role` is a free-text column (no DB-level enum backs it), holding
// 'owner' (the agency creator, exactly one per agency — see
// app/actions/onboarding.ts's saveStep1Foundation), 'manager', 'producer',
// 'service', 'admin', or 'bookkeeper' (all selectable when inviting a team
// member — see TeamInviteRole/VALID_ROLES in app/actions/teamInvites.ts and
// the invite dropdown in components/SettingsTab.tsx). 'bookkeeper' is a
// highly-restricted, payroll-only role — unlike every other role here, its
// nav access isn't composed from the isOwnerLevelRole/isManagerLevelRole
// tiers below at all; it's hardcoded to just the Commission tab (+ My
// Profile for its own password) in components/dashboard/DashboardSidebar.tsx
// and app/dashboard/layout.tsx.
//
// An agency can also override any non-owner role's permissions via
// agencies.custom_roles (a per-agency JSON column — see the role management
// UI in components/SettingsTab.tsx and DEFAULT_ROLES there for the built-in
// fallback set). These two helpers are only the LAST-RESORT fallback used
// when no custom_roles entry matches a given role id, exactly like every
// `userRoleConfig?.permissions?.xxx ?? isOwnerLevelRole(...)` check
// throughout the app already does — a custom role can still grant a
// 'producer' elevated access, or take it away from a 'manager'; these
// helpers just define what happens absent that.
//
// 'admin' is treated as fully owner-equivalent by isOwnerLevelRole() — every
// permission gate in the app (nav visibility, Settings/Team access, data
// prefetching, etc.) should route through one of these two helpers rather
// than re-deriving its own `role === 'owner'` check, so admin's access
// stays consistent everywhere. A gate that showed a nav link to admins but
// then refused to render anything behind it would just trade "clicks an
// unauthorized link" for "clicks an authorized-looking link that renders
// nothing" — exactly the flicker/dead-end this exists to avoid.
//
// EXCEPTION — Stripe billing (resolveBillingContext in
// app/actions/stripeAdmin.ts, and canManageBilling in SettingsTab.tsx) is
// deliberately its own, narrower, hardcoded `role === 'owner'` check with no
// custom_roles override and no 'admin' inclusion — changing a subscription
// is scoped to the literal agency owner on purpose. Do not route billing
// through isOwnerLevelRole().
// =============================================================================

export function isOwnerLevelRole(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export function isManagerLevelRole(role: string | null | undefined): boolean {
  return isOwnerLevelRole(role) || role === "manager";
}

// IPS Production (investment New Money) is a securities-licensing boundary, not a management tier: no
// custom_roles override, and a manager only gets in if they're a Registered Rep. Mirrors the
// user_has_ips_access() RLS helper (supabase/migrations/20261201000000_add_ips_and_life_billing.sql),
// which is the real enforcement - this only decides whether the tab/queries exist at all.
export function canAccessIps(profile: { role?: string | null; is_registered_rep?: boolean | null; is_archived?: boolean | null } | null | undefined): boolean {
  if (!profile || profile.is_archived) return false;
  if (isOwnerLevelRole(profile.role)) return true;
  return profile.is_registered_rep === true && profile.role !== "bookkeeper";
}

// -----------------------------------------------------------------------------
// Roles & Permissions switches. Each mirrors a Postgres helper in
// supabase/migrations/20261218010000_align_role_switch_permissions.sql, which is
// the real enforcement; keep the two in lockstep.
// -----------------------------------------------------------------------------
type RoleProfile = { role?: string | null } | null | undefined;
type RoleAgency = { custom_roles?: unknown } | null | undefined;

/** The role's explicit switch in agencies.custom_roles, or undefined when unset. */
export function rolePermission(agency: RoleAgency, role: string | null | undefined, permission: string): boolean | undefined {
  const roles = Array.isArray(agency?.custom_roles) ? (agency!.custom_roles as { id?: string; permissions?: Record<string, unknown> }[]) : [];
  const value = roles.find((r) => r?.id === role)?.permissions?.[permission];
  return typeof value === "boolean" ? value : undefined;
}

/** user_can_manage_agency_settings(): owner always, bookkeeper never, else the switch (unset = admin only). */
export function canManageAgencySettings(profile: RoleProfile, agency: RoleAgency): boolean {
  const role = profile?.role;
  if (role === "owner") return true;
  if (!role || role === "bookkeeper") return false;
  return rolePermission(agency, role, "manage_settings") ?? role === "admin";
}

/** user_can_edit_historical(): Settings access plus the edit_historical switch (unset = admin/manager). */
export function canEditHistoricalData(profile: RoleProfile, agency: RoleAgency): boolean {
  if (!canManageAgencySettings(profile, agency)) return false;
  const role = profile?.role;
  if (role === "owner") return true;
  return rolePermission(agency, role, "edit_historical") ?? (role === "admin" || role === "manager");
}

/** user_can_manage_comp_plans(): the owner, or an admin holding manage_settings + view_team_comm. */
export function canManageCompPlans(profile: RoleProfile, agency: RoleAgency): boolean {
  const role = profile?.role;
  if (role === "owner") return true;
  if (role !== "admin") return false;
  return canManageAgencySettings(profile, agency) && (rolePermission(agency, role, "view_team_comm") ?? true);
}

const ROLE_TAGS: Record<string, string> = { owner: "Owner", admin: "Admin", manager: "Manager" };

/** Suffix for a roster row in pickers: "(You)" on your own row, else "(Owner)" / "(Admin)" / "(Manager)". */
export function rosterRoleSuffix(member: { id: string; role?: string | null }, viewerId: string | null | undefined): string {
  if (member.id === viewerId) return " (You)";
  const tag = member.role ? ROLE_TAGS[member.role] : undefined;
  return tag ? ` (${tag})` : "";
}
