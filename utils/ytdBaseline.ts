// =============================================================================
// Onboarding "starting YTD" baselines (profiles.starting_ytd_*), year-gated.
// -----------------------------------------------------------------------------
// The wizard's Step 3 / Manage Historical Data catch-up numbers are production that happened
// BEFORE the agency started logging in Centravity - in the year they were entered. They must never
// roll forward: an agency that joined mid-2026 starts 2027 at zero like everyone else.
//
// profiles.starting_ytd_year (migration 20261201020000) records that year; the DB stamps it whenever
// the baseline numbers change. Rows read before that migration has run fall back to the year the
// profile was created, which is what the migration backfills.
// =============================================================================

export interface YtdBaseline {
  autoApps: number;
  autoPremium: number;
  fireApps: number;
  firePremium: number;
  lifeApps: number;
  lifePremium: number;
  healthApps: number;
  healthPremium: number;
}

export const EMPTY_YTD_BASELINE: YtdBaseline = {
  autoApps: 0,
  autoPremium: 0,
  fireApps: 0,
  firePremium: 0,
  lifeApps: 0,
  lifePremium: 0,
  healthApps: 0,
  healthPremium: 0,
};

/** Any profiles row (or partial select of one). */
export type BaselineSource = object | null | undefined;

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function baselineYearOf(source: BaselineSource): number | null {
  const member = (source || {}) as Record<string, unknown>;
  const explicit = Number(member.starting_ytd_year);
  if (member.starting_ytd_year != null && Number.isInteger(explicit)) return explicit;
  if (typeof member.created_at === "string" && member.created_at) {
    const created = new Date(member.created_at);
    if (!Number.isNaN(created.getTime())) return created.getFullYear();
  }
  return null;
}

/** The member's baseline if it belongs to `year`, otherwise all zeros. */
export function memberYtdBaseline(source: BaselineSource, year: number): YtdBaseline {
  if (!source || baselineYearOf(source) !== year) return { ...EMPTY_YTD_BASELINE };
  const member = source as Record<string, unknown>;
  return {
    autoApps: num(member.starting_ytd_auto_apps),
    autoPremium: num(member.starting_ytd_auto_premium),
    fireApps: num(member.starting_ytd_fire_apps),
    firePremium: num(member.starting_ytd_fire_premium),
    lifeApps: num(member.starting_ytd_life_apps),
    lifePremium: num(member.starting_ytd_life_premium),
    healthApps: num(member.starting_ytd_health_apps),
    healthPremium: num(member.starting_ytd_health_premium),
  };
}

export function sumYtdBaselines(members: readonly BaselineSource[] | null | undefined, year: number): YtdBaseline {
  return (members || []).reduce<YtdBaseline>((acc, m) => {
    const b = memberYtdBaseline(m, year);
    return {
      autoApps: acc.autoApps + b.autoApps,
      autoPremium: acc.autoPremium + b.autoPremium,
      fireApps: acc.fireApps + b.fireApps,
      firePremium: acc.firePremium + b.firePremium,
      lifeApps: acc.lifeApps + b.lifeApps,
      lifePremium: acc.lifePremium + b.lifePremium,
      healthApps: acc.healthApps + b.healthApps,
      healthPremium: acc.healthPremium + b.healthPremium,
    };
  }, { ...EMPTY_YTD_BASELINE });
}
