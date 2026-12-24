"use client";

import { useEffect } from "react";

/**
 * Опрос, пока вкладку видно: сразу, раз в `intervalMs` и при возврате на
 * вкладку. Админку держат открытой весь день, и фоновые вкладки нагружали
 * сервер впустую. `poll` должен быть стабильным (useCallback).
 */
export function useVisiblePolling(poll: () => void, intervalMs: number, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    function pollIfVisible() {
      if (document.visibilityState !== "hidden") poll();
    }
    pollIfVisible();
    const interval = setInterval(pollIfVisible, intervalMs);
    document.addEventListener("visibilitychange", pollIfVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", pollIfVisible);
    };
  }, [poll, intervalMs, enabled]);
}
