"use client";

import React, { useState } from "react";
import { Eye, Minus, Plus, X } from "lucide-react";
import { supabase } from "../../utils/supabase";
import {
  CATEGORY_FILTERS,
  CTA_TARGETS,
  EMPTY_DRAFT,
  draftFromUpdate,
  draftPreview,
  draftToRow,
  validateDraft,
  type PlatformUpdate,
  type PlatformUpdateCategory,
  type PlatformUpdateDraft,
} from "../../utils/platformUpdates";

const segmentOn = "bg-emerald-600 text-white";
const segmentOff = "bg-white text-gray-600 hover:bg-gray-50 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700";

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div>
      <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-slate-400">{label}</p>
      <div className="inline-flex overflow-hidden rounded-lg border border-gray-300 dark:border-slate-600" role="group" aria-label={label}>
        {options.map((o) => (
          <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)} className={`px-3 py-1.5 text-sm font-semibold ${value === o.id ? segmentOn : segmentOff}`}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function WhatsNewComposer({
  update,
  onClose,
  onSaved,
  onPreview,
}: {
  update: PlatformUpdate | null;
  onClose: () => void;
  onSaved: (message: string) => void | Promise<void>;
  onPreview: (posts: PlatformUpdate[]) => void;
}) {
  const [draft, setDraft] = useState<PlatformUpdateDraft>(() => (update ? draftFromUpdate(update) : { ...EMPTY_DRAFT, summary_bullets: ["", ""] }));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const set = <K extends keyof PlatformUpdateDraft>(key: K, value: PlatformUpdateDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const setBullet = (i: number, value: string) => setDraft((d) => ({ ...d, summary_bullets: d.summary_bullets.map((b, j) => (j === i ? value : b)) }));

  const save = async () => {
    const problem = validateDraft(draft);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    const row = draftToRow(draft);
    const { error: dbError } = update
      ? await supabase.from("platform_updates").update(row).eq("id", update.id)
      : await supabase.from("platform_updates").insert(row);
    setSaving(false);
    if (dbError) {
      setError(dbError.message);
      return;
    }
    await onSaved(update ? "Post updated" : row.status === "published" ? "Post published" : "Draft saved");
  };

  const inputCls = "ui-control w-full rounded-lg px-3 py-2 text-sm";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="whatsNewComposerTitle">
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-gray-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4 dark:border-slate-800">
          <h2 id="whatsNewComposerTitle" className="text-lg font-bold text-gray-900 dark:text-slate-100">
            {update ? "Edit post" : "New post"}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close composer" className="rounded-lg p-1 text-gray-500 hover:bg-gray-100 dark:text-slate-400 dark:hover:bg-slate-800">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-5 px-6 py-5">
          <label className="block">
            <span className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-slate-400">Title</span>
            <input type="text" maxLength={120} value={draft.title} onChange={(e) => set("title", e.target.value)} placeholder="What changed, in a few words" className={inputCls} />
          </label>

          <div>
            <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-slate-400">Summary bullets (2-4)</p>
            <div className="space-y-2">
              {draft.summary_bullets.map((b, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input type="text" maxLength={200} value={b} onChange={(e) => setBullet(i, e.target.value)} placeholder={`Bullet ${i + 1}`} aria-label={`Bullet ${i + 1}`} className={inputCls} />
                  {draft.summary_bullets.length > 2 && (
                    <button
                      type="button"
                      aria-label={`Remove bullet ${i + 1}`}
                      onClick={() => set("summary_bullets", draft.summary_bullets.filter((_, j) => j !== i))}
                      className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 dark:text-slate-400 dark:hover:bg-slate-800"
                    >
                      <Minus size={16} />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {draft.summary_bullets.length < 4 && (
              <button type="button" onClick={() => set("summary_bullets", [...draft.summary_bullets, ""])} className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-emerald-700 hover:text-emerald-800 dark:text-emerald-300 dark:hover:text-emerald-200">
                <Plus size={14} /> Add bullet
              </button>
            )}
          </div>

          <label className="block">
            <span className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-slate-400">Category</span>
            <select value={draft.category} onChange={(e) => set("category", e.target.value as PlatformUpdateCategory)} className={inputCls}>
              {CATEGORY_FILTERS.filter((c) => c.id !== "all").map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-wrap gap-5">
            <Segmented label="Status" value={draft.status} onChange={(v) => set("status", v)} options={[{ id: "draft", label: "Draft" }, { id: "published", label: "Published" }]} />
            <Segmented
              label="Delivery"
              value={draft.delivery_mode}
              onChange={(v) => set("delivery_mode", v)}
              options={[{ id: "quiet_badge", label: "Quiet Badge" }, { id: "spotlight_ping", label: "Spotlight Ping" }]}
            />
            <Segmented label="Pinned" value={draft.is_pinned ? "yes" : "no"} onChange={(v) => set("is_pinned", v === "yes")} options={[{ id: "no", label: "Not pinned" }, { id: "yes", label: "Pinned" }]} />
          </div>
          {draft.delivery_mode === "spotlight_ping" && (
            <p className="rounded-lg border border-purple-200 bg-purple-50 px-3 py-2 text-sm text-purple-700 dark:border-purple-500/30 dark:bg-purple-500/10 dark:text-purple-300">
              Spotlight Ping opens a one-time login modal for every owner, admin and manager once published.
            </p>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-slate-400">Button label (optional)</span>
              <input type="text" maxLength={40} value={draft.cta_label} onChange={(e) => set("cta_label", e.target.value)} placeholder="Open Gameplan" className={inputCls} />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-slate-400">Button destination</span>
              <select value={draft.cta_target} onChange={(e) => set("cta_target", e.target.value)} className={inputCls}>
                <option value="">No button</option>
                {CTA_TARGETS.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {error && (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
              {error}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 px-6 py-4 dark:border-slate-800">
          <button
            type="button"
            onClick={() => onPreview([draftPreview(draft)])}
            className="inline-flex items-center gap-2 rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Eye size={16} /> Preview Login Modal
          </button>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="rounded-xl px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-slate-800">
              Cancel
            </button>
            <button type="button" disabled={saving} onClick={() => void save()} className="rounded-xl bg-emerald-600 px-5 py-2 text-sm font-bold text-white hover:bg-emerald-500 disabled:opacity-60">
              {saving ? "Saving..." : update ? "Save changes" : "Create post"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
