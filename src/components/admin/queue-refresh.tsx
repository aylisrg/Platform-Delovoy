"use client";
import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
export function QueueRefresh() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        !document.querySelector('[role="dialog"]') &&
        !document.activeElement?.matches("input, textarea, select")
      )
        router.refresh();
    }, 30_000);
    return () => clearInterval(timer);
  }, [router]);
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => startTransition(() => router.refresh())}
      className="min-h-11 rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-700"
    >
      {pending ? "Обновляем…" : "Обновить очередь"}
    </button>
  );
}
