"use client";
import { useSyncExternalStore } from "react";
import { type NavItem } from "./navigation";
export type NavGroup = {
  id: string;
  label: string;
  itemIds: string[];
};

export type SidebarLayout = {
  order: string[];
  groups: NavGroup[];
  favorites?: string[];
};

const STORAGE_KEY = "admin-sidebar-layout";
const LAYOUT_CHANGE_EVENT = "admin-sidebar-layout:change";

export function defaultLayout(): SidebarLayout {
  const groups = [
    {
      id: "operations",
      label: "Операции",
      itemIds: ["gazebos", "ps-park", "cafe", "rental", "nedelovoy"],
    },
    {
      id: "customers",
      label: "Клиенты и продажи",
      itemIds: ["clients", "avito", "feedback", "telephony"],
    },
    {
      id: "finance",
      label: "Финансы и склад",
      itemIds: ["payments", "management", "inventory", "analytics"],
    },
    {
      id: "team",
      label: "Команда",
      itemIds: ["tasks", "messenger", "notifications"],
    },
    {
      id: "system",
      label: "Система",
      itemIds: ["modules", "monitoring", "architect"],
    },
  ];
  return {
    order: ["dashboard", ...groups.map((group) => group.id)],
    groups,
    favorites: [],
  };
}

const SERVER_LAYOUT = defaultLayout();
let cachedLayout: SidebarLayout | null = null;

function readLayoutFromStorage(): SidebarLayout {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const value = JSON.parse(raw);
      if (
        value &&
        Array.isArray(value.order) &&
        value.order.every((id: unknown) => typeof id === "string") &&
        Array.isArray(value.groups) &&
        value.groups.every(
          (g: NavGroup | null) =>
            g &&
            typeof g.id === "string" &&
            typeof g.label === "string" &&
            Array.isArray(g.itemIds) &&
            g.itemIds.every((id) => typeof id === "string"),
        )
      )
        return {
          ...value,
          favorites: Array.isArray(value.favorites)
            ? value.favorites.filter((id: unknown) => typeof id === "string")
            : [],
        };
    }
  } catch {}
  return defaultLayout();
}

function refreshLayoutCache(): boolean {
  const next = readLayoutFromStorage();
  if (cachedLayout && JSON.stringify(next) === JSON.stringify(cachedLayout))
    return false;
  cachedLayout = next;
  return true;
}

export function subscribeLayout(callback: () => void): () => void {
  const handler = (e: Event) => {
    if (e instanceof StorageEvent && e.key !== null && e.key !== STORAGE_KEY)
      return;
    if (!(e instanceof StorageEvent) || refreshLayoutCache()) callback();
  };
  window.addEventListener("storage", handler);
  window.addEventListener(LAYOUT_CHANGE_EVENT, handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener(LAYOUT_CHANGE_EVENT, handler);
  };
}

export function getLayoutSnapshot(): SidebarLayout {
  if (cachedLayout === null) cachedLayout = readLayoutFromStorage();
  return cachedLayout;
}

export function getLayoutServerSnapshot(): SidebarLayout {
  return SERVER_LAYOUT;
}

export function persistLayout(next: SidebarLayout) {
  cachedLayout = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  window.dispatchEvent(new Event(LAYOUT_CHANGE_EVENT));
}

export function useNavigationLayout() {
  return useSyncExternalStore(
    subscribeLayout,
    getLayoutSnapshot,
    getLayoutServerSnapshot,
  );
}
export function toggleFavorite(section: string) {
  const layout = getLayoutSnapshot();
  const favorites = layout.favorites ?? [];
  persistLayout({
    ...layout,
    favorites: favorites.includes(section)
      ? favorites.filter((id) => id !== section)
      : [...favorites, section],
  });
}
export function navigationGroups(layout: SidebarLayout, items: NavItem[]) {
  const byId = new Map(items.map((item) => [item.section, item]));
  const seen = new Set<string>();
  const groups: { id: string; label: string; items: NavItem[] }[] = [];
  for (const id of layout.order) {
    const group = layout.groups.find((g) => g.id === id);
    const members = (group?.itemIds ?? [id]).flatMap((section) => {
      const item = byId.get(section);
      if (!item || seen.has(section)) return [];
      seen.add(section);
      return [item];
    });
    if (members.length)
      groups.push({ id, label: group?.label ?? "", items: members });
  }
  const rest = items.filter((item) => !seen.has(item.section));
  if (rest.length)
    groups.push({ id: "other", label: "Другие разделы", items: rest });
  return groups;
}
