"use client";

import { useState, useEffect } from "react";
import type { ActiveSession } from "@/modules/ps-park/types";
import { AddItemsButton } from "./add-items-button";
import { CafeOrderButton } from "./cafe-order-button";
import { ExtendSessionButton } from "./extend-session-button";
import { CompleteSessionButton } from "./complete-session-button";
import { formatTime as formatTimeUnified } from "@/lib/format";

type ActiveSessionCardProps = {
  session: ActiveSession;
  onUpdate: () => void;
};

// PS Park-specific overrun formatter. Not in @/lib/format because the prefix
// "Просрочено: +" and "Y ч Z мин" spacing differ from the existing duration
// formatter inline in this file (line ~80) — see ADR F2 §4.
export function formatOverrun(min: number): string {
  if (min < 60) return `Просрочено: +${min} мин`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `Просрочено: +${h} ч` : `Просрочено: +${h} ч ${m} мин`;
}

const STATE_STYLES = {
  expired: {
    container: "border-red-500 bg-red-50/50",
    badge: "bg-red-100 text-red-700",
    progress: "bg-red-400",
    dot: "bg-red-500",
  },
  ending: {
    container: "border-amber-400 bg-amber-50/50",
    badge: "bg-amber-100 text-amber-700",
    progress: "bg-amber-400",
    dot: "bg-emerald-500",
  },
  ok: {
    container: "border-emerald-300 bg-emerald-50/30",
    badge: "bg-emerald-100 text-emerald-700",
    progress: "bg-emerald-400",
    dot: "bg-emerald-500",
  },
} as const;

export function ActiveSessionCard({ session, onUpdate }: ActiveSessionCardProps) {
  const [remainingMinutes, setRemainingMinutes] = useState(0);
  const [progressPercent, setProgressPercent] = useState(0);
  const [isExpired, setIsExpired] = useState(false);
  const [overrunMinutes, setOverrunMinutes] = useState(0);

  useEffect(() => {
    function updateProgress() {
      const now = Date.now();
      const start = new Date(session.startTime).getTime();
      const end = new Date(session.endTime).getTime();
      const total = (end - start) / 1000 / 60;
      const elapsed = (now - start) / 1000 / 60;
      const remaining = Math.max(0, total - elapsed);
      setRemainingMinutes(Math.round(remaining));
      setProgressPercent(Math.min(100, (elapsed / total) * 100));
      // PRD F2 / PO Решение 1: boundary `now === endTime` → expired (>=).
      const expired = now >= end;
      setIsExpired(expired);
      setOverrunMinutes(expired ? Math.round((now - end) / 60_000) : 0);
    }

    updateProgress();
    const interval = setInterval(updateProgress, 30_000);
    return () => clearInterval(interval);
  }, [session.startTime, session.endTime]);

  // Three mutually-exclusive states; isExpired wins over isEnding.
  // Порог — session.alertMinutes из настроек модуля (Module.config.sessionAlertMinutes, #434).
  const isEnding = !isExpired && remainingMinutes <= session.alertMinutes && remainingMinutes > 0;
  const state: "expired" | "ending" | "ok" = isExpired
    ? "expired"
    : isEnding
      ? "ending"
      : "ok";
  const s = STATE_STYLES[state];

  function formatTime(iso: string) {
    return formatTimeUnified(iso);
  }

  return (
    <div
      className={`rounded-xl border-2 p-4 min-w-[280px] max-w-[320px] shrink-0 transition-colors ${s.container}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <span className={`inline-block h-2 w-2 rounded-full animate-pulse ${s.dot}`} />
          <span className="text-sm font-semibold text-zinc-900">
            {session.resourceName}
          </span>
        </div>
        <span
          className={`text-xs font-medium px-2 py-0.5 rounded-full ${s.badge}`}
        >
          {isExpired ? formatOverrun(overrunMinutes) : `${remainingMinutes} мин`}
        </span>
      </div>

      {/* Client info */}
      <div className="mb-2">
        <p className="text-sm font-medium text-zinc-800">{session.clientName}</p>
        {session.clientPhone && (
          <p className="text-xs text-zinc-500">{session.clientPhone}</p>
        )}
      </div>

      {/* Time */}
      <div className="text-xs text-zinc-500 mb-2">
        {formatTime(session.startTime)} – {formatTime(session.endTime)}
        {" · "}
        {(() => {
          const h = Math.floor(session.durationMin / 60);
          const m = session.durationMin % 60;
          return h > 0 ? (m > 0 ? `${h}ч ${m}мин` : `${h}ч`) : `${m}мин`;
        })()}
      </div>

      {/* Progress bar */}
      <div className="h-1.5 bg-zinc-200 rounded-full overflow-hidden mb-3">
        <div
          className={`h-full rounded-full transition-all duration-1000 ${s.progress}`}
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {/* Bill summary */}
      <div className="text-xs space-y-1 mb-3 bg-white/60 rounded-lg p-2.5">
        <div className="flex justify-between text-zinc-600">
          <span>Аренда</span>
          <span className="tabular-nums">{session.hoursCost} ₽</span>
        </div>
        <div className="text-[10px] text-zinc-400 -mt-0.5 mb-0.5">
          тариф {session.billedHours} ч. × {session.pricePerHour} ₽/ч
        </div>
        {session.items.length > 0 && (
          <>
            {session.items.map((item, idx) => (
              <div key={item.skuId + idx} className="flex justify-between text-zinc-600">
                <span className="truncate mr-2">{item.skuName} x{item.quantity}</span>
                <span className="tabular-nums shrink-0">{item.subtotal} ₽</span>
              </div>
            ))}
          </>
        )}
        <div className="flex justify-between font-semibold text-zinc-900 pt-1 border-t border-zinc-200">
          <span>Итого</span>
          <span className="tabular-nums">{session.totalBill} ₽</span>
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 flex-wrap">
        <AddItemsButton bookingId={session.bookingId} onAdded={onUpdate} />
        <CafeOrderButton bookingId={session.bookingId} onCreated={onUpdate} />
        <ExtendSessionButton bookingId={session.bookingId} onExtended={onUpdate} />
        <CompleteSessionButton bookingId={session.bookingId} onCompleted={onUpdate} />
      </div>
    </div>
  );
}
