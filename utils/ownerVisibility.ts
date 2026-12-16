// Owner production on team leaderboards (agencies.owner_visible_on_leaderboards).
//
// Owner/admin rows are split out of every leaderboard (Agency MTD, Weekly Rank, Team Performance
// rank, Scoreboard roster, Summit Pack) and shown in their own "Agency Owner" section. The owner
// always sees their own row; everyone else sees it only while the flag is ON. Agency totals include
// owner production for every viewer either way - the flag only controls the owner's named row.
import { isOwnerLevelRole } from "./roles";

export type OwnerVisibilitySettings = { owner_visible_on_leaderboards?: boolean | null } | null | undefined;

export function canSeeOwnerProduction(settings: OwnerVisibilitySettings, viewerRole: string | null | undefined): boolean {
  return isOwnerLevelRole(viewerRole) || settings?.owner_visible_on_leaderboards === true;
}

/** The owner rows a viewer may see by name (empty when hidden). */
export function visibleOwnerRows<T>(rows: readonly T[] | null | undefined, settings: OwnerVisibilitySettings, viewerRole: string | null | undefined): T[] {
  return canSeeOwnerProduction(settings, viewerRole) ? [...(rows || [])] : [];
}
