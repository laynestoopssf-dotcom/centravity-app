// Scheduled IPS appointments (public.ips_appointments, migration 20261217030000): the Team Scoreboard
// hot button writes them; the IPS Production tile and the Data Ledger read them through these helpers.
import { isOwnerLevelRole } from "./roles";
import { canSeeOwnerProduction } from "./ownerVisibility";
import { isStealthFor, stealthLabel, type LeaderboardSettings } from "./gameplanMath";

export const IPS_APPOINTMENT_COLUMNS = "id, agency_id, producer_id, location_id, prospect_name, appointment_date, created_at, created_by";
export const PROSPECT_NAME_MAX = 120;

export interface IpsAppointment {
  id: string;
  agency_id: string;
  producer_id: string;
  location_id: string | null;
  prospect_name: string;
  appointment_date: string;
  created_at: string;
  created_by: string | null;
}

/** "By Date Booked" counts an appointment on the day it was logged; "By Appt Date" on the day it's scheduled for. */
export type IpsApptBasis = "booked" | "appt";

export interface IpsRosterMember {
  id: string;
  first_name?: string | null;
  last_name?: string | null;
  role?: string | null;
  office_id?: string | null;
  is_archived?: boolean | null;
}

/** Local calendar day (not toISOString(), which rolls US evenings into tomorrow's UTC date). */
export function localDateKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function apptBasisDate(appt: Pick<IpsAppointment, "created_at" | "appointment_date">, basis: IpsApptBasis): string {
  if (basis === "appt") return String(appt.appointment_date).slice(0, 10);
  const booked = new Date(appt.created_at);
  return Number.isNaN(booked.getTime()) ? "" : localDateKey(booked);
}

export function normalizeProspectName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, PROSPECT_NAME_MAX);
}

export interface IpsApptFilter {
  basis: IpsApptBasis;
  /** Inclusive YYYY-MM-DD bounds; omitted = open-ended. */
  start?: string;
  end?: string;
  /** Office filter; 'all' / undefined keeps every location. */
  officeId?: string | null;
}

export function filterIpsAppointments<T extends IpsAppointment>(rows: readonly T[] | null | undefined, filter: IpsApptFilter): T[] {
  const office = filter.officeId && filter.officeId !== "all" ? filter.officeId : null;
  return (rows || []).filter((a) => {
    if (office && a.location_id !== office) return false;
    const key = apptBasisDate(a, filter.basis);
    if (!key) return false;
    if (filter.start && key < filter.start) return false;
    if (filter.end && key > filter.end) return false;
    return true;
  });
}

/** Newest first by the active basis (ties: most recently booked first). */
export function sortIpsAppointments<T extends IpsAppointment>(rows: readonly T[], basis: IpsApptBasis): T[] {
  return [...rows].sort((a, b) => {
    const d = apptBasisDate(b, basis).localeCompare(apptBasisDate(a, basis));
    return d !== 0 ? d : String(b.created_at).localeCompare(String(a.created_at));
  });
}

export interface IpsApptRankRow {
  producerId: string;
  name: string;
  count: number;
  stealth: boolean;
}

export interface IpsApptRankOptions {
  /** The roster rows may be ranked from (already without the public demo viewer). */
  roster: readonly IpsRosterMember[];
  viewer: Pick<IpsRosterMember, "id" | "role"> | null | undefined;
  settings: LeaderboardSettings | null | undefined;
  /** Extra ids never ranked (the public demo viewer, when known). */
  excludeIds?: readonly string[];
}

/**
 * Team members ranked most to least appointments. Same leaderboard rules as Weekly Rank / Summit Pack:
 * the demo viewer and anyone off the roster never appear, owner/admin rows only while
 * owner_visible_on_leaderboards is on (or the viewer is owner-level), and Stealth Mode anonymizes
 * teammates for everyone but owners and managers (the viewer always sees their own name).
 */
export function rankIpsAppointments(rows: readonly IpsAppointment[], opts: IpsApptRankOptions): IpsApptRankRow[] {
  const exclude = new Set(opts.excludeIds || []);
  const byId = new Map(opts.roster.filter((m) => !exclude.has(m.id)).map((m) => [m.id, m]));
  const settings = opts.settings ?? {};
  const showOwners = canSeeOwnerProduction(settings, opts.viewer?.role);
  const counts = new Map<string, number>();
  for (const a of rows) {
    const member = byId.get(a.producer_id);
    if (!member) continue;
    if (isOwnerLevelRole(member.role) && !showOwners && member.id !== opts.viewer?.id) continue;
    counts.set(member.id, (counts.get(member.id) || 0) + 1);
  }
  const nameOf = (m: IpsRosterMember) => `${m.first_name || ""} ${m.last_name || ""}`.trim() || "Teammate";
  const ranked = [...counts.entries()]
    .map(([id, count]) => ({ member: byId.get(id)!, count }))
    .sort((a, b) => b.count - a.count || nameOf(a.member).localeCompare(nameOf(b.member)));
  const stealthOn = isStealthFor(settings, opts.viewer?.role);
  return ranked.map(({ member, count }, idx) => {
    const stealth = stealthOn && member.id !== opts.viewer?.id;
    return { producerId: member.id, name: stealth ? stealthLabel(idx) : nameOf(member), count, stealth };
  });
}

/** Delete rule (mirrors user_can_delete_agency_row): your own row, or any row for owners/managers. */
export function canDeleteIpsAppointment(appt: Pick<IpsAppointment, "producer_id">, viewerId: string | null | undefined, canManageRows: boolean): boolean {
  return canManageRows || (!!viewerId && appt.producer_id === viewerId);
}

/** Where a new appointment is filed: the Scoreboard's active location, else the credited producer's office. */
export function resolveApptLocation(activeOfficeId: string | null | undefined, producer: Pick<IpsRosterMember, "office_id"> | null | undefined): string | null {
  if (activeOfficeId && activeOfficeId !== "all") return activeOfficeId;
  return producer?.office_id || null;
}
