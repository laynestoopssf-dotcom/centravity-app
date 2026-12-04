"use client";

import React, { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Printer } from "lucide-react";

// Print / Save-PDF support for report tabs (Weekly Rank, Agency MTD). The tab's root element carries
// `data-print-root`; the @media print block in app/globals.css hides everything outside it (sidebar,
// top header, theme switch, AI chat, toasts), hides controls inside it, unclips scroll containers and
// forces a white page even when the app is in Dark Mode.

export function PrintButton({ label = "Print / Save PDF" }: { label?: string }) {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      data-print-hide
      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-bold bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-800 shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500"
      title="Print this report or save it as a PDF (landscape)"
    >
      <Printer size={16} aria-hidden /> {label}
    </button>
  );
}

const formatPrintedAt = (d: Date) =>
  d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

export function PrintReportHeader({ title, agencyName, location, period }: {
  title: string;
  agencyName?: string | null;
  location: string;
  period: string;
}) {
  const [printedAt, setPrintedAt] = useState(() => new Date());

  // Stamp the time the user actually prints, not when the tab mounted. flushSync so the new
  // timestamp is in the DOM before the browser snapshots the page for the print preview.
  useEffect(() => {
    const stamp = () => flushSync(() => setPrintedAt(new Date()));
    window.addEventListener("beforeprint", stamp);
    return () => window.removeEventListener("beforeprint", stamp);
  }, []);

  return (
    <div className="hidden print:block" data-print-header>
      <p className="text-xl font-black text-gray-900 dark:text-slate-100">{title}</p>
      <p className="text-sm font-semibold text-gray-700 dark:text-slate-300">
        {agencyName || "Agency"} · {location} · {period} · Printed {formatPrintedAt(printedAt)}
      </p>
    </div>
  );
}
