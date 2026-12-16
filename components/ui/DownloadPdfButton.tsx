"use client";

import React, { useState } from "react";
import { FileDown, Loader2 } from "lucide-react";

const BUTTON_CLASS = "inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-bold bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-800 shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500";

// `onExport` should import() utils/executivePdfExport itself, so the exporter and jspdf stay out of
// the tab's initial bundle and only load on click.
export default function DownloadPdfButton({ onExport, disabled = false, title = "Download a 1-page landscape PDF of this report", label = "Download PDF" }: {
  onExport: () => Promise<unknown>;
  /** True while the report's data is still loading. */
  disabled?: boolean;
  title?: string;
  label?: string;
}) {
  const [exporting, setExporting] = useState(false);
  const [failed, setFailed] = useState(false);

  const run = async () => {
    if (exporting || disabled) return;
    setExporting(true);
    setFailed(false);
    try {
      // Let the browser paint "Exporting..." first: once jspdf is cached, rendering runs synchronously.
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      await onExport();
    } catch (err) {
      console.error("PDF export failed", err);
      setFailed(true);
    } finally {
      setExporting(false);
    }
  };

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={run}
        disabled={exporting || disabled}
        aria-busy={exporting}
        title={disabled ? "Loading report data..." : title}
        className={`${BUTTON_CLASS} disabled:opacity-60 disabled:cursor-wait`}
      >
        {exporting ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <FileDown size={16} aria-hidden />}
        {exporting ? "Exporting..." : label}
      </button>
      {failed && (
        <span role="alert" className="text-xs font-semibold text-red-700 dark:text-red-300">
          Export failed - try again.
        </span>
      )}
    </span>
  );
}
