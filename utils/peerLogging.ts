// Peer activity logging: who may log Touches, Convos, Pivots, Quotes and Bound apps for a teammate, and who
// can be credited. The database is the real enforcement (guard_activity_attribution in
// supabase/migrations/20261204000000_peer_logging_pivots_and_print.sql); this only decides what the UI offers.
import { isVariableUniversalLife } from "./productLines";

export interface PeerMember {
  id: string;
  first_name?: string | null;
  last_name?: string | null;
  role?: string | null;
  is_archived?: boolean | null;
  is_registered_rep?: boolean | null;
  office_id?: string | null;
}

export interface PeerAgencySettings {
  allow_peer_activity_logging?: boolean | null;
  custom_roles?: unknown;
  ips_enabled?: boolean | null;
  ips_license_variable_products?: boolean | null;
}

/** False until migration 20261204000000 is applied (the column isn't returned yet): no peer UI at all then. */
export const peerLoggingAvailable = (agency: PeerAgencySettings | null | undefined) => typeof agency?.allow_peer_activity_logging === "boolean";

/** Mirrors user_can_view_agency_rows(): owner always, bookkeeper never, custom_roles view_agency_dash, else admin/manager. */
export function canManageAgencyRows(profile: PeerMember | null | undefined, agency: PeerAgencySettings | null | undefined): boolean {
  if (!profile || profile.is_archived) return false;
  if (profile.role === "owner") return true;
  if (profile.role === "bookkeeper") return false;
  const roles = Array.isArray(agency?.custom_roles) ? (agency!.custom_roles as any[]) : [];
  const custom = roles.find((r) => r && r.id === profile.role)?.permissions?.view_agency_dash;
  if (typeof custom === "boolean") return custom;
  return profile.role === "admin" || profile.role === "manager";
}

export function canLogForOthers(profile: PeerMember | null | undefined, agency: PeerAgencySettings | null | undefined): boolean {
  if (!profile || profile.is_archived || profile.role === "bookkeeper") return false;
  if (!peerLoggingAvailable(agency)) return false;
  return agency!.allow_peer_activity_logging === true || canManageAgencyRows(profile, agency);
}

export const memberName = (m: Pick<PeerMember, "first_name" | "last_name"> | null | undefined) =>
  `${m?.first_name || ""} ${m?.last_name || ""}`.trim() || "Unnamed";

/** Creditable teammates (active, non-bookkeeper; the actor first), sorted by name. */
export function peerRecipients(team: PeerMember[], self: PeerMember | null | undefined): PeerMember[] {
  const list = [...(team || [])];
  if (self && !list.some((m) => m.id === self.id)) list.push(self);
  const eligible = list.filter((m) => !m.is_archived && m.role !== "bookkeeper");
  return eligible.sort((a, b) => (a.id === self?.id ? -1 : b.id === self?.id ? 1 : memberName(a).localeCompare(memberName(b))));
}

/** VUL recipient gate (mirrors the policies trigger): only when the Variable Life & Annuities license is on. */
export function vulRecipientAllowed(member: PeerMember | null | undefined, agency: PeerAgencySettings | null | undefined): boolean {
  if (!(agency?.ips_enabled === true && agency?.ips_license_variable_products === true)) return true;
  if (!member) return false;
  return member.role === "owner" || (member.is_registered_rep === true && !member.is_archived);
}

export const isVulProduct = (productLine: string | null | undefined) => isVariableUniversalLife(productLine || "");

/** "Logged by [Name]" for a row a teammate entered on the producer's behalf; null when self-logged / unknown. */
export function loggedByLabel(
  row: { user_id?: string | null; logged_by?: string | null },
  nameById: (id: string) => string | null | undefined
): string | null {
  if (!row.logged_by || row.logged_by === row.user_id) return null;
  return `Logged by ${nameById(row.logged_by) || "a teammate"}`;
}
