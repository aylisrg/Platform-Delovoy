"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useUrlState } from "@/hooks/use-url-state";
const positions = new Map<string, number>();
export function AdminScrollRestoration() {
  const path = usePathname();
  const query = useUrlState().toString();
  useEffect(() => {
    const scroller = document.querySelector<HTMLElement>("[data-admin-scroll]");
    if (!scroller) return;
    const key = `${path}?${query}`;
    const target = positions.get(key);
    let restoring = target !== undefined;
    // A returning list may still be loading. Retry as its content grows,
    // without replacing the saved position with the temporary empty state.
    const stopRestoring = () => {
      restoring = false;
      observer.disconnect();
      resize.disconnect();
    };
    const restore = () => {
      if (!restoring || target === undefined) return;
      scroller.scrollTop = target;
      if (Math.abs(scroller.scrollTop - target) < 2) stopRestoring();
    };
    const observer = new MutationObserver(restore);
    const resize = new ResizeObserver(restore);
    if (restoring) {
      observer.observe(scroller, { childList: true, subtree: true });
      if (scroller.firstElementChild)
        resize.observe(scroller.firstElementChild);
    }
    const frame = requestAnimationFrame(restore);
    const timer = window.setTimeout(stopRestoring, 5000);
    const save = () => {
      if (restoring) return;
      positions.set(key, scroller.scrollTop);
      if (positions.size > 100)
        positions.delete(positions.keys().next().value!);
    };
    scroller.addEventListener("scroll", save, { passive: true });
    scroller.addEventListener("wheel", stopRestoring, { passive: true });
    scroller.addEventListener("touchstart", stopRestoring, { passive: true });
    scroller.addEventListener("keydown", stopRestoring);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      stopRestoring();
      scroller.removeEventListener("scroll", save);
      scroller.removeEventListener("wheel", stopRestoring);
      scroller.removeEventListener("touchstart", stopRestoring);
      scroller.removeEventListener("keydown", stopRestoring);
    };
  }, [path, query]);
  return null;
}
