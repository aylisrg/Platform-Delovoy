"use client";

import { useUrlState, updateUrlState } from "@/hooks/use-url-state";

type Tab = "overview" | "pipeline" | "tenants" | "offices" | "contracts";

const tabs: { id: Tab; label: string }[] = [
  { id: "overview", label: "Обзор" },
  { id: "pipeline", label: "Воронка" },
  { id: "tenants", label: "Арендаторы" },
  { id: "offices", label: "Помещения" },
  { id: "contracts", label: "Договоры" },
];

export function RentalTabs({
  children,
}: {
  children: Record<Tab, React.ReactNode>;
}) {
  const query = useUrlState();
  const active = tabs.find((tab) => tab.id === query.get("tab"))?.id ?? "overview";

  return (
    <div className="min-w-0">
      <div className="flex max-w-full gap-1 overflow-x-auto border-b border-zinc-200 mb-6" role="group" aria-label="Разделы аренды">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => updateUrlState({ tab: tab.id })}
            aria-pressed={active === tab.id}
            className={`shrink-0 whitespace-nowrap px-4 py-2.5 text-sm font-medium transition-colors relative ${
              active === tab.id
                ? "text-blue-600"
                : "text-zinc-500 hover:text-zinc-900"
            }`}
          >
            {tab.label}
            {active === tab.id && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-blue-600 rounded-t" />
            )}
          </button>
        ))}
      </div>
      {children[active]}
    </div>
  );
}
