"use client";

import React from "react";
import { UserCheck } from "lucide-react";
import InfoTooltip from "../ui/InfoTooltip";
import { memberName, type PeerMember } from "../../utils/peerLogging";

// "Credit To" picker for peer activity logging (LogActivityModal, PivotModal, the /logger pop-out). Callers only
// render it when canLogForOthers() is true and there's someone besides the actor to pick.
export default function CreditToSelect({
  id,
  members,
  selfId,
  value,
  onChange,
  disabled,
}: {
  id: string;
  members: PeerMember[];
  selfId: string;
  value: string;
  onChange: (memberId: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="p-3 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 rounded-xl mb-4">
      <label htmlFor={id} className="flex items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300 mb-1 uppercase tracking-wider">
        <UserCheck size={13} /> Credit To
        <InfoTooltip text="Who gets credit for this entry. Logging for a teammate puts it on their scoreboard and pipeline, and the Data Ledger shows that you logged it." />
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="w-full p-2 bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-sm font-bold text-gray-900 dark:text-slate-100 disabled:opacity-60"
      >
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            {m.id === selfId ? `Me (${memberName(m)})` : memberName(m)}
            {m.role === "owner" ? " · Owner" : ""}
          </option>
        ))}
      </select>
    </div>
  );
}
