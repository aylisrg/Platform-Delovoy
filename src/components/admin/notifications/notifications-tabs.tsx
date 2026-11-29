import Link from "next/link";

/**
 * Tab links of the «Уведомления» section (ADR 2026-10-25 §7 «Навигация
 * уведомлений»). Matrix and Stats are SUPERADMIN-only — the pages check the
 * role themselves too; the links are hidden so nobody runs into /forbidden.
 */

export type NotificationsTab = "routing" | "matrix" | "stats" | "broadcast";

const TABS: Array<{ key: NotificationsTab; label: string; href: string; superadminOnly?: boolean }> = [
  { key: "stats", label: "Проблемы доставки", href: "/admin/notifications/stats", superadminOnly: true },
  { key: "matrix", label: "Получатели", href: "/admin/notifications/matrix", superadminOnly: true },
  { key: "routing", label: "Правила", href: "/admin/notifications?view=rules" },
  { key: "broadcast", label: "Рассылки", href: "/admin/notifications/broadcast", superadminOnly: true },
];

export function NotificationsTabs({ active, isSuperadmin }: { active: NotificationsTab; isSuperadmin: boolean }) {
  return (
    <nav aria-label="Разделы уведомлений" className="flex flex-wrap gap-1 border-b border-zinc-200">
      {TABS.filter((tab) => !tab.superadminOnly || isSuperadmin).map((tab) => {
        const current = tab.key === active;
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={current ? "page" : undefined}
            className={`-mb-px inline-flex min-h-11 items-center border-b-2 px-3 py-2 text-sm font-medium ${
              current
                ? "border-zinc-900 text-zinc-900"
                : "border-transparent text-zinc-500 hover:border-zinc-300 hover:text-zinc-700"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
