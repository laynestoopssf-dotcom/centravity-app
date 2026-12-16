"use client";

import React from "react";
import { Phone, MessageSquare, Mail, MoreHorizontal } from "lucide-react";
import { CONTACT_METHODS, CONTACT_METHOD_LABELS, type ContactMethod } from "../../utils/contactMethod";
import InfoTooltip from "./InfoTooltip";

const ICONS: Record<ContactMethod, React.ComponentType<{ size?: number; className?: string }>> = {
  phone: Phone,
  text: MessageSquare,
  email: Mail,
  other: MoreHorizontal,
};

interface ContactMethodPillsProps {
  value: ContactMethod | null;
  onChange: (next: ContactMethod | null) => void;
  disabled?: boolean;
  /** Shown under the pills, e.g. "Carried over from the quote - tap to change". */
  hint?: string | null;
  label?: string;
  className?: string;
  /** Icon-only pills for tight inline rows (Pipeline quote -> bound). */
  inline?: boolean;
}

/** Optional Phone / Text / Email / Other picker (policies.contact_method). Tapping the active pill clears it. */
export default function ContactMethodPills({ value, onChange, disabled, hint, label = "Contact Method", className = "", inline = false }: ContactMethodPillsProps) {
  if (inline) {
    return (
      <div role="radiogroup" aria-label={`${label} (optional)`} className={`inline-flex items-center gap-1 ${className}`}>
        {CONTACT_METHODS.map((method) => {
          const selected = value === method;
          const Icon = ICONS[method];
          return (
            <button
              key={method}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={CONTACT_METHOD_LABELS[method]}
              title={`${CONTACT_METHOD_LABELS[method]}${hint && selected ? ` - ${hint}` : ""}`}
              disabled={disabled}
              onClick={() => onChange(selected ? null : method)}
              className={`p-1.5 rounded-full border transition-colors disabled:opacity-50 ${
                selected
                  ? "bg-purple-600 border-purple-600 text-white hover:bg-purple-700 dark:bg-purple-600 dark:border-purple-500 dark:text-white dark:hover:bg-purple-700"
                  : "bg-white border-gray-300 text-gray-600 hover:bg-gray-50 dark:bg-slate-800 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700"
              }`}
            >
              <Icon size={12} />
            </button>
          );
        })}
      </div>
    );
  }
  return (
    <div className={className}>
      <div className="flex items-center gap-1 text-xs font-bold text-gray-500 dark:text-slate-300 mb-2 uppercase tracking-wider">
        {label} <span className="normal-case font-semibold text-gray-400 dark:text-slate-400 tracking-normal">(optional)</span>
        <InfoTooltip text="How you worked this client for the quote or bind. Reports shows quotes, binds and close rate by method." />
      </div>
      <div role="radiogroup" aria-label={label} className="grid grid-cols-4 gap-1.5">
        {CONTACT_METHODS.map((method) => {
          const selected = value === method;
          const Icon = ICONS[method];
          return (
            <button
              key={method}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(selected ? null : method)}
              className={`flex items-center justify-center gap-1 py-1.5 px-1 rounded-full border text-[11px] font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                selected
                  ? "bg-purple-600 border-purple-600 text-white hover:bg-purple-700 dark:bg-purple-600 dark:border-purple-500 dark:text-white dark:hover:bg-purple-700"
                  : "bg-white border-gray-300 text-gray-700 hover:bg-gray-50 dark:bg-slate-800 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"
              }`}
            >
              <Icon size={12} className="shrink-0" />
              {CONTACT_METHOD_LABELS[method]}
            </button>
          );
        })}
      </div>
      {hint && <p className="text-[11px] font-semibold text-purple-700 dark:text-purple-300 mt-1.5">{hint}</p>}
    </div>
  );
}
