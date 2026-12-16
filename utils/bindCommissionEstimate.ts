// "Estimated Commission Earned on Issue" - the pop-up shown right after a bind.
//
// The bound policies are priced as if they issued today, against the producer's real issued rows
// for this month, through the same engine the Itemized Commission Statement uses
// (calculateCommission + policyCommissionAmount in utils/commissionMath.ts): comp plan base rates,
// unlock thresholds, retroactive accelerator tiers, renewals at $0. With the variable-products
// license on, VUL is paid by the IPS target/excess split under the rep's IPS comp plan instead.
//
// Privacy: the estimate is computed and shown only in the browser that logged the bind. It is never
// part of the agency-wide Realtime celebration toast. A peer logger only sees a teammate's payout
// if they are manager-level with Team Commissions access, and an owner/admin binding their own
// business gets no pop-up at all (owner production is not payroll).

import {
  activeTierLabel,
  calculateCommission,
  commissionRateLineFor,
  formatCommissionRate,
  makeParentLineResolver,
  policyCommissionAmount,
  rateForLine,
  resolveAcceleratorMetricValue,
  type AcceleratorRule,
  type CommissionPolicyRow,
  type CompPlanRules,
} from "./commissionMath";
import { isManagerLevelRole, isOwnerLevelRole } from "./roles";
import { isVariableUniversalLife } from "./productLines";
import {
  isIpsEligibleRep,
  normalizeIpsCommissionConfig,
  normalizeRepCompPlan,
  resolveIpsLicensing,
  vulInstallments,
  type IpsCommissionConfig,
  type IpsRepMember,
  type RepCompPlan,
  type VulPolicyRow,
} from "./ipsCommissionMath";

export type BindEstimateSkip = "owner" | "peer_private" | "no_plan" | "nothing_payable" | "load_failed";

/** Decided before any data is loaded, so a suppressed estimate never even reads the comp plan. */
export function bindEstimateVisibility(input: {
  viewerId: string;
  viewerRole: string | null | undefined;
  viewerCanViewTeamComm: boolean;
  producerId: string;
  producerRole: string | null | undefined;
}): { show: true } | { show: false; reason: Extract<BindEstimateSkip, "owner" | "peer_private"> } {
  if (isOwnerLevelRole(input.producerRole)) return { show: false, reason: "owner" };
  if (input.viewerId !== input.producerId && !(isManagerLevelRole(input.viewerRole) && input.viewerCanViewTeamComm)) {
    return { show: false, reason: "peer_private" };
  }
  return { show: true };
}

export interface BoundPolicyInput extends VulPolicyRow {
  id?: string | null;
  product_line?: string | null;
  premium_amount?: number | string | null;
  is_renewal?: boolean | null;
}

export interface BindEstimateLine {
  productLine: string;
  count: number;
  premium: number;
  rateLabel: string;
  amount: number;
  kind: "plan" | "vul";
}

export interface BindEstimate {
  amount: number;
  premium: number;
  lines: BindEstimateLine[];
  planName: string | null;
  tierLabel: string;
  /** Short notes: unlocking, newly reached accelerator, distance to the next one, still locked. */
  notes: string[];
  /** Extra this month beyond the new policies' own payout (retroactive tier bump / flat bonus). */
  monthLift: number;
  lockedAfter: boolean;
}

const UNIT_APPS = new Set(["life_health_apps", "total_apps"]);
const METRIC_LABELS: Record<string, string> = {
  life_health_apps: "Life/Health apps",
  life_premium: "Life/Health premium",
  pnc_premium: "P&C premium",
  total_premium: "total premium",
  total_apps: "total apps",
};
const TARGET_LABELS: Record<string, string> = {
  pnc_base: "P&C",
  auto_base: "Auto",
  fire_base: "Fire",
  life_base: "Life",
  term_life_base: "Term Life",
  whole_life_base: "Whole Life",
  health_base: "Health",
  health_medicare_base: "Medicare",
};
const money = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const remainingLabel = (metric: string | undefined, remaining: number) =>
  UNIT_APPS.has(metric || "") ? `${Math.ceil(remaining)} more ${METRIC_LABELS[metric || ""] ?? "apps"}` : `${money(remaining)} more ${METRIC_LABELS[metric || ""] ?? "premium"}`;
const rewardLabel = (acc: AcceleratorRule) =>
  acc.reward_type === "flat_bonus"
    ? `a ${money(Number(acc.bonus_amount || 0))} bonus`
    : `+${Number(acc.bump_percent || 0)}% on ${TARGET_LABELS[acc.target_line || ""] ?? "the target line"}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function estimateBindCommission(input: {
  producerId: string;
  plan: { name?: string | null; rules?: CompPlanRules | null } | null;
  /** The producer's policies already issued this month (the bound ids are ignored if present). */
  monthIssued: CommissionPolicyRow[];
  bound: BoundPolicyInput[];
  getParentLine: (line: string) => string;
  now: Date;
  vul?: { split: boolean; member: IpsRepMember | null; repPlan: RepCompPlan | null; config: IpsCommissionConfig } | null;
}): BindEstimate | { skip: BindEstimateSkip } {
  const { producerId, plan, getParentLine, now } = input;
  const issuedAt = now.toISOString();
  const boundIds = new Set(input.bound.map((p) => p.id).filter(Boolean) as string[]);
  const prior = input.monthIssued.filter((p) => !(p.id && boundIds.has(p.id)) && p.user_id === producerId);
  const vulSplit = Boolean(input.vul?.split);
  const isVul = (p: BoundPolicyInput) => vulSplit && isVariableUniversalLife(p.product_line || "");
  const planPolicies = input.bound.filter((p) => !isVul(p) && p.product_line !== "Complex Resolution");
  const vulPolicies = input.bound.filter(isVul);
  const asIssued = (p: BoundPolicyInput): CommissionPolicyRow => ({
    id: p.id ?? undefined, user_id: producerId, status: "issued", issued_at: issuedAt,
    product_line: p.product_line ?? "", premium_amount: p.premium_amount ?? 0, is_renewal: p.is_renewal ?? false,
  });

  const grouped = new Map<string, BindEstimateLine>();
  const add = (key: string, line: Omit<BindEstimateLine, "count">) => {
    const g = grouped.get(key);
    if (g) { g.count++; g.premium += line.premium; g.amount += line.amount; }
    else grouped.set(key, { ...line, count: 1 });
  };

  const notes: string[] = [];
  let planAmount = 0, monthLift = 0, lockedAfter = false, tierLabel = "Base schedule";
  const rules = plan?.rules || null;
  if (planPolicies.length > 0 && rules) {
    const run = (rows: CommissionPolicyRow[]) =>
      calculateCommission({ policies: rows, commissionMonth: now, userId: producerId, rules, manualBonusTotal: 0, getParentLine });
    const before = run(prior);
    const after = run([...prior, ...planPolicies.map(asIssued)]);
    lockedAfter = after.isLocked;
    for (const p of planPolicies) {
      const amount = policyCommissionAmount(asIssued(p), after.rates, getParentLine, false);
      const rateLine = commissionRateLineFor(p.product_line, getParentLine);
      const rate = rateLine ? rateForLine(after.rates, rateLine) : { rate: 0, rateType: "percent" as const };
      const rateLabel = p.is_renewal ? "Renewal (not paid)" : formatCommissionRate(rate.rate, rate.rateType);
      add(`plan|${p.product_line}|${rateLabel}`, { productLine: p.product_line || "Policy", premium: Number(p.premium_amount) || 0, rateLabel, amount, kind: "plan" });
      planAmount += amount;
    }
    if (!after.isLocked) {
      const earned = (r: typeof after) => (r.isLocked ? 0 : r.issuedComm + r.bonusTotal);
      monthLift = Math.max(0, round2(earned(after) - earned(before) - planAmount));
    }

    const accs = (rules.accelerators || []).filter((a) => Number(a.threshold || 0) > 0);
    const met = (r: typeof after, a: AcceleratorRule) => resolveAcceleratorMetricValue(a.metric, r.metrics) >= Number(a.threshold || 0);
    tierLabel = activeTierLabel(rules, after);

    if (before.isLocked && !after.isLocked) notes.push("This issue unlocks your commission for the month.");
    for (const a of accs) if (!met(before, a) && met(after, a)) notes.push(`Unlocks ${rewardLabel(a)} - applied to the whole month.`);
    if (after.isLocked) {
      const t = after.thresholds as Record<string, unknown>;
      const gaps: string[] = [];
      const needPrem = Number(t.required_premium_to_unlock || 0) - after.metrics.monthPotentialPremium;
      const needApps = Number(t.required_apps_to_unlock || 0) - after.metrics.monthTotalApps;
      const needLh = Number(t.required_life_health_apps_to_unlock || 0) - after.metrics.monthLifeHealthApps;
      if (needPrem > 0) gaps.push(`${money(needPrem)} more issued premium`);
      if (needApps > 0) gaps.push(`${Math.ceil(needApps)} more issued apps`);
      if (needLh > 0) gaps.push(`${Math.ceil(needLh)} more issued Life/Health apps`);
      notes.push(`Commission is still locked this month${gaps.length ? ` - ${gaps.join(", ")} to unlock` : ""}. This pays once it unlocks.`);
    } else {
      const next = accs
        .filter((a) => !met(after, a))
        .map((a) => ({ a, value: resolveAcceleratorMetricValue(a.metric, after.metrics), threshold: Number(a.threshold || 0) }))
        .map((x) => ({ ...x, progress: x.value / x.threshold }))
        .sort((x, y) => y.progress - x.progress)[0];
      if (next && next.progress >= 0.75) notes.push(`Close to the next tier: ${remainingLabel(next.a.metric, next.threshold - next.value)} unlocks ${rewardLabel(next.a)}.`);
    }
  }

  let vulAmount = 0;
  if (vulPolicies.length > 0 && input.vul) {
    const { member, repPlan, config } = input.vul;
    const eligible = isIpsEligibleRep(member) && !isOwnerLevelRole(member?.role);
    for (const p of vulPolicies) {
      let amount = 0;
      let rateLabel = "Registered Reps only";
      if (eligible && repPlan) {
        const insts = vulInstallments({ ...p, status: "issued", issued_at: issuedAt }, config.vul);
        const bucket = repPlan.vul;
        amount = insts.reduce((s, i) => s + (bucket.mode === "flat" ? (i.collected * bucket.rate) / 100 : (i.commission * bucket.rate) / 100), 0);
        rateLabel = bucket.mode === "flat" ? `${bucket.rate}% of premium (yr 1)` : `${bucket.rate}% of VUL commission (yr 1)`;
      } else if (eligible) {
        rateLabel = "No IPS comp plan yet";
      }
      add(`vul|${p.product_line}|${rateLabel}`, { productLine: p.product_line || "Variable Universal Life", premium: Number(p.premium_amount) || 0, rateLabel, amount, kind: "vul" });
      vulAmount += amount;
    }
    if (vulAmount > 0) notes.push("VUL pays through IPS as premium is collected over the first policy year.");
  }

  if (planPolicies.length > 0 && !rules && vulAmount <= 0) return { skip: "no_plan" };
  const amount = round2(planAmount + vulAmount);
  if (!(amount > 0)) return { skip: planPolicies.length > 0 && !rules ? "no_plan" : "nothing_payable" };

  return {
    amount,
    premium: input.bound.reduce((s, p) => s + (Number(p.premium_amount) || 0), 0),
    lines: [...grouped.values()].map((l) => ({ ...l, amount: round2(l.amount) })),
    planName: plan?.name ?? null,
    tierLabel,
    notes,
    monthLift,
    lockedAfter,
  };
}

// ---------------------------------------------------------------------------------------------------
// Loader (browser): everything the estimate needs, for one bind.
// ---------------------------------------------------------------------------------------------------

type Client = { from: (table: string) => any };

export interface BindEstimateRequest {
  agencyId: string;
  creditUserId: string;
  policyIds: string[];
  viewer: { id: string; role?: string | null };
  viewerCanViewTeamComm: boolean;
  /** The producer's role when the caller already has the roster (skips the query on a suppressed estimate). */
  producerRole?: string | null;
  now?: Date;
}

export interface BindEstimateResult {
  producerName: string;
  forPeer: boolean;
  estimate: BindEstimate;
}

export async function loadBindCommissionEstimate(client: Client, req: BindEstimateRequest): Promise<BindEstimateResult | { skip: BindEstimateSkip }> {
  const now = req.now ?? new Date();
  if (req.policyIds.length === 0) return { skip: "nothing_payable" };
  if (req.producerRole !== undefined) {
    const early = bindEstimateVisibility({ viewerId: req.viewer.id, viewerRole: req.viewer.role, viewerCanViewTeamComm: req.viewerCanViewTeamComm, producerId: req.creditUserId, producerRole: req.producerRole });
    if (!early.show) return { skip: early.reason };
  }
  const { data: producer, error: producerErr } = await client.from("profiles").select("*").eq("id", req.creditUserId).maybeSingle();
  if (producerErr || !producer) return { skip: "load_failed" };
  const visible = bindEstimateVisibility({ viewerId: req.viewer.id, viewerRole: req.viewer.role, viewerCanViewTeamComm: req.viewerCanViewTeamComm, producerId: req.creditUserId, producerRole: producer.role });
  if (!visible.show) return { skip: visible.reason };

  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const [agencyRes, boundRes, issuedRes, planRes] = await Promise.all([
    client.from("agencies").select("*").eq("id", req.agencyId).maybeSingle(),
    client.from("policies").select("*").in("id", req.policyIds),
    client.from("policies").select("id, user_id, status, premium_amount, product_line, is_renewal, issued_at")
      .eq("agency_id", req.agencyId).eq("user_id", req.creditUserId).eq("status", "issued")
      .gte("issued_at", monthStart.toISOString()).lt("issued_at", nextMonth.toISOString()).limit(5000),
    producer.comp_plan_id
      ? client.from("comp_plans").select("id, name, rules").eq("id", producer.comp_plan_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (agencyRes.error || boundRes.error || issuedRes.error) return { skip: "load_failed" };
  const agency = agencyRes.data || {};
  const getParentLine = makeParentLineResolver(agency.custom_product_lines);
  const licensing = resolveIpsLicensing(agency);
  const bound = (boundRes.data || []) as BoundPolicyInput[];
  const vulSplit = licensing.vulSplit;
  const monthIssued = ((issuedRes.data || []) as CommissionPolicyRow[]).filter((p) => !(vulSplit && isVariableUniversalLife(p.product_line || "")));

  let vul: Parameters<typeof estimateBindCommission>[0]["vul"] = null;
  if (vulSplit && bound.some((p) => isVariableUniversalLife(p.product_line || ""))) {
    const { data: repRow } = await client.from("ips_rep_comp_plans").select("profile_id, config").eq("profile_id", req.creditUserId).maybeSingle();
    vul = { split: true, member: producer as IpsRepMember, repPlan: repRow ? normalizeRepCompPlan(repRow.config) : null, config: normalizeIpsCommissionConfig(agency.ips_commission_config) };
  }

  const estimate = estimateBindCommission({ producerId: req.creditUserId, plan: planRes.data ?? null, monthIssued, bound, getParentLine, now, vul });
  if ("skip" in estimate) return estimate;
  return {
    producerName: [producer.first_name, producer.last_name].filter(Boolean).join(" ") || "Teammate",
    forPeer: req.creditUserId !== req.viewer.id,
    estimate,
  };
}
