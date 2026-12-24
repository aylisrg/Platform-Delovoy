"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useVisiblePolling } from "@/hooks/use-visible-polling";

export type AdminEvent = {
  id: string;
  type: string;
  moduleSlug: string;
  entityId: string;
  title: string;
  body: string;
  timestamp: string;
};

type AdminLive = {
  /** Доступные разделы; null — ещё не загружены. */
  sections: string[] | null;
  badgeCounts: Record<string, number>;
  events: AdminEvent[];
  unreadCount: number;
  bellOpen: boolean;
  setBellOpen: (open: boolean) => void;
  markAllRead: () => void;
};

const BADGE_POLL_INTERVAL = 30_000;
const RECONNECT_DELAY = 5_000;
const LAST_READ_KEY = "admin-notif-last-read";
const MAX_EVENTS = 100;

const LiveContext = createContext<AdminLive | null>(null);

export function useAdminLive() {
  const ctx = useContext(LiveContext);
  if (!ctx) throw new Error("useAdminLive must be used inside AdminLiveProvider");
  return ctx;
}

export const MODULE_LABELS: Record<string, string> = {
  gazebos: "Барбекю Парк",
  "ps-park": "Плей Парк",
  cafe: "Кафе",
  rental: "Аренда",
};

function formatEventTitle(eventType: string, moduleSlug: string): string {
  const moduleLabel = MODULE_LABELS[moduleSlug] || moduleSlug;
  const titles: Record<string, string> = {
    "booking.created": `Новое бронирование — ${moduleLabel}`,
    "booking.cancelled": `Отмена брони — ${moduleLabel}`,
    "order.placed": `Новый заказ — ${moduleLabel}`,
    "order.cancelled": `Заказ отменён — ${moduleLabel}`,
    "contract.expiring": "Истекает договор",
    "inquiry.created": "Новая заявка на аренду",
  };
  return titles[eventType] || eventType;
}

/**
 * Журнал + то, что пришло потоком и в журнал не пишется (сообщения чата).
 * У одного события id в потоке и в журнале разные, поэтому сверяем по сути.
 */
function mergeEvents(logged: AdminEvent[], live: AdminEvent[]): AdminEvent[] {
  const key = (e: AdminEvent) => `${e.type}|${e.entityId}`;
  const ids = new Set(logged.map((e) => e.id));
  const known = new Set(logged.map(key));
  return [...logged, ...live.filter((e) => !ids.has(e.id) && !known.has(key(e)))]
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, MAX_EVENTS);
}

function countUnread(events: AdminEvent[]): number {
  const lastRead = localStorage.getItem(LAST_READ_KEY);
  if (!lastRead) return events.length;
  return events.filter((e) => new Date(e.timestamp) > new Date(lastRead)).length;
}

function notificationsGranted() {
  return typeof Notification !== "undefined" && Notification.permission === "granted";
}

/**
 * Единственный источник бейджей, разделов и событий колокольчика на всю
 * админку. Раньше меню и колокольчик для ПК и для телефона жили в разметке
 * одновременно и опрашивали сервер каждый сам за себя, а колокольчик в шапке
 * страницы ещё и переподключался при каждом переходе.
 */
export function AdminLiveProvider({ children }: { children: ReactNode }) {
  const [sections, setSections] = useState<string[] | null>(null);
  const [badgeCounts, setBadgeCounts] = useState<Record<string, number>>({});
  const [{ events, unreadCount }, setFeed] = useState<{ events: AdminEvent[]; unreadCount: number }>({
    events: [],
    unreadCount: 0,
  });
  const [bellOpen, setBellOpen] = useState(false);

  useEffect(() => {
    fetch("/api/admin/permissions/me")
      .then((res) => res.json())
      .then((data) => setSections(data.success ? data.data.sections : []))
      .catch(() => setSections([]));
  }, []);

  const pollBadges = useCallback(() => {
    fetch("/api/admin/badge-counts")
      .then((res) => res.json())
      .then((data) => { if (data.success) setBadgeCounts(data.data); })
      .catch(() => {});
  }, []);
  useVisiblePolling(pollBadges, BADGE_POLL_INTERVAL);

  const loadRecent = useCallback(() => {
    fetch("/api/admin/notifications")
      .then((r) => r.json())
      .then((res) => {
        if (!res.success || !Array.isArray(res.data)) return;
        const logged: AdminEvent[] = res.data.map((n: {
          id: string;
          eventType: string;
          moduleSlug: string;
          entityId: string | null;
          message: string;
          createdAt: string;
        }) => ({
          id: n.id,
          type: n.eventType,
          moduleSlug: n.moduleSlug,
          entityId: n.entityId || "",
          title: formatEventTitle(n.eventType, n.moduleSlug),
          body: n.message.replace(/<[^>]+>/g, "").substring(0, 120),
          timestamp: n.createdAt,
        }));
        setFeed((prev) => {
          // Из прежнего списка дополняем только событиями потока: строки
          // журнала сервер прислал заново.
          const merged = mergeEvents(logged, prev.events);
          return { events: merged, unreadCount: countUnread(merged) };
        });
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let source: EventSource | null = null;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let missed = false;

    function connect() {
      source = new EventSource("/api/admin/events/stream");
      source.onopen = () => {
        // Пока связи не было, события шли мимо — добираем из журнала.
        if (missed) loadRecent();
        missed = false;
      };
      source.onmessage = (msg) => {
        try {
          const event: AdminEvent = JSON.parse(msg.data);
          setFeed((prev) => ({
            events: [event, ...prev.events].slice(0, MAX_EVENTS),
            unreadCount: prev.unreadCount + 1,
          }));
          showBrowserNotification(event);
        } catch {
          // Ignore parse errors (keepalive, etc.)
        }
      };
      source.onerror = () => {
        source?.close();
        missed = true;
        reconnect = setTimeout(connect, RECONNECT_DELAY);
      };
    }

    function disconnect() {
      source?.close();
      source = null;
      clearTimeout(reconnect);
    }

    function showBrowserNotification(event: AdminEvent) {
      if (!notificationsGranted()) return;
      const notification = new Notification(event.title, {
        body: event.body,
        icon: "/icon-192.png",
        tag: event.id,
        requireInteraction: false,
      });
      notification.onclick = () => {
        window.focus();
        setBellOpen(true);
        notification.close();
      };
    }

    let paused = false;
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") {
        // Браузерные уведомления нужны именно на скрытой вкладке: если их
        // включили, поток оставляем.
        if (notificationsGranted()) return;
        paused = true;
        disconnect();
      } else if (paused) {
        paused = false;
        missed = false;
        loadRecent();
        connect();
      }
    }

    loadRecent();
    if (document.visibilityState === "hidden" && !notificationsGranted()) paused = true;
    else connect();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      disconnect();
    };
  }, [loadRecent]);

  const markAllRead = useCallback(() => {
    localStorage.setItem(LAST_READ_KEY, new Date().toISOString());
    setFeed((prev) => ({ ...prev, unreadCount: 0 }));
  }, []);

  const value = useMemo(
    () => ({ sections, badgeCounts, events, unreadCount, bellOpen, setBellOpen, markAllRead }),
    [sections, badgeCounts, events, unreadCount, bellOpen, markAllRead],
  );

  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}
