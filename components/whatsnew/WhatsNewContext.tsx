"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter } from "next/navigation";
import { supabase } from "../../utils/supabase";
import { isPublicDemoMode, subscribePublicDemoMode } from "../../utils/publicDemoMode";
import { requestSettingsSection } from "../../utils/settingsDeepLink";
import { useDashboardTab, type DashboardTabId } from "../dashboard/DashboardShellContext";
import {
  PLATFORM_UPDATE_COLUMNS,
  loadDemoReads,
  pendingSpotlights,
  resolveCtaTarget,
  saveDemoReads,
  shouldShowSpotlight,
  sortUpdates,
  unreadCount,
  withRead,
  type PlatformUpdate,
  type PlatformUpdateReadMap,
} from "../../utils/platformUpdates";
import SpotlightPingModal from "./SpotlightPingModal";

export interface WhatsNewContextValue {
  enabled: boolean;
  isStaff: boolean;
  demo: boolean;
  loaded: boolean;
  updates: PlatformUpdate[];
  reads: PlatformUpdateReadMap;
  unread: number;
  refresh: () => Promise<void>;
  markRead: (ids: string[]) => void;
  toggleHelpful: (id: string) => void;
  canOpenCta: (update: Pick<PlatformUpdate, "cta_target">) => boolean;
  openCta: (update: Pick<PlatformUpdate, "cta_target">) => void;
  previewSpotlight: (updates: PlatformUpdate[]) => void;
}

const WhatsNewContext = createContext<WhatsNewContextValue | null>(null);

/** Null outside the dashboard shell (or before shell data resolves). */
export function useWhatsNew(): WhatsNewContextValue | null {
  return useContext(WhatsNewContext);
}

function sessionStore(): Storage | null {
  return typeof window === "undefined" ? null : window.sessionStorage;
}

export function WhatsNewProvider({
  enabled,
  isStaff,
  demoUser,
  userId,
  canOpenTab,
  children,
}: {
  enabled: boolean;
  isStaff: boolean;
  demoUser: boolean;
  userId: string | null;
  canOpenTab: (tab: DashboardTabId) => boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { setActiveTab } = useDashboardTab();
  const demoMode = useSyncExternalStore(subscribePublicDemoMode, isPublicDemoMode, () => false);
  const demo = demoUser || demoMode;

  const [updates, setUpdates] = useState<PlatformUpdate[]>([]);
  const [reads, setReads] = useState<PlatformUpdateReadMap>({});
  const [loaded, setLoaded] = useState(false);
  const [preview, setPreview] = useState<PlatformUpdate[] | null>(null);
  const [spotlightClosed, setSpotlightClosed] = useState(false);

  const refresh = useCallback(async () => {
    if (!enabled || !userId) {
      setUpdates([]);
      setReads({});
      setLoaded(false);
      return;
    }
    const { data, error } = await supabase.from("platform_updates").select(PLATFORM_UPDATE_COLUMNS);
    if (error) {
      console.error("[WhatsNew] platform_updates read failed", error);
      return;
    }
    let readMap: PlatformUpdateReadMap = {};
    if (demo) {
      readMap = loadDemoReads(sessionStore());
    } else {
      const { data: readRows, error: readError } = await supabase
        .from("platform_update_reads")
        .select("update_id, read_at, dismissed_spotlight_at, is_helpful")
        .eq("user_id", userId);
      if (readError) console.error("[WhatsNew] platform_update_reads read failed", readError);
      for (const r of readRows ?? []) readMap[r.update_id] = r;
    }
    setUpdates(sortUpdates((data ?? []) as PlatformUpdate[]));
    setReads(readMap);
    setLoaded(true);
  }, [enabled, userId, demo]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const applyReads = useCallback(
    (next: PlatformUpdateReadMap) => {
      setReads(next);
      if (demo) saveDemoReads(sessionStore(), next);
    },
    [demo]
  );

  const markRead = useCallback(
    (ids: string[]) => {
      const fresh = ids.filter((id) => !reads[id] && updates.some((u) => u.id === id && u.status === "published"));
      if (fresh.length === 0) return;
      applyReads(withRead(reads, fresh, new Date().toISOString()));
      if (demo) return;
      supabase.rpc("mark_platform_updates_read", { p_update_ids: fresh }).then(({ error }) => {
        if (error) console.error("[WhatsNew] mark read failed", error);
      });
    },
    [reads, updates, demo, applyReads]
  );

  const toggleHelpful = useCallback(
    (id: string) => {
      const target = updates.find((u) => u.id === id);
      if (!target || target.status !== "published") return;
      const next = !reads[id]?.is_helpful;
      applyReads(withRead(reads, [id], new Date().toISOString(), { is_helpful: next }));
      setUpdates((list) => list.map((u) => (u.id === id ? { ...u, helpful_count: Math.max(0, u.helpful_count + (next ? 1 : -1)) } : u)));
      if (demo) return;
      supabase.rpc("set_platform_update_helpful", { p_update_id: id, p_helpful: next }).then(({ data, error }) => {
        if (error) {
          console.error("[WhatsNew] helpful toggle failed", error);
          void refresh();
          return;
        }
        if (typeof data === "number") setUpdates((list) => list.map((u) => (u.id === id ? { ...u, helpful_count: data } : u)));
      });
    },
    [updates, reads, demo, applyReads, refresh]
  );

  const canOpenCta = useCallback(
    (update: Pick<PlatformUpdate, "cta_target">) => {
      const target = resolveCtaTarget(update.cta_target);
      return !!target && canOpenTab(target.tab);
    },
    [canOpenTab]
  );

  const openCta = useCallback(
    (update: Pick<PlatformUpdate, "cta_target">) => {
      const target = resolveCtaTarget(update.cta_target);
      if (!target || !canOpenTab(target.tab)) return;
      if (target.settingsSection) requestSettingsSection(target.settingsSection);
      setActiveTab(target.tab);
      if (pathname !== "/dashboard") router.push("/dashboard");
    },
    [canOpenTab, setActiveTab, pathname, router]
  );

  const pending = useMemo(() => pendingSpotlights(updates, reads), [updates, reads]);
  const showSpotlight =
    !spotlightClosed && loaded && pathname === "/dashboard" && shouldShowSpotlight({ eligible: enabled, demo, pending: pending.length });

  const dismissSpotlight = useCallback(() => {
    const ids = pending.map((u) => u.id);
    setSpotlightClosed(true);
    if (ids.length === 0 || demo) return;
    const now = new Date().toISOString();
    applyReads(withRead(reads, ids, now, { dismissed_spotlight_at: now }));
    supabase.rpc("dismiss_platform_update_spotlights", { p_update_ids: ids }).then(({ error }) => {
      if (error) console.error("[WhatsNew] spotlight dismiss failed", error);
    });
  }, [pending, demo, reads, applyReads]);

  const value = useMemo<WhatsNewContextValue>(
    () => ({
      enabled,
      isStaff,
      demo,
      loaded,
      updates,
      reads,
      unread: enabled ? unreadCount(updates, reads) : 0,
      refresh,
      markRead,
      toggleHelpful,
      canOpenCta,
      openCta,
      previewSpotlight: (list) => setPreview(list),
    }),
    [enabled, isStaff, demo, loaded, updates, reads, refresh, markRead, toggleHelpful, canOpenCta, openCta]
  );

  return (
    <WhatsNewContext.Provider value={value}>
      {children}
      {preview ? (
        <SpotlightPingModal
          updates={preview}
          preview
          canOpenCta={canOpenCta}
          onCta={() => setPreview(null)}
          onClose={() => setPreview(null)}
        />
      ) : showSpotlight ? (
        <SpotlightPingModal
          updates={pending}
          canOpenCta={canOpenCta}
          onCta={(u) => {
            dismissSpotlight();
            openCta(u);
          }}
          onClose={dismissSpotlight}
        />
      ) : null}
    </WhatsNewContext.Provider>
  );
}
