"use client";

import { useState, useEffect, useCallback } from "react";
import { MODULE_LABELS, useAdminLive } from "./live-provider";

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "только что";
  if (mins < 60) return `${mins} мин. назад`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} ч. назад`;
  return `${Math.floor(hours / 24)} дн. назад`;
}

/** Вид колокольчика; события и поток — в AdminLiveProvider, один на админку. */
export function NotificationBell() {
  const { events, unreadCount, bellOpen: open, setBellOpen: setOpen, markAllRead } = useAdminLive();
  const [permissionState, setPermissionState] = useState<NotificationPermission>(() =>
    typeof Notification !== "undefined" ? Notification.permission : "default"
  );

  // Request browser notification permission
  const requestPermission = useCallback(async () => {
    if (typeof Notification === "undefined") return;
    const result = await Notification.requestPermission();
    setPermissionState(result);
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      // Колокольчиков в разметке два (ПК и телефон), открытость у них общая:
      // клик внутри любого — не «мимо».
      if (!(e.target instanceof Element && e.target.closest("[data-notification-bell]"))) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [setOpen]);

  function handleBellClick() {
    if (!open) {
      markAllRead();
    }
    setOpen(!open);
  }

  return (
    <div className="relative" data-notification-bell>
      {/* Bell button */}
      <button
        onClick={handleBellClick}
        className="relative rounded-lg p-2 text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-700"
        aria-label="Уведомления"
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {unreadCount > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {/* Dropdown */}
      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-96 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xl">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3">
            <h3 className="text-sm font-semibold text-zinc-900">Уведомления</h3>
            {permissionState !== "granted" && typeof Notification !== "undefined" && (
              <button
                onClick={requestPermission}
                className="text-xs text-blue-600 hover:text-blue-800"
              >
                Включить push
              </button>
            )}
          </div>

          {/* Event list */}
          <div className="max-h-96 overflow-y-auto">
            {events.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-zinc-400">
                Нет уведомлений
              </div>
            ) : (
              events.map((event) => (
                <div
                  key={event.id}
                  className="border-b border-zinc-50 px-4 py-3 transition-colors hover:bg-zinc-50"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={`inline-block h-2 w-2 rounded-full ${getEventColor(event.type)}`} />
                        <span className="text-xs font-medium text-zinc-700">
                          {event.title}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-zinc-500">
                        {event.body}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <span className="whitespace-nowrap text-[10px] text-zinc-400">
                        {timeAgo(event.timestamp)}
                      </span>
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500">
                        {MODULE_LABELS[event.moduleSlug] || event.moduleSlug}
                      </span>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function getEventColor(type: string): string {
  if (type.includes("created") || type.includes("placed")) return "bg-green-500";
  if (type.includes("cancelled")) return "bg-red-500";
  if (type.includes("expiring")) return "bg-amber-500";
  return "bg-blue-500";
}
