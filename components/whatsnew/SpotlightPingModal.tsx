"use client";

import React, { useEffect } from "react";
import { ArrowRight, Megaphone, X } from "lucide-react";
import { categoryLabel, type PlatformUpdate } from "../../utils/platformUpdates";

export default function SpotlightPingModal({
  updates,
  preview = false,
  canOpenCta,
  onCta,
  onClose,
}: {
  updates: PlatformUpdate[];
  preview?: boolean;
  canOpenCta: (update: PlatformUpdate) => boolean;
  onCta: (update: PlatformUpdate) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-900/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="spotlightPingTitle">
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-3 border-b border-gray-200 bg-emerald-50 px-6 py-4 dark:border-slate-800 dark:bg-emerald-500/10">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-emerald-600 p-2 text-white">
              <Megaphone size={18} />
            </div>
            <div>
              <h2 id="spotlightPingTitle" className="text-lg font-bold text-gray-900 dark:text-slate-100">
                What&apos;s New in Centravity
              </h2>
              {preview && <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">Preview: nothing is saved</p>}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200">
            <X size={18} />
          </button>
        </div>

        <div className="max-h-[60vh] space-y-4 overflow-y-auto px-6 py-5">
          {updates.map((u) => (
            <article key={u.id} className="rounded-xl border border-gray-200 p-4 dark:border-slate-800">
              <p className="text-[11px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">{categoryLabel(u.category)}</p>
              <h3 className="mt-1 font-bold text-gray-900 dark:text-slate-100">{u.title}</h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-600 dark:text-slate-300">
                {u.summary_bullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
              {u.cta_label && canOpenCta(u) && (
                <button
                  type="button"
                  onClick={() => onCta(u)}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-500"
                >
                  {u.cta_label} <ArrowRight size={14} />
                </button>
              )}
            </article>
          ))}
        </div>

        <div className="flex justify-end border-t border-gray-200 px-6 py-4 dark:border-slate-800">
          <button type="button" onClick={onClose} className="rounded-xl bg-gray-900 px-5 py-2 text-sm font-bold text-white hover:bg-gray-800 dark:bg-emerald-600 dark:hover:bg-emerald-500">
            Got It
          </button>
        </div>
      </div>
    </div>
  );
}
