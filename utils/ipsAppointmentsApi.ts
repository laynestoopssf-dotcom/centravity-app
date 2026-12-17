import { supabase } from "./supabase";
import { IPS_APPOINTMENT_COLUMNS, normalizeProspectName, type IpsAppointment } from "./ipsAppointments";

/** Every appointment booked OR scheduled inside [start, end) - enough for either "By Date Booked" or "By Appt Date". */
export async function fetchIpsAppointmentsWindow(agencyId: string, start: Date, end: Date): Promise<IpsAppointment[]> {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const lastDay = new Date(end.getTime() - 1);
  const { data, error } = await supabase
    .from("ips_appointments")
    .select(IPS_APPOINTMENT_COLUMNS)
    .eq("agency_id", agencyId)
    .or(`and(created_at.gte.${start.toISOString()},created_at.lt.${end.toISOString()}),and(appointment_date.gte.${day(start)},appointment_date.lte.${day(lastDay)})`)
    .order("created_at", { ascending: false })
    .limit(10000);
  if (error) throw error;
  return (data || []) as IpsAppointment[];
}

/** Data Ledger rows: booked in [start, end] (end null = through now), optionally one producer / location. */
export async function fetchLedgerIpsAppointments(opts: {
  agencyId: string;
  start: Date;
  end: Date | null;
  producerId?: string | null;
  locationId?: string | null;
}): Promise<IpsAppointment[]> {
  let q = supabase
    .from("ips_appointments")
    .select(IPS_APPOINTMENT_COLUMNS)
    .eq("agency_id", opts.agencyId)
    .gte("created_at", opts.start.toISOString());
  if (opts.end) q = q.lte("created_at", opts.end.toISOString());
  if (opts.producerId) q = q.eq("producer_id", opts.producerId);
  if (opts.locationId && opts.locationId !== "all") q = q.eq("location_id", opts.locationId);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(10000);
  if (error) throw error;
  return (data || []) as IpsAppointment[];
}

export async function createIpsAppointment(input: {
  agencyId: string;
  producerId: string;
  createdBy: string;
  locationId: string | null;
  prospectName: string;
  appointmentDate: string;
}): Promise<IpsAppointment> {
  const { data, error } = await supabase
    .from("ips_appointments")
    .insert({
      agency_id: input.agencyId,
      producer_id: input.producerId,
      created_by: input.createdBy,
      location_id: input.locationId,
      prospect_name: normalizeProspectName(input.prospectName),
      appointment_date: input.appointmentDate,
    })
    .select(IPS_APPOINTMENT_COLUMNS)
    .single();
  if (error) throw error;
  return data as IpsAppointment;
}

/** RLS filters rows it won't let you delete instead of erroring, so this returns the ids actually removed. */
export async function deleteIpsAppointments(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { data, error } = await supabase.from("ips_appointments").delete().in("id", ids).select("id");
  if (error) throw error;
  return (data || []).map((r: { id: string }) => r.id);
}
