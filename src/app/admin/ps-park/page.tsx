import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ACTIVE_BOOKING_STATUSES } from "@/modules/booking/state-machine";
import { Badge } from "@/components/ui/badge";
import { StatusWidget } from "@/components/admin/status-widget";
import { prisma } from "@/lib/db";
import type { BookingStatus } from "@prisma/client";
import { BookingActions } from "@/components/admin/ps-park/booking-actions";
import { TableEditor } from "@/components/admin/ps-park/table-editor";
import { AddItemsButton } from "@/components/admin/ps-park/add-items-button";
import { TimelineGrid } from "@/components/admin/ps-park/timeline-grid";
import { MobileTimeline } from "@/components/admin/ps-park/mobile-timeline";
import { BookingListMobile } from "@/components/admin/ps-park/booking-list-mobile";
import { ShiftPanel } from "@/components/admin/ps-park/shift-panel";
import { ActiveSessionsPanel } from "@/components/admin/ps-park/active-sessions-panel";
import { getTimeline, getActiveSessions } from "@/modules/ps-park/service";
import { getBookingPaymentSummaries } from "@/modules/payments/service";
import { requireAdminSectionPage } from "@/lib/require-admin-section-page";
import { formatDate as formatDateUnified, formatTime as formatTimeUnified, toISODate } from "@/lib/format";
import { CallButton } from "@/components/admin/telephony/call-button";
import { RecentBookingsTable, type RecentBooking } from "@/components/admin/ps-park/recent-bookings-table";

export const dynamic = "force-dynamic";

const statusLabel: Record<BookingStatus, string> = {
  PENDING: "Ожидает",
  CONFIRMED: "Подтверждено",
  CANCELLED: "Отменено",
  COMPLETED: "Завершено",
  CHECKED_IN: "Идёт сеанс",
  NO_SHOW: "Не явился",
};

const statusVariant: Record<BookingStatus, "warning" | "success" | "default" | "info"> = {
  PENDING: "warning",
  CONFIRMED: "success",
  CANCELLED: "default",
  COMPLETED: "info",
  CHECKED_IN: "success",
  NO_SHOW: "default",
};

function formatTime(dt: Date) {
  return formatTimeUnified(dt);
}

function formatDate(dt: Date) {
  return formatDateUnified(dt);
}

function getClientDisplay(b: {
  clientName: string | null;
  clientPhone: string | null;
  user: { name: string | null; email: string | null; phone: string | null } | null;
}) {
  const name = b.clientName ?? b.user?.name ?? b.user?.email ?? "—";
  const phone = b.clientPhone ?? b.user?.phone;
  return { name, phone };
}

/**
 * Только поля, которые рисует очередь: строка уходит в клиентские компоненты,
 * и полная запись вынесла бы в HTML хеш гостевого токена и IP акцепта оферты.
 */
const PENDING_BOOKING_SELECT = {
  id: true,
  date: true,
  startTime: true,
  endTime: true,
  status: true,
  clientName: true,
  clientPhone: true,
  resourceId: true,
  metadata: true,
  cashAmount: true,
  cardAmount: true,
  user: { select: { name: true, email: true, phone: true } },
} as const;

export default async function PSParkManagerPage() {
  await requireAdminSectionPage("ps-park");

  const todayStr = toISODate(new Date());
  const today = new Date(todayStr);

  const [
    resources,
    timelineData,
    activeSessions,
    pendingBookings,
    recentCompleted,
    todayCount,
    pendingCount,
  ] = await Promise.all([
    prisma.resource.findMany({
      where: { moduleSlug: "ps-park" },
      select: { id: true, name: true, capacity: true, pricePerHour: true, isActive: true, deletedAt: true },
      orderBy: { name: "asc" },
    }),
    getTimeline(todayStr),
    getActiveSessions(),
    // Pending bookings that need manager attention
    prisma.booking.findMany({
      where: {
        moduleSlug: "ps-park",
        status: "PENDING",
        deletedAt: null,
        // Публичные брони с акцептом ждут ЮKassa, остальные — сотрудника.
        acceptedOfferAt: null,
      },
      select: PENDING_BOOKING_SELECT,
      orderBy: [{ date: "asc" }, { startTime: "asc" }],
      take: 20,
    }),
    // Recent completed/cancelled for the history section
    prisma.booking.findMany({
      where: {
        moduleSlug: "ps-park",
        status: { in: ["COMPLETED", "CANCELLED"] },
        deletedAt: null,
      },
      include: { user: { select: { name: true, email: true, phone: true } } },
      orderBy: [{ date: "desc" }, { startTime: "desc" }],
      take: 20,
    }),
    prisma.booking.count({
      where: { moduleSlug: "ps-park", date: today, status: { in: ACTIVE_BOOKING_STATUSES }, deletedAt: null },
    }),
    prisma.booking.count({
      where: { moduleSlug: "ps-park", status: "PENDING", acceptedOfferAt: null, deletedAt: null },
    }),
  ]);

  // Статус оплаты для истории (батч-запрос по завершённым/отменённым).
  const historyPaymentSummaries = await getBookingPaymentSummaries(
    recentCompleted.map((b) => b.id)
  );

  const pendingRows = pendingBookings.map((b) => ({
    ...b,
    // Prisma Decimal — экземпляр класса, в клиентский компонент уходит строкой.
    cashAmount: b.cashAmount?.toString() ?? null,
    cardAmount: b.cardAmount?.toString() ?? null,
  }));

  // Удалённые столы нужны только ради названия в истории броней.
  const resourceMap = new Map(resources.map((r) => [r.id, r.name]));
  const tables = resources.filter((r) => r.deletedAt === null);

  return (
    <>
      {/* Shift panel */}
      <ShiftPanel date={todayStr} />

        {/* Stats */}
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-3 mb-6">
          <StatusWidget
            title="Столы"
            value={tables.length}
            status="info"
            description={`${tables.filter((r) => r.isActive).length} активных`}
          />
          <StatusWidget
            title="Бронирования сегодня"
            value={todayCount}
            status={todayCount > 0 ? "success" : "info"}
          />
          <StatusWidget
            title="Ожидают подтверждения"
            value={pendingCount}
            status={pendingCount > 0 ? "warning" : "success"}
          />
        </div>

        {/* Active Sessions Panel */}
        <ActiveSessionsPanel initialSessions={activeSessions} />

        {/* Timeline — desktop (lg+) */}
        <Card className="mb-6 hidden lg:block">
          <CardHeader>
            <h2 className="font-semibold text-zinc-900">Расписание</h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Кликните на свободный слот для быстрого бронирования
            </p>
          </CardHeader>
          <CardContent>
            <TimelineGrid initialData={timelineData} initialDate={todayStr} />
          </CardContent>
        </Card>

        {/* Timeline — mobile (< lg) */}
        <section className="mb-6 lg:hidden">
          <div className="mb-2">
            <h2 className="font-semibold text-zinc-900">Расписание</h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Коснитесь свободного слота, чтобы забронировать
            </p>
          </div>
          <MobileTimeline initialData={timelineData} initialDate={todayStr} />
        </section>

        {/* Pending bookings requiring attention */}
        {pendingBookings.length > 0 && (
          <Card className="mb-6 border-amber-200 bg-amber-50/30">
            <CardHeader>
              <div className="flex items-center gap-2">
                <h2 className="font-semibold text-zinc-900">Ожидают подтверждения</h2>
                <Badge variant="warning">{pendingBookings.length}</Badge>
              </div>
            </CardHeader>
            <CardContent>
              <div className="hidden lg:block">
                <BookingTable
                  bookings={pendingRows}
                  resourceMap={resourceMap}
                  showAddItems
                />
              </div>
              <div className="lg:hidden">
                <BookingListMobile
                  bookings={pendingRows}
                  resourceMap={resourceMap}
                  showAddItems
                  emphasizePending
                />
              </div>
            </CardContent>
          </Card>
        )}

        {/* Resources (collapsible) */}
        <details className="mb-6">
          <summary className="cursor-pointer text-sm font-semibold text-zinc-700 hover:text-zinc-900 mb-3 min-h-[44px] flex items-center">
            Управление столами ({tables.length})
          </summary>
          <Card>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm min-w-[520px]">
                <thead>
                  <tr className="border-b border-zinc-100 text-left text-zinc-500">
                    <th className="pb-3 font-medium">Название</th>
                    <th className="pb-3 font-medium">Игроков</th>
                    <th className="pb-3 font-medium">Цена/час</th>
                    <th className="pb-3 font-medium">Статус</th>
                    <th className="pb-3 font-medium"></th>
                  </tr>
                </thead>
                <tbody>
                  {tables.map((r) => (
                    <tr key={r.id} className="border-b border-zinc-50">
                      <td className="py-3 text-zinc-900 font-medium">{r.name}</td>
                      <td className="py-3 text-zinc-600">{r.capacity ?? "—"} чел.</td>
                      <td className="py-3 text-zinc-600">{r.pricePerHour ? `${Number(r.pricePerHour)} ₽` : "—"}</td>
                      <td className="py-3">
                        <Badge variant={r.isActive ? "success" : "default"}>
                          {r.isActive ? "Активен" : "Отключен"}
                        </Badge>
                      </td>
                      <td className="py-3">
                        <TableEditor
                          table={{
                            id: r.id,
                            name: r.name,
                            capacity: r.capacity,
                            pricePerHour: r.pricePerHour != null ? Number(r.pricePerHour) : null,
                            isActive: r.isActive,
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </details>

        {/* Completed / cancelled history */}
        <Card>
          <CardHeader>
            <h2 className="font-semibold text-zinc-900">История</h2>
            <p className="text-xs text-zinc-400 mt-0.5">Последние 20 завершённых/отменённых — нажмите на завершённое бронирование для просмотра чека</p>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {recentCompleted.length === 0 ? (
              <p className="text-sm text-zinc-400">Тишина. Все геймеры сегодня дома. Или у конкурентов. Надеемся, что дома.</p>
            ) : (
              <RecentBookingsTable
                bookings={recentCompleted.map((b): RecentBooking => ({
                  id: b.id,
                  canReschedule: (b.metadata as Record<string, unknown> | null)?.paymentPurpose === "reservation",
                  date: b.date.toISOString(),
                  startTime: b.startTime.toISOString(),
                  endTime: b.endTime.toISOString(),
                  status: b.status,
                  clientName: b.clientName,
                  clientPhone: b.clientPhone,
                  userName: b.user?.name ?? null,
                  userEmail: b.user?.email ?? null,
                  userPhone: b.user?.phone ?? null,
                  resourceId: b.resourceId,
                  hasBill: b.status === "COMPLETED",
                  paymentStatus: historyPaymentSummaries.get(b.id)?.status ?? "NONE",
                }))}
                resourceMap={Object.fromEntries(resourceMap)}
              />
            )}
          </CardContent>
        </Card>
    </>
  );
}

// ─── Shared booking table sub-component ────────────────────────────────────

type BookingRow = {
  id: string;
  date: Date;
  startTime: Date;
  endTime: Date;
  status: BookingStatus;
  clientName: string | null;
  clientPhone: string | null;
  metadata: unknown;
  // Guest bookings have no linked User row.
  user: { name: string | null; email: string | null; phone: string | null } | null;
  resourceId: string;
};

function BookingTable({
  bookings,
  resourceMap,
  showAddItems = false,
}: {
  bookings: BookingRow[];
  resourceMap: Map<string, string>;
  showAddItems?: boolean;
}) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-zinc-100 text-left text-zinc-500">
          <th className="pb-3 font-medium">Дата</th>
          <th className="pb-3 font-medium">Время</th>
          <th className="pb-3 font-medium">Стол</th>
          <th className="pb-3 font-medium">Клиент</th>
          <th className="pb-3 font-medium">Статус</th>
          <th className="pb-3 font-medium">Действия</th>
        </tr>
      </thead>
      <tbody>
        {bookings.map((b) => {
          const { name, phone } = getClientDisplay(b);
          const tableName = resourceMap.get(b.resourceId) ?? "—";
          return (
            <tr key={b.id} className="border-b border-zinc-50">
              <td className="py-3 text-zinc-900">{formatDate(b.date)}</td>
              <td className="py-3 text-zinc-600 whitespace-nowrap">
                {formatTime(b.startTime)}–{formatTime(b.endTime)}
              </td>
              <td className="py-3 text-zinc-600">{tableName}</td>
              <td className="py-3 text-zinc-700">
                <div className="font-medium leading-tight">{name}</div>
                {phone && (
                  <div className="text-xs text-zinc-400 mt-0.5">{phone}</div>
                )}
                {phone && (
                  <div className="mt-1">
                    <CallButton
                      bookingId={b.id}
                      moduleSlug="ps-park"
                      clientPhone={phone}
                    />
                  </div>
                )}
              </td>
              <td className="py-3">
                <Badge variant={statusVariant[b.status]}>
                  {statusLabel[b.status]}
                </Badge>
              </td>
              <td className="py-3">
                <div className="flex items-center gap-3">
                  <BookingActions
                    bookingId={b.id}
                    canReschedule={(b.metadata as Record<string, unknown> | null)?.paymentPurpose === "reservation"}
                    currentStatus={b.status}
                    clientName={name}
                    resourceName={tableName}
                    timeLabel={`${formatDate(b.date)}, ${formatTime(b.startTime)}–${formatTime(b.endTime)}`}
                  />
                  {showAddItems && (
                    <AddItemsButton bookingId={b.id} />
                  )}
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
