import Link from "next/link";
import { getWorkday } from "@/modules/analytics/service";
import { formatDateTime, formatTime, toISODate } from "@/lib/format";
import type { ReactNode } from "react";
function Queue({
  title,
  items,
  children,
  href,
}: {
  title: string;
  items: unknown[] | null | undefined;
  children: ReactNode;
  href?: string;
}) {
  if (items === null) return null;
  return (
    <section className="min-w-0 rounded-xl border border-zinc-200 bg-white p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        {href && (
          <Link
            href={href}
            className="inline-flex min-h-11 items-center text-sm text-blue-700"
          >
            Открыть раздел →
          </Link>
        )}
      </div>
      <div data-testid="workday-queue-content">
        {items === undefined ? (
          <p role="alert" className="text-sm text-amber-800">
            Не удалось загрузить. Обновите страницу.
          </p>
        ) : items.length === 0 ? (
          <p className="text-sm text-zinc-500">Сейчас нет записей</p>
        ) : (
          <ul className="divide-y divide-zinc-100">{children}</ul>
        )}
        {items?.length === 8 && (
          <p className="mt-2 text-xs text-zinc-500">
            Первые 8 записей. Все записи — в соответствующем разделе.
          </p>
        )}
      </div>
    </section>
  );
}
export async function Workday({
  sections,
  userId,
  role,
}: {
  sections: string[];
  userId: string;
  role: string;
}) {
  const data = await getWorkday(sections, userId, role);
  const bookingRows = (items: typeof data.pending, active = false) =>
    items?.map((item) => (
      <li key={item.id}>
        <Link
          href={`/admin/${item.moduleSlug}?date=${toISODate(item.startTime)}`}
          className="block py-3 text-sm hover:text-blue-700"
        >
          <p className="font-medium">
            {item.clientName || "Гость"} ·{" "}
            {item.moduleSlug === "gazebos" ? "Барбекю Парк" : "Плей Парк"}
          </p>
          <p className="mt-1 text-zinc-600">
            {active
              ? `До ${formatTime(item.endTime)}`
              : formatDateTime(item.startTime)}
            {active &&
            item.endTime.getTime() <= new Date().getTime() + 30 * 60000
              ? " · Пора проверить завершение"
              : ""}
          </p>
        </Link>
      </li>
    ));
  return (
    <div className="mb-6 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
      <Queue title="Ожидают подтверждения" items={data.pending}>
        {bookingRows(data.pending)}
      </Queue>
      <Queue title="Визиты сегодня" items={data.upcoming}>
        {bookingRows(data.upcoming)}
      </Queue>
      <Queue title="Гости на площадке" items={data.sessions}>
        {bookingRows(data.sessions, true)}
      </Queue>
      <Queue
        title="Заказы кафе в работе"
        items={data.orders}
        href="/admin/cafe"
      >
        {data.orders?.map((item) => (
          <li key={item.id}>
            <Link
              href={`/admin/cafe?status=${item.status}`}
              className="block py-3 text-sm"
            >
              <p className="font-medium">
                №{item.id.slice(-6).toUpperCase()} ·{" "}
                {
                  (
                    {
                      NEW: "Новый",
                      PREPARING: "Готовится",
                      READY: "Готов к выдаче",
                    } as Record<string, string>
                  )[item.status]
                }
              </p>
              <p className="mt-1 text-zinc-600">
                {formatTime(item.createdAt)} · {item.deliveryTo || "Самовывоз"}
              </p>
            </Link>
          </li>
        ))}
      </Queue>
      <Queue title="Открытые задачи" items={data.tasks} href="/admin/tasks">
        {data.tasks?.map((item) => (
          <li key={item.publicId}>
            <Link
              href={`/admin/tasks/${item.publicId}`}
              className="block py-3 text-sm"
            >
              <p className="break-words font-medium">{item.title}</p>
              <p className="mt-1 text-zinc-600">
                {item.publicId}
                {item.dueAt
                  ? ` · Срок ${formatDateTime(item.dueAt)}`
                  : " · Без срока"}
              </p>
            </Link>
          </li>
        ))}
      </Queue>
    </div>
  );
}
