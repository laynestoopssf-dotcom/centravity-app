// One-shot "open Settings on this section" hand-off. SettingsTab only reads its initial section once,
// as its own useState initializer (see its `initialSection` prop comment), and it is only MOUNTED while
// the Settings tab is active - so a caller outside it (e.g. the Annual Plan banner in the dashboard
// shell) records the wanted section here, switches to the Settings tab, and SettingsTab consumes it on
// mount. Module-level on purpose: no provider/prop drilling through app/dashboard/page.tsx.
let pendingSection: string | null = null;

export const SETTINGS_SECTION_EVENT = "centravity:settings-section";

export function requestSettingsSection(section: string): void {
  pendingSection = section;
  // If SettingsTab is ALREADY mounted (user is on the Settings tab) it won't re-read its initial state,
  // so it also listens for this event and consumes the request itself.
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SETTINGS_SECTION_EVENT));
}

/** Reads the requested section WITHOUT clearing it - safe inside a React state initializer, which StrictMode may run twice. */
export function peekSettingsSection(): string | null {
  return pendingSection;
}

/** Returns and clears the requested section (null when nothing was requested). */
export function consumeSettingsSection(): string | null {
  const s = pendingSection;
  pendingSection = null;
  return s;
}

// Optional "open the Annual Plan editor on THIS year" hint that rides along with the section request (the
// reminder banner knows which year it is nagging about; the editor's own Nov/Dec default would otherwise
// open on next year). Read once by the editor on mount.
let pendingAnnualPlanYear: number | null = null;

export function requestAnnualPlanYear(year: number): void {
  pendingAnnualPlanYear = year;
}

/** Non-clearing read - safe in a React state initializer (StrictMode may run it twice). */
export function peekAnnualPlanYear(): number | null {
  return pendingAnnualPlanYear;
}

/** Returns and clears the requested year (null when nothing was requested). */
export function consumeAnnualPlanYear(): number | null {
  const y = pendingAnnualPlanYear;
  pendingAnnualPlanYear = null;
  return y;
}
