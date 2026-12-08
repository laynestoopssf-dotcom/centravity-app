// Bind celebration dedupe for the Realtime `policies` listener (app/dashboard/page.tsx).
//
// `policies` keeps REPLICA IDENTITY DEFAULT, so an UPDATE payload's `old` record carries only the primary key and
// "was this row already bound?" can't be read off the event. The dashboard instead remembers which policy ids it
// already knows to be bound: a bind celebrates only when a row becomes bound that wasn't bound before (a direct
// bound INSERT, or a quote converted to bound), never when an already-bound row is edited.

export type PolicyChangeEvent = {
  eventType: "INSERT" | "UPDATE" | "DELETE";
  new?: { id?: string | null; status?: string | null } | null;
  old?: { id?: string | null } | null;
};

export type BindTracker = {
  /** Policy ids currently known to be in `bound` status. */
  known: Set<string>;
  /** True once the agency-wide bound snapshot has loaded. Until then an UPDATE can't prove a transition. */
  seeded: boolean;
};

export function createBindTracker(): BindTracker {
  return { known: new Set(), seeded: false };
}

/**
 * Syncs the tracker with loaded rows: bound rows are added, rows loaded in any other status are dropped.
 * `complete` marks the rows as the full agency-wide bound snapshot.
 */
export function seedBoundPolicies(
  tracker: BindTracker,
  rows: ReadonlyArray<{ id?: string | null; status?: string | null }> | null | undefined,
  { complete = false }: { complete?: boolean } = {},
): void {
  for (const row of rows ?? []) {
    if (!row?.id) continue;
    if (row.status === "bound") tracker.known.add(row.id);
    else tracker.known.delete(row.id);
  }
  if (complete) tracker.seeded = true;
}

export function forgetPolicies(tracker: BindTracker, ids: Iterable<string>): void {
  for (const id of ids) tracker.known.delete(id);
}

/** Applies one Realtime change to the tracker and returns whether it is a fresh bind worth celebrating. */
export function applyPolicyChange(tracker: BindTracker, event: PolicyChangeEvent): boolean {
  if (event.eventType === "DELETE") {
    if (event.old?.id) tracker.known.delete(event.old.id);
    return false;
  }
  const id = event.new?.id;
  if (!id) return false;
  if (event.new?.status !== "bound") {
    tracker.known.delete(id);
    return false;
  }
  const wasKnown = tracker.known.has(id);
  tracker.known.add(id);
  if (wasKnown) return false;
  return event.eventType === "INSERT" || tracker.seeded;
}
