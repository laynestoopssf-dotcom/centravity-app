"use client";

import React from "react";
import { ChevronLeft, ChevronRight, Eye } from "lucide-react";
import ProfileAvatar from "../ui/ProfileAvatar";
import { memberName, type GameplanMember } from "../../utils/gameplanMath";
import { MUTED } from "./gameplanUi";

const NAV_BTN =
  "inline-flex h-9 w-9 items-center justify-center rounded-xl border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-emerald-500";

export default function GameplanSwitcher({
  members,
  subjectId,
  viewerId,
  onChange,
}: {
  members: GameplanMember[];
  subjectId: string | null;
  viewerId: string;
  onChange: (id: string) => void;
}) {
  const idx = members.findIndex((m) => m.id === subjectId);
  const go = (delta: number) => {
    if (members.length === 0) return;
    const next = members[(Math.max(0, idx) + delta + members.length) % members.length];
    onChange(next.id);
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl shadow-sm px-4 py-3 flex flex-wrap items-center gap-3">
      <label htmlFor="gameplan-showing" className="text-xs font-black uppercase tracking-wider text-gray-800 dark:text-slate-200">
        Showing:
      </label>
      <div className="flex items-center gap-2">
        <button type="button" className={NAV_BTN} onClick={() => go(-1)} disabled={members.length < 2} aria-label="Previous producer">
          <ChevronLeft size={16} />
        </button>
        <select
          id="gameplan-showing"
          value={subjectId ?? ""}
          onChange={(e) => onChange(e.target.value)}
          disabled={members.length === 0}
          className="min-w-[12rem] rounded-xl px-3 py-2 text-sm font-bold bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
        >
          {members.length === 0 && <option value="">No producers in this Location</option>}
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {memberName(m)}
              {m.id === viewerId ? " (You)" : m.role !== "producer" ? " (Owner/Manager)" : ""}
            </option>
          ))}
        </select>
        <button type="button" className={NAV_BTN} onClick={() => go(1)} disabled={members.length < 2} aria-label="Next producer">
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="hidden lg:flex items-center gap-1.5" role="group" aria-label="Producers">
        {members.slice(0, 10).map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => onChange(m.id)}
            aria-pressed={m.id === subjectId}
            title={memberName(m)}
            className={`rounded-full p-0.5 transition-shadow focus:outline-none focus:ring-2 focus:ring-emerald-500 ${m.id === subjectId ? "ring-2 ring-emerald-500" : "opacity-70 hover:opacity-100"}`}
          >
            <ProfileAvatar src={m.avatar_url} name={memberName(m)} size="sm" />
          </button>
        ))}
      </div>
      <span className={`ml-auto flex items-center gap-1.5 text-xs font-semibold ${MUTED}`}>
        <Eye size={14} aria-hidden /> See what each producer sees
      </span>
    </div>
  );
}
