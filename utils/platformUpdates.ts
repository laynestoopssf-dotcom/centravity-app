// What's New bulletin board: types and pure helpers shared by the sidebar pill, the board,
// the staff composer and the Spotlight login modal. Access itself is enforced by RLS
// (supabase/migrations/20261218020000_platform_updates_whats_new.sql); these helpers only decide
// what to render.
import type { DashboardTabId } from "../components/dashboard/DashboardShellContext";

export type PlatformUpdateCategory = "new_feature" | "workflow_upgrade" | "reporting_email" | "announcement";
export type PlatformUpdateDelivery = "quiet_badge" | "spotlight_ping";
export type PlatformUpdateStatus = "draft" | "published";

export interface PlatformUpdate {
  id: string;
  title: string;
  summary_bullets: string[];
  category: PlatformUpdateCategory;
  delivery_mode: PlatformUpdateDelivery;
  status: PlatformUpdateStatus;
  is_pinned: boolean;
  cta_label: string | null;
  cta_target: string | null;
  helpful_count: number;
  published_at: string | null;
  created_at: string;
}

export interface PlatformUpdateRead {
  update_id: string;
  read_at: string;
  dismissed_spotlight_at: string | null;
  is_helpful: boolean;
}

export type PlatformUpdateReadMap = Record<string, PlatformUpdateRead>;

export const PLATFORM_UPDATE_COLUMNS =
  "id, title, summary_bullets, category, delivery_mode, status, is_pinned, cta_label, cta_target, helpful_count, published_at, created_at";

export const WHATS_NEW_ROLES = ["owner", "admin", "manager"] as const;

/** Sidebar / tab gate. Mirrors public.user_can_read_platform_updates(): literal leadership roles or Centravity staff. */
export function canViewWhatsNew(role: string | null | undefined, isStaff: boolean): boolean {
  return isStaff || (WHATS_NEW_ROLES as readonly string[]).includes(role ?? "");
}

export const CATEGORY_FILTERS: { id: "all" | PlatformUpdateCategory; label: string }[] = [
  { id: "all", label: "All Updates" },
  { id: "new_feature", label: "New Feature" },
  { id: "workflow_upgrade", label: "Workflow Upgrade" },
  { id: "reporting_email", label: "Reporting & Email" },
  { id: "announcement", label: "Announcement" },
];

export function categoryLabel(category: PlatformUpdateCategory): string {
  return CATEGORY_FILTERS.find((c) => c.id === category)?.label ?? "Update";
}

export interface CtaTargetOption {
  value: string;
  label: string;
  tab: DashboardTabId;
  settingsSection?: string;
}

export const CTA_TARGETS: CtaTargetOption[] = [
  { value: "tab:gameplan", label: "My Gameplan", tab: "gameplan" },
  { value: "tab:agent", label: "Agent Dashboard", tab: "agent" },
  { value: "tab:dashboard", label: "Team Scoreboard", tab: "dashboard" },
  { value: "tab:commission", label: "Team Commissions", tab: "commission" },
  { value: "tab:weekly", label: "Weekly Rank", tab: "weekly" },
  { value: "tab:agency", label: "Agency MTD", tab: "agency" },
  { value: "tab:ips", label: "IPS Production", tab: "ips" },
  { value: "tab:life", label: "Life & Health", tab: "life" },
  { value: "tab:ledger", label: "Data Ledger", tab: "ledger" },
  { value: "tab:reports", label: "Reports", tab: "reports" },
  { value: "tab:coaching", label: "Coaching", tab: "coaching" },
  { value: "tab:training", label: "Training Videos", tab: "training" },
  { value: "settings:agency", label: "Settings: Agency", tab: "settings", settingsSection: "agency" },
  { value: "settings:team", label: "Settings: Team", tab: "settings", settingsSection: "team" },
  { value: "settings:roles", label: "Settings: Roles & Permissions", tab: "settings", settingsSection: "roles" },
  { value: "settings:annual_plan", label: "Settings: Annual Plan", tab: "settings", settingsSection: "annual_plan" },
];

export function resolveCtaTarget(target: string | null | undefined): CtaTargetOption | null {
  if (!target) return null;
  return CTA_TARGETS.find((t) => t.value === target) ?? null;
}

/** Published-first feed order: pinned, then newest publish (drafts sort by creation). */
export function sortUpdates(updates: readonly PlatformUpdate[]): PlatformUpdate[] {
  const stamp = (u: PlatformUpdate) => Date.parse(u.published_at ?? u.created_at) || 0;
  return [...updates].sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned) || stamp(b) - stamp(a));
}

export function filterUpdates(updates: readonly PlatformUpdate[], filter: "all" | PlatformUpdateCategory): PlatformUpdate[] {
  return filter === "all" ? [...updates] : updates.filter((u) => u.category === filter);
}

export function isUnread(update: PlatformUpdate, reads: PlatformUpdateReadMap): boolean {
  return update.status === "published" && !reads[update.id];
}

export function unreadCount(updates: readonly PlatformUpdate[], reads: PlatformUpdateReadMap): number {
  return updates.filter((u) => isUnread(u, reads)).length;
}

/** Posts the login modal should show: published Spotlight Pings this reader hasn't dismissed. */
export function pendingSpotlights(updates: readonly PlatformUpdate[], reads: PlatformUpdateReadMap): PlatformUpdate[] {
  return sortUpdates(
    updates.filter((u) => u.status === "published" && u.delivery_mode === "spotlight_ping" && !reads[u.id]?.dismissed_spotlight_at)
  );
}

/** The modal never shows on the public demo (nothing could persist the dismissal) or for non-leadership. */
export function shouldShowSpotlight(args: { eligible: boolean; demo: boolean; pending: number }): boolean {
  return args.eligible && !args.demo && args.pending > 0;
}

export interface PlatformUpdateDraft {
  title: string;
  summary_bullets: string[];
  category: PlatformUpdateCategory;
  delivery_mode: PlatformUpdateDelivery;
  status: PlatformUpdateStatus;
  is_pinned: boolean;
  cta_label: string;
  cta_target: string;
}

export const EMPTY_DRAFT: PlatformUpdateDraft = {
  title: "",
  summary_bullets: ["", ""],
  category: "new_feature",
  delivery_mode: "quiet_badge",
  status: "draft",
  is_pinned: false,
  cta_label: "",
  cta_target: "",
};

export function draftFromUpdate(u: PlatformUpdate): PlatformUpdateDraft {
  return {
    title: u.title,
    summary_bullets: [...u.summary_bullets],
    category: u.category,
    delivery_mode: u.delivery_mode,
    status: u.status,
    is_pinned: u.is_pinned,
    cta_label: u.cta_label ?? "",
    cta_target: u.cta_target ?? "",
  };
}

/** Same rules as the table's CHECK constraints, so the composer can explain a rejection before saving. */
export function validateDraft(d: PlatformUpdateDraft): string | null {
  const title = d.title.trim();
  if (!title) return "Add a title.";
  if (title.length > 120) return "Keep the title under 120 characters.";
  const bullets = d.summary_bullets.map((b) => b.trim()).filter(Boolean);
  if (bullets.length < 2 || bullets.length > 4) return "Use 2 to 4 summary bullets.";
  if (bullets.some((b) => b.length > 200)) return "Keep each bullet under 200 characters.";
  const label = d.cta_label.trim();
  if (Boolean(label) !== Boolean(d.cta_target)) return "A button needs both a label and a destination.";
  if (label.length > 40) return "Keep the button label under 40 characters.";
  if (d.cta_target && !resolveCtaTarget(d.cta_target)) return "Pick a destination from the list.";
  return null;
}

export function draftToRow(d: PlatformUpdateDraft) {
  const label = d.cta_label.trim();
  return {
    title: d.title.trim(),
    summary_bullets: d.summary_bullets.map((b) => b.trim()).filter(Boolean),
    category: d.category,
    delivery_mode: d.delivery_mode,
    status: d.status,
    is_pinned: d.is_pinned,
    cta_label: label && d.cta_target ? label : null,
    cta_target: label && d.cta_target ? d.cta_target : null,
  };
}

/** Unsaved composer state rendered as a post (Preview Login Modal). */
export function draftPreview(d: PlatformUpdateDraft): PlatformUpdate {
  const row = draftToRow(d);
  const now = new Date().toISOString();
  return { id: "preview", ...row, title: row.title || "Untitled update", helpful_count: 0, published_at: now, created_at: now };
}

// Public demo: read state lives in this tab's sessionStorage only (0 DB writes).
export const DEMO_READS_KEY = "centravity:whats-new-demo-reads";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function loadDemoReads(storage: StorageLike | null | undefined): PlatformUpdateReadMap {
  try {
    const parsed = JSON.parse(storage?.getItem(DEMO_READS_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as PlatformUpdateReadMap) : {};
  } catch {
    return {};
  }
}

export function saveDemoReads(storage: StorageLike | null | undefined, reads: PlatformUpdateReadMap): void {
  try {
    storage?.setItem(DEMO_READS_KEY, JSON.stringify(reads));
  } catch {
    // Storage full or blocked: demo read state just won't survive a reload.
  }
}

export function withRead(reads: PlatformUpdateReadMap, ids: readonly string[], now: string, patch: Partial<PlatformUpdateRead> = {}): PlatformUpdateReadMap {
  const next = { ...reads };
  for (const id of ids) {
    const prev = next[id];
    next[id] = {
      update_id: id,
      read_at: prev?.read_at ?? now,
      dismissed_spotlight_at: prev?.dismissed_spotlight_at ?? null,
      is_helpful: prev?.is_helpful ?? false,
      ...patch,
    };
  }
  return next;
}
