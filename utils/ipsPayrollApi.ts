import { supabase } from "./supabase";
import type { IpsData } from "./ipsMath";
import { isVariableUniversalLife } from "./productLines";
import { normalizeRepCompPlan, type IpsCommissionConfig, type IpsOfficeBooks, type RepCompPlan, type VulPolicyRow } from "./ipsCommissionMath";

// =============================================================================
// IPS & Securities reads/writes behind revenue, Roam and payroll - usable by roles without IPS Production access.
// The payroll feed is a SECURITY DEFINER RPC (ips_commission_feed) that never returns client references or notes
// and scopes itself (payroll viewers: whole agency; a Registered Rep: their own accounts; anyone else: nothing).
// Reads degrade to empty when migration 20261203010000 isn't applied yet.
// =============================================================================

const isMissing = (e: { code?: string } | null | undefined) =>
  !!e && ["42P01", "42703", "42883", "PGRST202", "PGRST204", "PGRST205"].includes(e.code || "");

const EMPTY: IpsData = { accounts: [], deposits: [], schedules: [] };

export async function fetchIpsCommissionFeed(): Promise<IpsData> {
  const { data, error } = await supabase.rpc("ips_commission_feed");
  if (error) {
    if (!isMissing(error)) console.error("[ips] commission feed failed", error);
    return EMPTY;
  }
  const f = (data || {}) as Partial<IpsData>;
  return {
    accounts: (f.accounts || []).map((a) => ({ ...a, client_reference: "" })),
    deposits: f.deposits || [],
    schedules: f.schedules || [],
  };
}

export async function fetchIpsRepCompPlans(agencyId: string): Promise<Record<string, RepCompPlan>> {
  const { data, error } = await supabase.from("ips_rep_comp_plans").select("profile_id, config").eq("agency_id", agencyId);
  if (error) {
    if (!isMissing(error)) console.error("[ips] rep comp plans fetch failed", error);
    return {};
  }
  const out: Record<string, RepCompPlan> = {};
  for (const r of (data || []) as { profile_id: string; config: unknown }[]) out[r.profile_id] = normalizeRepCompPlan(r.config);
  return out;
}

export async function saveIpsRepCompPlan(agencyId: string, profileId: string, plan: RepCompPlan) {
  const { error } = await supabase
    .from("ips_rep_comp_plans")
    .upsert({ profile_id: profileId, agency_id: agencyId, config: normalizeRepCompPlan(plan) }, { onConflict: "profile_id" });
  if (error) throw error;
}

const VUL_COLUMNS =
  "id, user_id, office_id, status, product_line, premium_amount, billing_frequency, payment_cycle, issued_at, vul_target_premium, vul_non_commissionable_transfer";

/** Issued VUL policies whose first policy year can reach into `year` (issued on/after Jan 1 of year - 1). */
export async function fetchVulPolicies(agencyId: string, year: number): Promise<VulPolicyRow[]> {
  const { data, error } = await supabase
    .from("policies")
    .select(VUL_COLUMNS)
    .eq("agency_id", agencyId)
    .eq("status", "issued")
    .gte("issued_at", new Date(year - 1, 0, 1).toISOString())
    .limit(20000);
  if (error) {
    if (!isMissing(error)) console.error("[ips] VUL policies fetch failed", error);
    return [];
  }
  return ((data || []) as VulPolicyRow[]).filter((p) => isVariableUniversalLife(p.product_line || ""));
}

export interface IpsAgencySettingsPatch {
  ips_enabled: boolean;
  ips_license_series_6_63: boolean;
  ips_license_variable_products: boolean;
  ips_license_advisory_65: boolean;
  ips_roam_credit_multiplier: number;
  ips_commission_config: IpsCommissionConfig;
}

/** Owner/admin only (enforced by the agencies_guard_ips_settings trigger). */
export async function saveIpsAgencySettings(agencyId: string, patch: IpsAgencySettingsPatch) {
  const { data, error } = await supabase.from("agencies").update(patch).eq("id", agencyId).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("IPS & Securities settings weren't saved - only an agency owner or admin can change them.");
}

export type OfficeIpsBooksPatch = Required<Omit<IpsOfficeBooks, "id">>;

/** Owner/admin only (enforced by the offices_guard_ips_books trigger). */
export async function saveOfficeIpsBooks(officeId: string, patch: OfficeIpsBooksPatch) {
  const { data, error } = await supabase.from("offices").update(patch).eq("id", officeId).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("Office IPS books weren't saved - only an agency owner or admin can change them.");
}
