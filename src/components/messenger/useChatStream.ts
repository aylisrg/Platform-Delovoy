"use client";

import { useEffect, useRef } from "react";
import type { MessageDto } from "@/lib/webapp/messenger-api";

export type StreamEvent =
  | { type: "message.created"; chatId: string; message: MessageDto }
  | { type: "message.edited"; chatId: string; message: MessageDto }
  | { type: "message.deleted"; chatId: string; messageId: string }
  | { type: "typing"; chatId: string; userId: string; userName: string | null }
  | { type: "read"; chatId: string; userId: string; upToMessageId: string }
  | { type: "ping" };

type Options = {
  /** Чаты, где нужны «печатает», «прочитано», правки. Новые сообщения приходят и без них. */
  chatIds: string[];
  onEvent: (event: StreamEvent) => void;
  /** Поток восстановлен после обрыва: пропущенное надо дочитать запросом. */
  onReconnect?: () => void;
};

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

export function useChatStream(options: Options): void {
  const { chatIds, onEvent, onReconnect } = options;
  const onEventRef = useRef(onEvent);
  const onReconnectRef = useRef(onReconnect);
  useEffect(() => {
    onEventRef.current = onEvent;
    onReconnectRef.current = onReconnect;
  });

  // Порядок не важен: иначе пересортировка списка рвала бы соединение.
  const chatIdsKey = [...new Set(chatIds)].sort().join(",");

  useEffect(() => {
    if (typeof window === "undefined") return;

    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let backoff = INITIAL_BACKOFF_MS;
    let closed = false;
    let connectedBefore = false;

    // Один поток и для клиентов, и для сотрудников: права решает сервер.
    // Админский (/api/admin/events/stream) отдаёт события другого формата.
    const url = `/api/webapp/events/stream?chats=${encodeURIComponent(chatIdsKey)}`;

    const scheduleReconnect = (): void => {
      if (closed) return;
      if (reconnectTimer !== null) return;
      const delay = backoff;
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const connect = (): void => {
      if (closed || es !== null) return;
      if (document.visibilityState !== "visible") return;

      try {
        es = new EventSource(url);
      } catch {
        scheduleReconnect();
        return;
      }

      es.onopen = () => {
        if (connectedBefore) onReconnectRef.current?.();
        connectedBefore = true;
      };

      es.onmessage = (ev: MessageEvent<string>) => {
        backoff = INITIAL_BACKOFF_MS;
        try {
          const parsed = JSON.parse(ev.data) as StreamEvent;
          onEventRef.current(parsed);
        } catch {
          // ignore malformed payload
        }
      };

      es.onerror = () => {
        if (es) {
          es.close();
          es = null;
        }
        scheduleReconnect();
      };
    };

    const handleVisibility = (): void => {
      if (document.visibilityState === "visible" && es === null) {
        backoff = INITIAL_BACKOFF_MS;
        connect();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    connect();

    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      if (es) es.close();
    };
  }, [chatIdsKey]);
}
