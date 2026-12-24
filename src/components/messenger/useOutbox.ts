"use client";

import { useEffect, useState } from "react";

/** Сбой сервера или лимит запросов событием online не заканчиваются. */
const RETRY_MS = 30_000;

/**
 * Досылает сообщения, написанные без связи: при открытии мессенджера, при
 * возврате сети и по просьбе service worker. Возвращает текст об отказе
 * сервера, чтобы непринятое сообщение не пропало молча.
 */
export function useOutbox(currentUserId: string): { notice: string | null; dismiss: () => void } {
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const flush = (): void => {
      void import("@/lib/webapp/chat-outbox")
        .then((m) => m.flushOutbox(currentUserId))
        .then((rejected) => {
          const last = rejected.at(-1);
          if (cancelled || !last) return;
          setNotice(`Сообщение «${last.entry.body.slice(0, 80)}» не отправлено: ${last.reason}`);
        })
        .catch(() => {
          // IDB может быть недоступен (private mode и т.п.)
        });
    };

    flush();
    window.addEventListener("online", flush);
    const retry = setInterval(flush, RETRY_MS);

    const onSwMessage = (ev: MessageEvent): void => {
      const data = ev.data as { type?: string } | null;
      if (data?.type === "chat-sync-flush") flush();
    };
    const sw = navigator.serviceWorker as ServiceWorkerContainer | undefined;
    sw?.addEventListener("message", onSwMessage);

    return () => {
      cancelled = true;
      clearInterval(retry);
      window.removeEventListener("online", flush);
      sw?.removeEventListener("message", onSwMessage);
    };
  }, [currentUserId]);

  return { notice, dismiss: () => setNotice(null) };
}
