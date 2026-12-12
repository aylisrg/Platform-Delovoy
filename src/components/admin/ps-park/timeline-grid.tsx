"use client";
import { useScheduleUrl } from "@/hooks/use-schedule-url";
import { updateUrlState } from "@/hooks/use-url-state";

import { useState, useCallback, useEffect, useRef } from "react";
import { DateNavigator } from "@/components/admin/shared/date-navigator";
import { PrintDaySheet } from "@/components/admin/shared/print-day-sheet";
import { WeekScheduleGrid } from "@/components/admin/shared/week-schedule-grid";
import { ScheduleViewToggle, type ScheduleView } from "@/components/admin/shared/schedule-view-toggle";
import { QuickBookingPopover } from "./quick-booking-popover";
import { BookingDetailCard } from "./booking-detail-card";
import type { TimelineData, TimelineBooking } from "@/modules/ps-park/types";
import type { WeekTimelineBooking, WeekTimelineResource } from "@/modules/booking/week-timeline";
import { getMoscowHour as getMoscowHourUnified, toISODate } from "@/lib/format";
import { PaymentDot } from "@/components/admin/shared/payment-badge";

type TimelineGridProps = {
  initialData: TimelineData;
  initialDate: string;
};

type PopoverState = {
  resourceId: string;
  resourceName: string;
  startTime: string;
  pricePerHour: number | null;
  maxEndTime: string;
} | null;

/** Имя/цена ресурса для карточки, открытой из недельного вида (ресурс может не быть в дневных данных). */
type ResourceOverride = { name: string; pricePerHour: number | null } | null;

// Дефолт на случай пустого grid — реальные границы берутся из data.hours
// (уже посчитаны бэкендом из настроек модуля, #434).
const FALLBACK_OPEN_HOUR = 8;
const FALLBACK_CLOSE_HOUR = 23;

function getMoscowHour(d: Date): number {
  return getMoscowHourUnified(d);
}

function getMoscowMinute(d: Date): number {
  return d.getMinutes(); // minutes are timezone-independent (Moscow is exact +3h)
}

function getMoscowDateStr(d: Date): string {
  return toISODate(d);
}

function parseMoscowDatetime(date: string, hour: number): Date {
  return new Date(`${date}T${hour.toString().padStart(2, "0")}:00:00+03:00`);
}

export function TimelineGrid({ initialData, initialDate }: TimelineGridProps) {
  const [date, setDate] = useState(initialDate);
  const [data, setData] = useState(initialData);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const timelineRequest = useRef(0);
  const [popover, setPopover] = useState<PopoverState>(null);
  const [selectedBooking, setSelectedBooking] = useState<TimelineBooking | null>(null);
  const [selectedResourceOverride, setSelectedResourceOverride] = useState<ResourceOverride>(null);
  const [currentHourOffset, setCurrentHourOffset] = useState<number | null>(null);
  const [showPrint, setShowPrint] = useState(false);
  // Вид «День / Неделя» — локальное состояние, без ?view= в URL (US-5, ADR §3).
  const [view, setView] = useState<ScheduleView>("day");
  const [weekRefreshKey, setWeekRefreshKey] = useState(0);
  const gridRef = useRef<HTMLDivElement>(null);

  const hours = data.hours;
  // Границы сетки — из data.hours (посчитаны бэкендом из Module.config), а не
  // захардкожены: `hours` = ["08:00", ..., "22:00"] → openHour=8, closeHour=23.
  const openHour = hours.length > 0 ? parseInt(hours[0].split(":")[0], 10) : FALLBACK_OPEN_HOUR;
  const closeHour =
    hours.length > 0 ? parseInt(hours[hours.length - 1].split(":")[0], 10) + 1 : FALLBACK_CLOSE_HOUR;

  // Update current time marker every minute
  useEffect(() => {
    function updateNowMarker() {
      const now = new Date();
      const today = getMoscowDateStr(now);
      if (date !== today) {
        setCurrentHourOffset(null);
        return;
      }
      const totalMinutes = getMoscowHour(now) * 60 + getMoscowMinute(now);
      const openMinutes = openHour * 60;
      const closeMinutes = closeHour * 60;
      if (totalMinutes < openMinutes || totalMinutes > closeMinutes) {
        setCurrentHourOffset(null);
        return;
      }
      setCurrentHourOffset(
        ((totalMinutes - openMinutes) / (closeMinutes - openMinutes)) * 100
      );
    }

    updateNowMarker();
    const interval = setInterval(updateNowMarker, 60_000);
    return () => clearInterval(interval);
  }, [date, openHour, closeHour]);

  const loadTimeline = useCallback(async (newDate: string) => {
    if (!newDate) return;
    const request = ++timelineRequest.current;
    updateUrlState({ date: newDate });
    setDate(newDate);
    setLoading(true);
    setLoadError(false);
    setSelectedBooking(null);
    setPopover(null);
    setSelectedResourceOverride(null);
    setShowPrint(false);
    try {
      const res = await fetch(`/api/ps-park/timeline?date=${newDate}`);
      const json = await res.json();
      if (res.ok === false || !json.success) throw new Error("Timeline unavailable");
      if (request === timelineRequest.current) setData(json.data);
    } catch {
      if (request === timelineRequest.current) setLoadError(true);
    } finally {
      if (request === timelineRequest.current) setLoading(false);
    }
  }, []);
  useScheduleUrl(date, initialDate, loadTimeline);

  function getBookingsForResource(resourceId: string): TimelineBooking[] {
    return data.bookings.filter((b) => b.resourceId === resourceId);
  }

  function getBookingStyle(booking: TimelineBooking) {
    const start = new Date(booking.startTime);
    const end = new Date(booking.endTime);
    const startHour = getMoscowHour(start) + getMoscowMinute(start) / 60;
    const endHour = getMoscowHour(end) + getMoscowMinute(end) / 60;
    const totalHours = closeHour - openHour;
    const left = ((startHour - openHour) / totalHours) * 100;
    const width = ((endHour - startHour) / totalHours) * 100;
    return { left: `${left}%`, width: `${width}%` };
  }

  function isSlotFree(resourceId: string, hour: number): boolean {
    const slotStart = parseMoscowDatetime(date, hour);
    const slotEnd = parseMoscowDatetime(date, hour + 1);
    return !data.bookings.some(
      (b) =>
        b.resourceId === resourceId &&
        new Date(b.startTime) < slotEnd &&
        new Date(b.endTime) > slotStart
    );
  }

  function getMaxEndTime(resourceId: string, clickedHour: number): string {
    const clickedStart = parseMoscowDatetime(date, clickedHour);
    const nextBooking = data.bookings
      .filter((b) => b.resourceId === resourceId && new Date(b.startTime) > clickedStart)
      .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())[0];
    if (!nextBooking) return `${closeHour.toString().padStart(2, "0")}:00`;
    const t = new Date(nextBooking.startTime);
    return `${getMoscowHour(t).toString().padStart(2, "0")}:${getMoscowMinute(t).toString().padStart(2, "0")}`;
  }

  function handleSlotClick(resourceId: string, hour: number) {
    if (!isSlotFree(resourceId, hour)) return;
    const resource = data.resources.find((r) => r.id === resourceId);
    if (!resource) return;

    setPopover({
      resourceId,
      resourceName: resource.name,
      startTime: `${hour.toString().padStart(2, "0")}:00`,
      pricePerHour: resource.pricePerHour ? Number(resource.pricePerHour) : null,
      maxEndTime: getMaxEndTime(resourceId, hour),
    });
  }

  function handleBookingCreated() {
    setPopover(null);
    loadTimeline(date);
  }

  function handleBookingClick(booking: TimelineBooking, e: React.MouseEvent) {
    e.stopPropagation();
    setSelectedResourceOverride(null);
    setSelectedBooking(selectedBooking?.id === booking.id ? null : booking);
    setPopover(null);
  }

  // Недельный вид: та же карточка брони (US-5 AC-3) — WeekTimelineBooking
  // структурно расширяет TimelineBooking (плюс `date`), адаптер не нужен.
  function handleWeekBookingClick(booking: WeekTimelineBooking, resource: WeekTimelineResource) {
    setSelectedResourceOverride({ name: resource.name, pricePerHour: resource.pricePerHour });
    setSelectedBooking(selectedBooking?.id === booking.id ? null : booking);
    setPopover(null);
  }

  // Клик по свободной ячейке недели → дневной вид на этот день (US-5 AC-6).
  // Открытая из недели карточка закрывается: иначе она «переезжает» в день
  // с чужой датой (находка QA 2026-09-03).
  function handleWeekEmptyCellClick(day: string) {
    setSelectedBooking(null);
    setSelectedResourceOverride(null);
    setView("day");
    void loadTimeline(day);
  }

  function handleBookingStatusChanged() {
    setSelectedBooking(null);
    setSelectedResourceOverride(null);
    loadTimeline(date);
    setWeekRefreshKey((k) => k + 1);
  }

  function getResourceName(resourceId: string): string {
    return data.resources.find((r) => r.id === resourceId)?.name ?? "—";
  }

  function getResourcePrice(resourceId: string): number | null {
    const r = data.resources.find((r) => r.id === resourceId);
    return r?.pricePerHour ? Number(r.pricePerHour) : null;
  }

  // Check if a booking is currently active (happening right now)
  function isActiveNow(booking: TimelineBooking): boolean {
    const now = new Date();
    return (
      booking.status === "CONFIRMED" &&
      new Date(booking.startTime) <= now &&
      new Date(booking.endTime) > now
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
        {view === "day" ? (
          <DateNavigator currentDate={date} onChange={loadTimeline} />
        ) : (
          <span className="text-sm text-zinc-500">Неделя · клик по свободной ячейке откроет день</span>
        )}
        <div className="flex items-center gap-3">
          {view === "day" && loading && (
            <span className="text-xs text-zinc-400 animate-pulse">
              Загрузка...
            </span>
          )}
          {view === "day" && (
            <button
              type="button"
              onClick={() => setShowPrint(true)}
              disabled={loading || loadError}
              className="text-xs text-zinc-500 hover:text-zinc-700 font-medium transition-colors"
            >
              Печать
            </button>
          )}
          <ScheduleViewToggle view={view} onChange={setView} />
        </div>
      </div>

      {view === "week" && (
        <WeekScheduleGrid
          moduleSlug="ps-park"
          resourceLabel="Стол"
          unitLabel="игр."
          countMetaKey="playerCount"
          initialDate={date}
          selectedBookingId={selectedBooking?.id ?? null}
          refreshKey={weekRefreshKey}
          onBookingClick={handleWeekBookingClick}
          onEmptyCellClick={handleWeekEmptyCellClick}
        />
      )}

      {view === "day" && loadError && (
        <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <p>Не удалось загрузить расписание на выбранную дату.</p>
          <button onClick={() => loadTimeline(date)} className="mt-2 underline">Повторить загрузку</button>
        </div>
      )}

      {view === "day" && !loading && !loadError && (
      <div className="rounded-xl border border-zinc-200 overflow-hidden" ref={gridRef}>
        {/* Header row: hours */}
        <div className="flex border-b border-zinc-200 bg-zinc-50">
          <div className="w-36 min-w-[144px] shrink-0 px-3 py-2 text-xs font-medium text-zinc-500 border-r border-zinc-200">
            Стол
          </div>
          <div className="flex-1 relative overflow-x-auto">
            <div className="flex min-w-[900px]">
              {hours.map((h) => (
                <div
                  key={h}
                  className="flex-1 px-1 py-2 text-center text-xs font-medium text-zinc-500 border-r border-zinc-100 last:border-r-0"
                >
                  {h}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Resource rows */}
        {data.resources.map((resource) => {
          const bookings = getBookingsForResource(resource.id);
          return (
            <div key={resource.id} className="flex border-b border-zinc-100 last:border-b-0 group">
              {/* Resource label */}
              <div className="w-36 min-w-[144px] shrink-0 px-3 py-3 border-r border-zinc-200 bg-white">
                <div className="text-sm font-medium text-zinc-900 leading-tight">
                  {resource.name}
                </div>
                <div className="text-xs text-zinc-400 mt-0.5">
                  {resource.capacity && `${resource.capacity} игр.`}
                  {resource.capacity && resource.pricePerHour && " · "}
                  {resource.pricePerHour && `${Number(resource.pricePerHour)} ₽/ч`}
                </div>
              </div>

              {/* Timeline cells */}
              <div className="flex-1 relative overflow-x-auto">
                <div className="relative min-w-[900px] h-16">
                  {/* Hour grid lines + clickable slots */}
                  <div className="absolute inset-0 flex">
                    {hours.map((h) => {
                      const hour = parseInt(h.split(":")[0], 10);
                      const free = isSlotFree(resource.id, hour);
                      return (
                        <div
                          key={h}
                          onClick={() => free && handleSlotClick(resource.id, hour)}
                          className={`flex-1 border-r border-zinc-50 last:border-r-0 transition-colors ${
                            free
                              ? "cursor-pointer hover:bg-emerald-50/50"
                              : ""
                          }`}
                        />
                      );
                    })}
                  </div>

                  {/* Booking blocks */}
                  {bookings.map((booking) => {
                    const style = getBookingStyle(booking);
                    const active = isActiveNow(booking);
                    const isPending = booking.status === "PENDING";
                    const isSelected = selectedBooking?.id === booking.id;
                    const meta = booking.metadata as Record<string, unknown> | null;
                    const playerCount = meta?.playerCount as number | undefined;

                    return (
                      <div
                        key={booking.id}
                        className={`absolute top-1 bottom-1 rounded-lg px-2 py-1 overflow-hidden text-xs leading-tight transition-all cursor-pointer select-none ${
                          isSelected
                            ? "bg-blue-100 border-2 border-blue-500 shadow-md ring-2 ring-blue-300/50 z-20"
                            : active
                            ? "bg-emerald-100 border-2 border-emerald-400 shadow-sm hover:shadow-md hover:brightness-95"
                            : isPending
                            ? "bg-amber-50 border border-dashed border-amber-300 hover:bg-amber-100/70"
                            : "bg-emerald-50 border border-emerald-200 hover:bg-emerald-100/70"
                        }`}
                        style={style}
                        title={`${booking.clientName ?? "—"} · Нажмите для подробностей`}
                        onClick={(e) => handleBookingClick(booking, e)}
                      >
                        <div className="flex items-center gap-1">
                          {active && (
                            <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                          )}
                          <span className="font-medium text-zinc-900 truncate">
                            {booking.clientName ?? "—"}
                          </span>
                          <PaymentDot booking={booking} />
                        </div>
                        {playerCount && (
                          <span className="text-zinc-500">{playerCount} игр.</span>
                        )}
                      </div>
                    );
                  })}

                  {/* Current time marker */}
                  {currentHourOffset !== null && (
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-red-400 z-10 pointer-events-none"
                      style={{ left: `${currentHourOffset}%` }}
                    >
                      <div className="absolute -top-1 -left-1 w-2.5 h-2.5 rounded-full bg-red-400" />
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {data.resources.length === 0 && (
          <div className="px-4 py-8 text-center text-sm text-zinc-400">
            Нет активных столов
          </div>
        )}
      </div>
      )}

      {/* Booking detail card */}
      {selectedBooking && (
        <BookingDetailCard
          booking={selectedBooking}
          resourceName={selectedResourceOverride?.name ?? getResourceName(selectedBooking.resourceId)}
          pricePerHour={
            selectedResourceOverride ? selectedResourceOverride.pricePerHour : getResourcePrice(selectedBooking.resourceId)
          }
          isActiveNow={isActiveNow(selectedBooking)}
          onClose={() => setSelectedBooking(null)}
          onStatusChanged={handleBookingStatusChanged}
        />
      )}

      {/* Quick booking popover */}
      {popover && (
        <QuickBookingPopover
          resourceId={popover.resourceId}
          resourceName={popover.resourceName}
          date={date}
          startTime={popover.startTime}
          maxEndTime={popover.maxEndTime}
          pricePerHour={popover.pricePerHour}
          minBookingHours={data.minBookingHours}
          onClose={() => setPopover(null)}
          onCreated={handleBookingCreated}
        />
      )}

      {showPrint && (
        <PrintDaySheet
          moduleSlug="ps-park"
          title="Плей Парк"
          resourceLabel="Стол"
          date={date}
          onClose={() => setShowPrint(false)}
        />
      )}
    </div>
  );
}
