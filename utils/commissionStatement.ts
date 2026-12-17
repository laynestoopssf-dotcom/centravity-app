// Itemized Commission Statement rows for one producer and month, split Issued vs. Pending with the
// SAME rules calculateCommission uses: Issued = isCommissionEligible (status 'issued', issued_at in the
// month), Pending = isCommissionPending (still 'bound', within PENDING_MAX_AGE_DAYS). Issued subtotal
// commission equals CommissionResult.issuedComm (0 while locked); Pending subtotal equals pipelineComm
// (priced at the month's earned rates even while locked - it pays when it issues).
import {
  isCommissionEligible,
  isCommissionPending,
  policyCommissionAmount,
  type CommissionPolicyRow,
  type ResolvedRates,
} from "./commissionMath";

export type StatementFilter = "all" | "issued" | "pending";

export interface StatementRow<T> {
  policy: T;
  state: "issued" | "pending";
  /** issued_at for Issued rows; the production date (bound_at, else written_at, else logged_at) for Pending. */
  date: string | null;
  premium: number;
  commission: number;
}

export interface StatementSubtotal {
  count: number;
  premium: number;
  commission: number;
}

export interface CommissionStatement<T> {
  issued: StatementRow<T>[];
  pending: StatementRow<T>[];
  totals: Record<StatementFilter, StatementSubtotal>;
}

const cents = (n: number) => Math.round(n * 100);

export function buildCommissionStatement<T extends CommissionPolicyRow>({
  policies,
  userId,
  month,
  rates,
  getParentLine,
  isLocked,
  asOf = new Date(),
}: {
  policies: readonly T[] | null | undefined;
  userId: string | null | undefined;
  month: Date;
  rates: ResolvedRates | null | undefined;
  getParentLine: (line: string) => string;
  isLocked: boolean;
  asOf?: Date;
}): CommissionStatement<T> {
  const mine = (policies || []).filter((p) => !!userId && p.user_id === userId);
  const toRow = (p: T, state: "issued" | "pending"): StatementRow<T> => ({
    policy: p,
    state,
    date: state === "issued" ? p.issued_at || null : p.bound_at || p.written_at || p.logged_at || null,
    premium: Number(p.premium_amount) || 0,
    commission: policyCommissionAmount(p, rates, getParentLine, state === "issued" ? isLocked : false),
  });
  const byDateDesc = (a: StatementRow<T>, b: StatementRow<T>) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime();
  const issued = mine.filter((p) => isCommissionEligible(p, month)).map((p) => toRow(p, "issued")).sort(byDateDesc);
  const pending = mine.filter((p) => isCommissionPending(p, month, asOf)).map((p) => toRow(p, "pending")).sort(byDateDesc);
  const sum = (rows: StatementRow<T>[]): StatementSubtotal => ({
    count: rows.length,
    premium: rows.reduce((s, r) => s + cents(r.premium), 0) / 100,
    commission: rows.reduce((s, r) => s + cents(r.commission), 0) / 100,
  });
  const issuedTotal = sum(issued);
  const pendingTotal = sum(pending);
  return {
    issued,
    pending,
    totals: {
      issued: issuedTotal,
      pending: pendingTotal,
      all: {
        count: issuedTotal.count + pendingTotal.count,
        premium: (cents(issuedTotal.premium) + cents(pendingTotal.premium)) / 100,
        commission: (cents(issuedTotal.commission) + cents(pendingTotal.commission)) / 100,
      },
    },
  };
}

export function statementRowsFor<T>(statement: CommissionStatement<T>, filter: StatementFilter): StatementRow<T>[] {
  if (filter === "issued") return statement.issued;
  if (filter === "pending") return statement.pending;
  return [...statement.issued, ...statement.pending].sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
}
