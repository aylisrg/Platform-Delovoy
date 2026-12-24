import Link from "next/link";
import { forbidden } from "next/navigation";
import { AdminHeader } from "@/components/admin/header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { auth } from "@/lib/auth";
import { hasAdminSectionAccess } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import type { OrderStatus, Prisma } from "@prisma/client";
import { OrderActions } from "@/components/admin/cafe/order-actions";
import { QueueRefresh } from "@/components/admin/queue-refresh";
import { MenuManager } from "@/components/admin/cafe/menu-manager";
import { getMenuAdmin, getCafeQueueCounts } from "@/modules/cafe/service";
import {
  formatTime,
  formatDate,
  toISODate,
  parseMoscowDateTime,
} from "@/lib/format";

export const dynamic = "force-dynamic";

const statusLabel: Record<OrderStatus, string> = {
  NEW: "Новый",
  PREPARING: "Готовится",
  READY: "Готов",
  DELIVERED: "Выдан",
  CANCELLED: "Отменён",
};

const statusVariant: Record<
  OrderStatus,
  "warning" | "success" | "default" | "info"
> = {
  NEW: "warning",
  PREPARING: "info",
  READY: "success",
  DELIVERED: "default",
  CANCELLED: "default",
};

const STATUS_FILTERS: Array<{ label: string; value: OrderStatus | null }> = [
  { label: "В работе", value: null },
  { label: "Новые", value: "NEW" },
  { label: "Готовятся", value: "PREPARING" },
  { label: "Готовы", value: "READY" },
  { label: "Выданы", value: "DELIVERED" },
  { label: "Отменённые", value: "CANCELLED" },
];

function ordersHref(status: string | null, paid: boolean): string {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (paid) params.set("paid", "true");
  const qs = params.toString();
  return qs ? `/admin/cafe?${qs}#orders` : "/admin/cafe#orders";
}

/** Вынесено из компонента, чтобы deletedAt-фильтрацию можно было протестировать без рендера. */
export function buildCafeOrdersWhere(
  today: Date,
  statusFilter: OrderStatus | null,
  paidOnly: boolean,
  activeQueue = false,
): Prisma.OrderWhereInput {
  return {
    moduleSlug: "cafe",
    ...(activeQueue
      ? { status: { in: ["NEW", "PREPARING", "READY"] as OrderStatus[] } }
      : { createdAt: { gte: today } }),
    deletedAt: null,
    ...(statusFilter && { status: statusFilter }),
    ...(paidOnly && { paidAt: { not: null } }),
  };
}

/** Вынесено из компонента, чтобы deletedAt-фильтрацию можно было протестировать без рендера. */
export async function getCafeOrdersData(
  ordersWhere: Prisma.OrderWhereInput,
  today: Date,
) {
  const [orders, todayCount, activeCount, todayRevenue] = await Promise.all([
    prisma.order.findMany({
      where: ordersWhere,
      include: {
        items: true,
        user: { select: { name: true, email: true } },
      },
      orderBy: { createdAt: ordersWhere.createdAt ? "desc" : "asc" },
      take: 50,
    }),
    prisma.order.count({
      where: { moduleSlug: "cafe", createdAt: { gte: today }, deletedAt: null },
    }),
    prisma.order.count({
      where: {
        moduleSlug: "cafe",
        status: { in: ["NEW", "PREPARING", "READY"] },
        deletedAt: null,
      },
    }),
    prisma.order.aggregate({
      where: {
        moduleSlug: "cafe",
        deletedAt: null,
        status: { not: "CANCELLED" },
        OR: [
          { paidAt: { gte: today } },
          { paidAt: null, status: "DELIVERED", createdAt: { gte: today } },
        ],
      },
      _sum: { totalAmount: true },
    }),
  ]);
  return { orders, todayCount, activeCount, todayRevenue };
}

export default async function CafeManagerPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; paid?: string; tab?: string }>;
}) {
  const session = await auth();
  if (!session?.user?.id) forbidden();
  const ok = await hasAdminSectionAccess(session.user.id, "cafe");
  if (!ok) forbidden();

  const { status: rawStatus, paid: rawPaid, tab } = await searchParams;
  const statusFilter =
    (["NEW", "PREPARING", "READY", "DELIVERED", "CANCELLED"] as const).find(
      (s) => s === rawStatus,
    ) ?? null;
  const paidOnly = rawPaid === "true";

  const today = parseMoscowDateTime(toISODate(new Date()), "00:00");
  const activeQueue =
    !statusFilter || ["NEW", "PREPARING", "READY"].includes(statusFilter);

  const ordersWhere = buildCafeOrdersWhere(
    today,
    statusFilter,
    paidOnly,
    activeQueue,
  );

  const [
    menuItems,
    { orders, todayCount, activeCount, todayRevenue },
    queueCounts,
  ] = await Promise.all([
    // Через сервис — чтобы каталог в админке шёл в том же порядке категорий,
    // что и публичная витрина (кофе первым), а не по алфавиту.
    getMenuAdmin(),
    getCafeOrdersData(ordersWhere, today),
    getCafeQueueCounts(),
  ]);

  // Имена позиций: приоритет — снапшот в OrderItem, для legacy-строк — меню.
  const menuNameMap = new Map(menuItems.map((m) => [m.id, m.name]));

  return (
    <>
      <AdminHeader title="Управление кафе" />
      <div className="space-y-5 p-4 lg:p-8">
        <nav aria-label="Разделы кафе" className="flex flex-wrap gap-2">
          {[
            { href: "/admin/cafe", label: "Заказы", selected: tab !== "menu" },
            {
              href: "/admin/cafe?tab=menu",
              label: "Меню",
              selected: tab === "menu",
            },
            { href: "/admin/cafe/stats", label: "Отчёты" },
            { href: "/admin/cafe/qr", label: "QR-код для кассы" },
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={item.selected ? "page" : undefined}
              className={`inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium ${item.selected ? "bg-blue-600 text-white" : "bg-white border border-zinc-200 text-zinc-700"}`}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <p className="text-sm text-zinc-600">
          В работе: <strong>{activeCount}</strong> · Сегодня: {todayCount}{" "}
          заказов · Выручка:{" "}
          {Number(todayRevenue._sum.totalAmount ?? 0).toLocaleString("ru-RU")} ₽
        </p>
        {/* Menu catalog (CRUD) */}
        {tab === "menu" ? (
          <MenuManager
            initialItems={menuItems.map((m) => ({
              id: m.id,
              category: m.category,
              name: m.name,
              description: m.description,
              price: Number(m.price),
              imageUrl: m.imageUrl,
              isAvailable: m.isAvailable,
              sortOrder: m.sortOrder,
            }))}
            canDelete={session.user.role === "SUPERADMIN"}
          />
        ) : (
          <Card id="orders">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <QueueRefresh />
                <h2 className="font-semibold text-zinc-900">
                  {activeQueue ? "Очередь заказов" : "История за сегодня"}
                </h2>
                <div className="flex flex-wrap gap-1.5">
                  {STATUS_FILTERS.map((f) => (
                    <Link
                      key={f.label}
                      href={ordersHref(f.value, paidOnly)}
                      className={`inline-flex min-h-11 items-center rounded-full px-3 py-2 text-sm font-medium transition-colors ${
                        statusFilter === f.value
                          ? "bg-blue-600 text-white"
                          : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
                      }`}
                    >
                      {f.label}
                      {f.value &&
                      ["NEW", "PREPARING", "READY"].includes(f.value)
                        ? ` · ${queueCounts[f.value] ?? 0}`
                        : f.value === null
                          ? ` · ${activeCount}`
                          : ""}
                    </Link>
                  ))}
                  <Link
                    href={ordersHref(statusFilter, !paidOnly)}
                    className={`inline-flex min-h-11 items-center rounded-full px-3 py-2 text-sm font-medium transition-colors ${
                      paidOnly
                        ? "bg-green-600 text-white"
                        : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
                    }`}
                  >
                    💳 Оплаченные
                  </Link>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {orders.length === 0 ? (
                <p className="text-sm text-zinc-400">
                  {statusFilter || paidOnly
                    ? "По выбранным фильтрам заказов нет."
                    : "Активных заказов нет. Новые заказы появятся здесь."}
                </p>
              ) : (
                <div className="grid gap-4 xl:grid-cols-2">
                  {orders.map((order) => (
                    <article
                      key={order.id}
                      className="flex min-w-0 flex-col gap-3 rounded-xl border border-zinc-200 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-semibold">
                          Заказ №{order.id.slice(-6).toUpperCase()}
                        </h3>
                        <Badge variant={statusVariant[order.status]}>
                          {statusLabel[order.status]}
                        </Badge>
                      </div>
                      <p className="text-sm text-zinc-600">
                        {formatDate(order.createdAt)} ·{" "}
                        {formatTime(order.createdAt)}
                        {activeQueue &&
                          ` · Ожидает ${Math.max(0, Math.floor((new Date().getTime() - order.createdAt.getTime()) / 60000))} мин`}
                      </p>
                      <p className="break-words font-medium">
                        {order.user?.name ?? order.user?.email ?? "Гость"}
                      </p>
                      <ul className="space-y-1 text-sm">
                        {order.items.map((item) => (
                          <li key={item.id}>
                            {item.name ??
                              menuNameMap.get(item.menuItemId) ??
                              "Позиция меню"}{" "}
                            × {item.quantity}
                          </li>
                        ))}
                      </ul>
                      {order.comment && (
                        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                          {order.comment}
                        </p>
                      )}
                      <p className="text-sm font-medium">
                        {order.deliveryTo
                          ? `Доставка: ${order.deliveryTo}`
                          : "Самовывоз из кафе"}
                      </p>
                      <div className="flex flex-wrap items-center gap-3">
                        <strong>
                          {Number(order.totalAmount).toLocaleString("ru-RU")} ₽
                        </strong>
                        <Badge variant={order.paidAt ? "success" : "default"}>
                          {order.paidAt ? "Оплачен" : "Оплата не отмечена"}
                        </Badge>
                      </div>
                      <div className="mt-auto border-t border-zinc-100 pt-3">
                        <OrderActions
                          orderId={order.id}
                          currentStatus={order.status}
                          paidOnline={Boolean(order.paidAt)}
                        />
                      </div>
                    </article>
                  ))}
                  {orders.length === 50 && (
                    <p className="text-sm text-zinc-600">
                      Показаны первые 50 заказов. Выберите статус, чтобы сузить
                      очередь.
                    </p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
