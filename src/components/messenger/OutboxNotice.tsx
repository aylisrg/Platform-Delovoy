"use client";

import type { ReactNode } from "react";
import { useOutbox } from "@/components/messenger/useOutbox";

/** Досылает неотправленное и показывает, что сервер отказался принять. */
export function OutboxNotice({ currentUserId }: { currentUserId: string }): ReactNode {
  const { notice, dismiss } = useOutbox(currentUserId);
  if (!notice) return null;
  return (
    <div
      role="alert"
      className="absolute inset-x-0 top-0 z-30 flex items-start justify-between gap-3 bg-red-50 px-4 py-2 text-sm text-red-700"
    >
      <span className="min-w-0 break-words">{notice}</span>
      <button type="button" onClick={dismiss} aria-label="Закрыть сообщение об ошибке">
        ✕
      </button>
    </div>
  );
}
