// Team Performance: "YTD Team & Product-Line Premium Rank".
//
// Built from the agency feed (agencyPolicies - the same rows behind Agency MTD), so it is only shown
// to viewers who already have an agency leaderboard scope. Production rules match the Scoreboard's
// YTD stats: bound/issued new business (renewals and Complex Resolution excluded) dated by
// bound_at -> written_at -> logged_at, plus each member's onboarding "starting YTD" baseline for
// the same year. The Location filter applies to the policy's office (baselines to the member's).
import { canSeeOwnerProduction, type OwnerVisibilitySettings } from "./ownerVisibility";
import { isOwnerLevelRole } from "./roles";
import { memberYtdBaseline } from "./ytdBaseline";

export const RANK_PARENT_LINES = ["Auto", "Fire", "Commercial", "Life", "Health"] as const;

export interface RankPolicy {
  user_id?: string | null;
  office_id?: string | null;
  status?: string | null;
  premium_amount?: number | string | null;
  product_line?: string | null;
  logged_at?: string | null;
  written_at?: string | null;
  bound_at?: string | null;
  is_renewal?: boolean | null;
}

export interface RankMember {
  id: string;
  first_name?: string | null;
  last_name?: string | null;
  role?: string | null;
  office_id?: string | null;
  is_archived?: boolean | null;
  [key: string]: unknown;
}

export interface RankRow {
  id: string;
  name: string;
  isOwner: boolean;
  /** 1-based by Total YTD Premium among non-owner rows; null for owner rows. */
  rank: number | null;
  premium: number;
  apps: number;
  byLine: Record<string, number>;
}

export interface TeamPremiumRank {
  lines: string[];
  rows: RankRow[];
  total: { premium: number; apps: number; byLine: Record<string, number> };
}

/** The agency's configured parent product lines (in catalog order), as premium columns. */
export function rankLineColumns(customLines: { name?: string; parent?: string }[] | null | undefined): string[] {
  const parents = (customLines || []).map((l) => l?.parent).filter((p): p is string => !!p && (RANK_PARENT_LINES as readonly string[]).includes(p));
  const ordered = [...new Set(parents)];
  return ordered.length > 0 ? ordered : [...RANK_PARENT_LINES];
}

const BASELINE_KEYS: Record<string, ["autoApps" | "fireApps" | "lifeApps" | "healthApps", "autoPremium" | "firePremium" | "lifePremium" | "healthPremium"]> = {
  Auto: ["autoApps", "autoPremium"],
  Fire: ["fireApps", "firePremium"],
  Life: ["lifeApps", "lifePremium"],
  Health: ["healthApps", "healthPremium"],
};

export function buildTeamPremiumRank(input: {
  policies: readonly RankPolicy[];
  team: readonly RankMember[];
  year: number;
  officeId: string;
  getParentLine: (line: string) => string;
  lines: string[];
  viewer: { id: string; role?: string | null };
  settings: OwnerVisibilitySettings & { stealth_mode_active?: boolean | null };
}): TeamPremiumRank {
  const { year, officeId, getParentLine, lines, viewer, settings } = input;
  const showOwners = canSeeOwnerProduction(settings, viewer.role);
  const emptyLines = () => Object.fromEntries(lines.map((l) => [l, 0])) as Record<string, number>;
  const acc = new Map<string, { premium: number; apps: number; byLine: Record<string, number> }>();
  const bucket = (id: string) => {
    let b = acc.get(id);
    if (!b) { b = { premium: 0, apps: 0, byLine: emptyLines() }; acc.set(id, b); }
    return b;
  };

  for (const p of input.policies) {
    if (!p.user_id || (p.status !== "bound" && p.status !== "issued") || p.is_renewal || p.product_line === "Complex Resolution") continue;
    if (officeId !== "all" && p.office_id !== officeId) continue;
    const at = p.bound_at || p.written_at || p.logged_at;
    if (!at || new Date(at).getFullYear() !== year) continue;
    const premium = Number(p.premium_amount) || 0;
    const b = bucket(p.user_id);
    b.apps++;
    b.premium += premium;
    const parent = getParentLine(p.product_line || "");
    if (parent in b.byLine) b.byLine[parent] += premium;
  }

  const eligible = input.team.filter((m) => {
    if (m.is_archived || m.role === "bookkeeper") return false;
    if (isOwnerLevelRole(m.role) && !showOwners) return false;
    return true;
  });

  for (const m of eligible) {
    if (officeId !== "all" && m.office_id !== officeId) continue;
    const base = memberYtdBaseline(m, year);
    for (const [line, [appsKey, premKey]] of Object.entries(BASELINE_KEYS)) {
      if (!base[appsKey] && !base[premKey]) continue;
      const b = bucket(m.id);
      b.apps += base[appsKey];
      b.premium += base[premKey];
      if (line in b.byLine) b.byLine[line] += base[premKey];
    }
  }

  const stealth = Boolean(settings?.stealth_mode_active) && viewer.role !== "owner" && viewer.role !== "manager";
  const members = eligible.filter((m) => {
    if (acc.has(m.id)) return true;
    // Zero-production sales staff still appear (in their own office); service staff only when they produced.
    if (m.role === "service") return false;
    return officeId === "all" || m.office_id === officeId;
  });

  const rows: RankRow[] = members.map((m) => {
    const b = acc.get(m.id) ?? { premium: 0, apps: 0, byLine: emptyLines() };
    return { id: m.id, name: `${m.first_name ?? ""} ${m.last_name ?? ""}`.trim() || "Team member", isOwner: isOwnerLevelRole(m.role), rank: null, ...b };
  });
  rows.sort((a, b) => b.premium - a.premium || b.apps - a.apps || a.name.localeCompare(b.name));
  let n = 0;
  for (const r of rows) {
    if (r.isOwner) continue;
    r.rank = ++n;
    if (stealth && r.id !== viewer.id) r.name = `Producer ${String.fromCharCode(64 + Math.min(26, r.rank))}`;
  }

  const total = rows.reduce(
    (t, r) => {
      t.premium += r.premium;
      t.apps += r.apps;
      for (const l of lines) t.byLine[l] += r.byLine[l] || 0;
      return t;
    },
    { premium: 0, apps: 0, byLine: emptyLines() }
  );
  return { lines, rows, total };
}
