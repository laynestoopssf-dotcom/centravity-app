"use client";

import React, { useMemo, useState } from "react";
import { ArrowRight, CheckCheck, Megaphone, Pencil, Pin, Plus, Radio, ThumbsUp, Trash2 } from "lucide-react";
import { supabase } from "../../utils/supabase";
import {
  CATEGORY_FILTERS,
  categoryLabel,
  filterUpdates,
  isUnread,
  type PlatformUpdate,
  type PlatformUpdateCategory,
} from "../../utils/platformUpdates";
import { useWhatsNew } from "./WhatsNewContext";
import WhatsNewComposer from "./WhatsNewComposer";

type Filter = "all" | PlatformUpdateCategory;

function formatDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export default function WhatsNewTab({ showToast }: { showToast?: (message: string, type?: "success" | "error") => void }) {
  const ctx = useWhatsNew();
  const [filter, setFilter] = useState<Filter>("all");
  const [editing, setEditing] = useState<PlatformUpdate | "new" | null>(null);

  const filtered = useMemo(() => filterUpdates(ctx?.updates ?? [], filter), [ctx?.updates, filter]);
  const highlight = filtered.find((u) => u.is_pinned) ?? null;
  const feed = filtered.filter((u) => u !== highlight);

  if (!ctx?.enabled) {
    return (
      <div className="mx-auto max-w-3xl rounded-2xl border border-gray-200 bg-white p-8 text-center text-gray-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
        What&apos;s New is available to agency owners, admins and managers.
      </div>
    );
  }

  const { isStaff, reads, unread, loaded } = ctx;

  const deletePost = async (u: PlatformUpdate) => {
    if (!window.confirm(`Delete "${u.title}"? Readers' helpful votes go with it.`)) return;
    const { error } = await supabase.from("platform_updates").delete().eq("id", u.id);
    if (error) {
      showToast?.(`Delete failed: ${error.message}`, "error");
      return;
    }
    showToast?.("Post deleted", "success");
    await ctx.refresh();
  };

  const renderCard = (u: PlatformUpdate, pinned: boolean) => {
    const unreadDot = isUnread(u, reads);
    const helpful = reads[u.id]?.is_helpful === true;
    const ctaVisible = !!u.cta_label && ctx.canOpenCta(u);
    return (
      <article
        key={u.id}
        onClick={() => ctx.markRead([u.id])}
        className={
          pinned
            ? "relative rounded-2xl border border-emerald-200 bg-emerald-50 p-6 shadow-sm dark:border-emerald-500/30 dark:bg-emerald-500/10"
            : "relative rounded-2xl border border-gray-200 bg-white p-5 shadow-sm transition-colors hover:border-gray-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700"
        }
      >
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold uppercase tracking-wide">
          {unreadDot && <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" aria-label="Unread" />}
          {pinned && (
            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
              <Pin size={12} /> Pinned
            </span>
          )}
          <span className="rounded-md bg-gray-100 px-2 py-0.5 text-gray-600 dark:bg-slate-800 dark:text-slate-300">{categoryLabel(u.category)}</span>
          {u.status === "draft" && <span className="rounded-md bg-amber-100 px-2 py-0.5 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">Draft</span>}
          {isStaff && u.delivery_mode === "spotlight_ping" && (
            <span className="inline-flex items-center gap-1 rounded-md bg-purple-100 px-2 py-0.5 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300">
              <Radio size={11} /> Spotlight
            </span>
          )}
          <span className="font-semibold normal-case tracking-normal text-gray-500 dark:text-slate-400">{formatDate(u.published_at ?? u.created_at)}</span>
        </div>

        <h3 className={`mt-2 font-bold text-gray-900 dark:text-slate-100 ${pinned ? "text-xl" : "text-base"}`}>{u.title}</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-600 dark:text-slate-300">
          {u.summary_bullets.map((b, i) => (
            <li key={i}>{b}</li>
          ))}
        </ul>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {ctaVisible && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                ctx.markRead([u.id]);
                ctx.openCta(u);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              {u.cta_label} <ArrowRight size={14} />
            </button>
          )}
          {u.status === "published" && (
            <button
              type="button"
              aria-pressed={helpful}
              onClick={(e) => {
                e.stopPropagation();
                ctx.toggleHelpful(u.id);
              }}
              className={
                helpful
                  ? "inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-sm font-semibold text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300"
                  : "inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-semibold text-gray-600 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              }
            >
              <ThumbsUp size={14} /> Helpful{u.helpful_count > 0 ? ` · ${u.helpful_count}` : ""}
            </button>
          )}
          {isStaff && (
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                aria-label={`Edit ${u.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setEditing(u);
                }}
                className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 hover:text-gray-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                <Pencil size={15} />
              </button>
              <button
                type="button"
                aria-label={`Delete ${u.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void deletePost(u);
                }}
                className="rounded-lg p-2 text-gray-500 hover:bg-red-50 hover:text-red-600 dark:text-slate-400 dark:hover:bg-red-500/10 dark:hover:text-red-300"
              >
                <Trash2 size={15} />
              </button>
            </div>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-12 animate-in fade-in duration-300">
      <header className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
        <div>
          <h2 className="flex items-center gap-3 text-3xl font-bold text-gray-900 dark:text-slate-100">
            <Megaphone size={30} className="text-emerald-600 dark:text-emerald-400" /> What&apos;s New
          </h2>
          <p className="mt-1 text-gray-500 dark:text-slate-400">Product updates for agency leadership, one quick skim at a time.</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={unread === 0}
            onClick={() => ctx.markRead(ctx.updates.map((u) => u.id))}
            className="inline-flex items-center gap-2 rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <CheckCheck size={16} /> Mark all as read
          </button>
          {isStaff && (
            <button
              type="button"
              onClick={() => setEditing("new")}
              className="inline-flex items-center gap-2 rounded-xl bg-gray-900 px-4 py-2 text-sm font-bold text-white hover:bg-gray-800 dark:bg-emerald-600 dark:hover:bg-emerald-500"
            >
              <Plus size={16} /> New Post
            </button>
          )}
        </div>
      </header>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter updates by category">
        {CATEGORY_FILTERS.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={filter === c.id}
            onClick={() => setFilter(c.id)}
            className={
              filter === c.id
                ? "rounded-full bg-emerald-600 px-3.5 py-1.5 text-sm font-semibold text-white"
                : "rounded-full border border-gray-200 bg-white px-3.5 py-1.5 text-sm font-semibold text-gray-600 hover:bg-gray-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            }
          >
            {c.label}
          </button>
        ))}
      </div>

      {!loaded ? (
        <div className="h-40 animate-pulse rounded-2xl bg-gray-100 dark:bg-slate-800" />
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-gray-200 bg-white py-12 text-center dark:border-slate-800 dark:bg-slate-900">
          <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100">Nothing here yet</h3>
          <p className="text-gray-500 dark:text-slate-400">New updates in this category will show up here.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {highlight && renderCard(highlight, true)}
          {feed.map((u) => renderCard(u, false))}
        </div>
      )}

      {isStaff && editing && (
        <WhatsNewComposer
          update={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (message) => {
            setEditing(null);
            showToast?.(message, "success");
            await ctx.refresh();
          }}
          onPreview={(posts) => ctx.previewSpotlight(posts)}
        />
      )}
    </div>
  );
}
