"use client";

import React from "react";
import { PhoneIncoming, FileText, ShieldCheck, RefreshCw, Users } from "lucide-react";
import { CONVO_GUIDANCE, CONVO_LABEL } from "../../utils/funnelCopy";

export interface QuickActionsBarProps {
  // Service reps log "Complex Res." / "Cross-Sells" instead of "Quote" /
  // "Bound" — same distinction the full desktop Scoreboard tiles make (see
  // DashboardTab.tsx's `isService` branches on its Quote/Bound tiles) — so
  // this dock stays wired to the exact same activity types a service rep's
  // full-width dashboard already logs, not a generic "Quote"/"Bound" that
  // would silently mislabel their pipeline.
  isService: boolean;
  onLogInboundCall: () => void;
  // Outbound touches are split into Call vs. Text (both count toward Total Touches).
  onLogOutboundCall: () => void;
  onLogOutboundText: () => void;
  // A successful connection (two-way conversation / answered call / replied text) - its own funnel
  // stage between Touches and Quotes, not a Touch.
  onLogContact: () => void;
  onOpenQuoteModal: () => void;
  onOpenBoundModal: () => void;
  // True only for the dedicated /logger pop-out window (see app/logger/page.tsx), which is
  // nothing BUT this grid inside a tiny, purpose-sized browser window. The default
  // `fixed bottom-4 inset-x-3` dock positioning exists to float this bar over OTHER dashboard
  // content on a narrow-but-tall browser window - there's no other content in the pop-out to float
  // over, so that same fixed positioning would just leave dead space above a card stuck to the
  // bottom edge instead of filling the window. Standalone mode renders the identical grid/card,
  // just centered in normal document flow so it actually fills the small popup.
  standalone?: boolean;
}

// Emoji "icons" so the pop-out/dock buttons read as "📞 Call" / "💬 Text" while still fitting
// ActionButton's icon-component slot (size is ignored - the emoji is sized by the font class).
const CallEmoji = () => <span className="text-base leading-none" aria-hidden>📞</span>;
const TextEmoji = () => <span className="text-base leading-none" aria-hidden>💬</span>;
const ContactEmoji = () => <span className="text-base leading-none" aria-hidden>🗣️</span>;

interface ActionButtonProps {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  label: string;
  colorClass: string;
  onClick: () => void;
  title?: string;
}

function ActionButton({ icon: Icon, label, colorClass, onClick, title }: ActionButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="flex flex-col items-center justify-center gap-1 rounded-xl py-2.5 px-1 hover:bg-gray-50 dark:hover:bg-slate-800 active:scale-95 transition-all"
    >
      <div className={`flex h-9 w-9 items-center justify-center rounded-full ${colorClass}`}>
        <Icon size={16} />
      </div>
      <span className="text-[10px] font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide truncate max-w-full">{label}</span>
    </button>
  );
}

// =============================================================================
// "Quick Actions" control pad for the compact/narrow-window view.
// -----------------------------------------------------------------------------
// Replaces the old single floating "outbound touch" FAB (previously inline in
// app/dashboard/page.tsx, `md:hidden fixed bottom-6 right-6`) with all five
// activity-logging actions a rep normally reaches via the full-width
// Scoreboard tiles (see DashboardTab.tsx's Calls/Quote/Bound tiles), so
// someone who's docked the window to the side of their screen (this app's
// stated use case for the responsive work in DashboardMetrics.tsx) can still
// log activity without ever needing to widen it back out.
//
// `lg:hidden` matches DashboardMetrics.tsx's own breakpoint choice for the
// same underlying reason: the dashboard shell's sidebar becomes a fixed
// 288px column at `md` (see app/dashboard/layout.tsx), so waiting for `lg`
// here keeps this dock (and the full-width tiles it duplicates) from ever
// being on-screen at the same time in a way that would double up controls.
// =============================================================================
export default function QuickActionsBar({
  isService,
  onLogInboundCall,
  onLogOutboundCall,
  onLogOutboundText,
  onLogContact,
  onOpenQuoteModal,
  onOpenBoundModal,
  standalone = false,
}: QuickActionsBarProps) {
  const grid = (
    <div className={`grid grid-cols-6 gap-1 rounded-2xl border border-gray-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900 backdrop-blur-md p-1.5 shadow-[0_8px_30px_rgb(0,0,0,0.18)] ${standalone ? "w-full" : "mx-auto max-w-md"}`}>
      <ActionButton icon={PhoneIncoming} label="Inbound" colorClass="bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" onClick={onLogInboundCall} />
      <ActionButton icon={CallEmoji} label="Call" colorClass="bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400" onClick={onLogOutboundCall} />
      <ActionButton icon={TextEmoji} label="Text" colorClass="bg-indigo-50 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-400" onClick={onLogOutboundText} />
      {/* Solid emerald "win" button - visually distinct from the pastel outbound Call/Text touches. */}
      <ActionButton icon={ContactEmoji} label={CONVO_LABEL} title={CONVO_GUIDANCE} colorClass="bg-gradient-to-br from-emerald-500 to-teal-500 text-white shadow-sm ring-2 ring-emerald-200 dark:ring-emerald-500/30" onClick={onLogContact} />
      <ActionButton
        icon={isService ? RefreshCw : FileText}
        label={isService ? "Complex Res" : "Quote"}
        colorClass="bg-purple-50 dark:bg-purple-500/10 text-purple-600 dark:text-purple-400"
        onClick={onOpenQuoteModal}
      />
      <ActionButton
        icon={isService ? Users : ShieldCheck}
        label={isService ? "Cross-Sell" : "Bound"}
        colorClass="bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
        onClick={onOpenBoundModal}
      />
    </div>
  );

  if (standalone) return grid;

  return <div className="lg:hidden fixed bottom-4 inset-x-3 z-40">{grid}</div>;
}
