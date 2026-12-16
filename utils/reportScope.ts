// Reports tab scope (Team Member + the dashboard's Global Location View). Location filters on the
// record's own office_id - the same rule as Agency MTD, Weekly Rank and the Contact Method card -
// so a producer who moved offices keeps their history where it was written.

export interface ReportScope {
  userId: string;
  officeId: string | null;
}

export const reportOfficeId = (officeFilter?: string | null): string | null =>
  officeFilter && officeFilter !== "all" ? officeFilter : null;

type Filterable<Q> = { eq(column: string, value: string): Q };

export function scopeReportQuery<Q extends Filterable<Q>>(query: Q, scope: ReportScope): Q {
  let q = query;
  if (scope.userId !== "all") q = q.eq("user_id", scope.userId);
  if (scope.officeId) q = q.eq("office_id", scope.officeId);
  return q;
}

/** Team Member picker options: everyone, or only the selected location's members. */
export function reportMembers<T extends { office_id?: string | null }>(team: T[] | null | undefined, officeId: string | null): T[] {
  return (team || []).filter((m) => !officeId || m.office_id === officeId);
}

export function reportScopeName(selectedUserId: string, memberName: string, officeId: string | null, officeLabel?: string | null): string {
  if (selectedUserId !== "all") return memberName;
  return officeId ? officeLabel || "Selected Location" : "Entire Agency";
}
