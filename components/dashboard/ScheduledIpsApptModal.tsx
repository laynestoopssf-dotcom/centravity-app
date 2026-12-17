"use client";

import React, { useState } from "react";
import { CalendarCheck, X } from "lucide-react";
import CreditToSelect from "./CreditToSelect";
import { memberName, type PeerMember } from "../../utils/peerLogging";
import { isPublicDemoMode, notifyDemoBlocked, DEMO_READ_ONLY_CODE } from "../../utils/publicDemoMode";
import { localDateKey, normalizeProspectName, resolveApptLocation, PROSPECT_NAME_MAX } from "../../utils/ipsAppointments";
import { createIpsAppointment } from "../../utils/ipsAppointmentsApi";

// Team Scoreboard "Scheduled IPS Appt" hot button (rendered only while the agency has IPS enabled).
// One public.ips_appointments row per save: credited to the signed-in user, or - for owners/managers
// only (canManageAgencyRows) - a teammate picked here, filed under the Scoreboard's active location.

const controlCls =
  "w-full p-2.5 bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 rounded-lg outline-none text-sm font-semibold text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500";

interface Props {
  isOpen: boolean;
  profile: PeerMember & { agency_id: string };
  /** Teammates an owner/manager may credit (self included); empty = always the signed-in user. */
  creditOptions: PeerMember[];
  activeOfficeId?: string | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

export default function ScheduledIpsApptModal({ isOpen, profile, creditOptions, activeOfficeId, onClose, onSuccess, onError }: Props) {
  const [prospectName, setProspectName] = useState("");
  const [appointmentDate, setAppointmentDate] = useState(() => localDateKey(new Date()));
  const [creditToId, setCreditToId] = useState(profile?.id || "");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [touched, setTouched] = useState(false);

  const showCreditTo = creditOptions.length > 1;

  if (!isOpen) return null;

  const trimmed = normalizeProspectName(prospectName);
  const nameMissing = touched && !trimmed;
  const creditUserId = showCreditTo && creditToId ? creditToId : profile.id;
  const creditMember = creditOptions.find((m) => m.id === creditUserId) || profile;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (isSubmitting || !trimmed || !appointmentDate) return;
    if (isPublicDemoMode()) {
      notifyDemoBlocked();
      return;
    }
    setIsSubmitting(true);
    try {
      await createIpsAppointment({
        agencyId: profile.agency_id,
        producerId: creditUserId,
        createdBy: profile.id,
        locationId: resolveApptLocation(activeOfficeId, creditMember),
        prospectName: trimmed,
        appointmentDate,
      });
      const forWhom = creditUserId !== profile.id ? ` for ${memberName(creditMember)}` : "";
      onSuccess(`IPS appointment with ${trimmed} scheduled${forWhom}!`);
    } catch (err) {
      const e = err as { code?: string; message?: string } | null;
      if (e?.code === DEMO_READ_ONLY_CODE) return;
      console.error("[ScheduledIpsApptModal] insert failed:", err);
      onError(`Couldn't save the appointment: ${e?.message || "unknown error"}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50" role="dialog" aria-modal="true" aria-labelledby="ipsApptTitle">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-sm w-full p-6 animate-in zoom-in-95 duration-200">
        <div className="flex items-start justify-between mb-1">
          <h2 id="ipsApptTitle" className="text-xl font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
            <CalendarCheck className="text-indigo-600 dark:text-indigo-400" size={22} /> Scheduled IPS Appt
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 -mt-1 -mr-1"><X size={18} /></button>
        </div>
        <p className="text-sm text-gray-500 dark:text-slate-400 mb-6">Log an investment &amp; securities appointment you booked.</p>

        <form onSubmit={submit} className="space-y-4" noValidate>
          {showCreditTo && <CreditToSelect id="ipsApptCreditTo" members={creditOptions} selfId={profile.id} value={creditUserId} onChange={setCreditToId} disabled={isSubmitting} />}
          <div>
            <label htmlFor="ipsApptProspect" className="block text-sm font-semibold text-gray-700 dark:text-slate-300 mb-1">Prospect Name</label>
            <input
              id="ipsApptProspect"
              type="text"
              required
              maxLength={PROSPECT_NAME_MAX}
              placeholder="e.g. Jamie Rivera"
              value={prospectName}
              onChange={(e) => setProspectName(e.target.value)}
              onBlur={() => setTouched(true)}
              aria-invalid={nameMissing}
              aria-describedby={nameMissing ? "ipsApptProspectError" : undefined}
              className={controlCls}
              autoFocus
            />
            {nameMissing && <p id="ipsApptProspectError" className="mt-1 text-xs font-semibold text-red-600 dark:text-red-400">Enter the prospect&apos;s name.</p>}
          </div>
          <div>
            <label htmlFor="ipsApptDate" className="block text-sm font-semibold text-gray-700 dark:text-slate-300 mb-1">Appointment Date</label>
            <input
              id="ipsApptDate"
              type="date"
              required
              value={appointmentDate}
              onChange={(e) => setAppointmentDate(e.target.value)}
              className={controlCls}
            />
          </div>

          <div className="flex gap-3 mt-6 pt-4 border-t border-gray-100 dark:border-slate-800">
            <button type="button" onClick={onClose} disabled={isSubmitting} className="flex-1 py-3 px-4 bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-300 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed">Cancel</button>
            <button type="submit" disabled={isSubmitting || !trimmed || !appointmentDate} className="flex-1 py-3 px-4 text-white font-bold rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed bg-indigo-600 hover:bg-indigo-700">{isSubmitting ? "Saving..." : "Save Appt"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
