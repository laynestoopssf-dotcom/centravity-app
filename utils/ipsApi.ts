import { supabase } from "./supabase";
import { resolveParentLine } from "./productLines";
import type { IpsAccount, IpsAccountType, IpsData, IpsDeposit, IpsSchedule, IpsStatus } from "./ipsMath";

// =============================================================================
// The ONLY module that reads or writes the ips_* tables. Callers must already have passed canAccessIps()
// (utils/roles.ts) - nothing here is imported by a component that mounts for other roles - and RLS
// (user_has_ips_access) enforces the same rule server-side regardless.
// Multi-row writes go through the SECURITY INVOKER RPCs in 20261201000000_add_ips_and_life_billing.sql so
// they are atomic and still subject to RLS.
// =============================================================================

const MISSING_SCHEMA_CODES = new Set(["42P01", "PGRST205", "PGRST202", "42883"]);
const missingSchemaError = () =>
  new Error("IPS tables aren't in the database yet - run migration 20261201000000_add_ips_and_life_billing.sql in Supabase.");

function rethrow(error: { code?: string; message?: string } | null): never {
  if (error && MISSING_SCHEMA_CODES.has(error.code || "")) throw missingSchemaError();
  throw error;
}

export async function fetchIpsData(agencyId: string): Promise<IpsData> {
  const [a, d, s] = await Promise.all([
    supabase.from("ips_accounts").select("*").eq("agency_id", agencyId).order("opened_date", { ascending: false }).limit(20000),
    supabase.from("ips_deposits").select("id, account_id, amount, funded_date, notes").eq("agency_id", agencyId).limit(100000),
    supabase
      .from("ips_contribution_schedules")
      .select("id, account_id, monthly_amount, effective_start_month, effective_end_month")
      .eq("agency_id", agencyId)
      .limit(100000),
  ]);
  const err = a.error || d.error || s.error;
  if (err) rethrow(err);
  return {
    accounts: (a.data || []) as IpsAccount[],
    deposits: (d.data || []) as IpsDeposit[],
    schedules: (s.data || []) as IpsSchedule[],
  };
}

export interface CreateIpsAccountInput {
  officeId: string | null;
  producerId: string;
  clientReference: string;
  accountType: IpsAccountType;
  openedDate: string;
  initialAmount: number;
  monthlyAmount: number;
  /** 'YYYY-MM-01'; defaults to the opened month server-side. */
  firstDraftMonth?: string | null;
  linkedPolicyId?: string | null;
  notes?: string | null;
}

export async function createIpsAccount(input: CreateIpsAccountInput): Promise<string> {
  const { data, error } = await supabase.rpc("ips_create_account", {
    p_office_id: input.officeId || null,
    p_producer_id: input.producerId,
    p_client_reference: input.clientReference,
    p_account_type: input.accountType,
    p_opened_date: input.openedDate,
    p_initial_amount: input.initialAmount || 0,
    p_monthly_amount: input.monthlyAmount || 0,
    p_first_draft_month: input.firstDraftMonth || null,
    p_linked_policy_id: input.linkedPolicyId || null,
    p_notes: input.notes || null,
  });
  if (error) rethrow(error);
  return data as string;
}

export async function addIpsDeposit(input: { agencyId: string; accountId: string; amount: number; fundedDate: string; notes?: string | null }) {
  const { error } = await supabase.from("ips_deposits").insert({
    agency_id: input.agencyId,
    account_id: input.accountId,
    amount: input.amount,
    funded_date: input.fundedDate,
    notes: input.notes || null,
  });
  if (error) rethrow(error);
}

/** effectiveMonth: 'YYYY-MM-01'. amount 0 stops drafts from that month. */
export async function setIpsMonthlyContribution(accountId: string, monthlyAmount: number, effectiveMonth: string) {
  const { error } = await supabase.rpc("ips_set_monthly_contribution", {
    p_account_id: accountId,
    p_monthly_amount: monthlyAmount,
    p_effective_month: effectiveMonth,
  });
  if (error) rethrow(error);
}

export async function setIpsAccountStatus(accountId: string, status: IpsStatus, effectiveDate: string) {
  const { error } = await supabase.rpc("ips_set_account_status", {
    p_account_id: accountId,
    p_status: status,
    p_effective_date: effectiveDate,
  });
  if (error) rethrow(error);
}

/**
 * Permanently deletes an IPS account; its deposits and contribution schedules cascade with it. A linked VUL Life
 * policy is not touched. RLS (20261202000000) lets owner/admin delete any account in the agency and a Registered
 * Rep only accounts credited to them - a rejected delete matches 0 rows with no error, hence the check.
 */
export async function deleteIpsAccount(accountId: string, agencyId: string) {
  const { data, error } = await supabase
    .from("ips_accounts")
    .delete()
    .eq("id", accountId)
    .eq("agency_id", agencyId)
    .select("id");
  if (error) rethrow(error);
  if (!data?.length) {
    throw new Error("This IPS account wasn't deleted. It may already be gone, or it's credited to another rep (only an owner or admin can delete those).");
  }
}

export interface LinkableLifePolicy {
  id: string;
  user_id: string;
  product_line: string;
  premium_amount: number;
  status: string;
  bound_at: string | null;
  issued_at: string | null;
}

/** Bound/issued Life policies in the agency that no IPS account links to yet (VUL dual-credit picker). */
export async function fetchLinkableLifePolicies(
  agencyId: string,
  productLines: { name: string; parent: string }[],
  linkedPolicyIds: Set<string>
): Promise<LinkableLifePolicy[]> {
  const { data, error } = await supabase
    .from("policies")
    .select("id, user_id, product_line, premium_amount, status, bound_at, issued_at")
    .eq("agency_id", agencyId)
    .in("status", ["bound", "issued"])
    .order("bound_at", { ascending: false })
    .limit(2000);
  if (error) throw error;
  return ((data || []) as LinkableLifePolicy[]).filter(
    (p) => resolveParentLine(p.product_line, productLines) === "Life" && !linkedPolicyIds.has(p.id)
  );
}

export async function setProfileRegisteredRep(profileId: string, value: boolean) {
  const { error } = await supabase.rpc("set_profile_registered_rep", { p_profile_id: profileId, p_value: value });
  if (error) rethrow(error);
}
