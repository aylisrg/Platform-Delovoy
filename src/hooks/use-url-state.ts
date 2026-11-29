"use client";

import { useSyncExternalStore } from "react";

const CHANGE = "delovoy:url-state";
function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(CHANGE, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(CHANGE, listener);
  };
}
const snapshot = () => window.location.search;
const serverSnapshot = () => "";

/** Native history keeps filters shareable and restores them on Back without a full reload. */
export function updateUrlState(
  values: Record<string, string | null>,
  replace = false,
) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === "") url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  const href = `${url.pathname}${url.search}${url.hash}`;
  if (href === `${location.pathname}${location.search}${location.hash}`) return;
  window.history[replace ? "replaceState" : "pushState"](null, "", href);
  window.dispatchEvent(new Event(CHANGE));
}

export function useUrlState() {
  return new URLSearchParams(
    useSyncExternalStore(subscribe, snapshot, serverSnapshot),
  );
}
