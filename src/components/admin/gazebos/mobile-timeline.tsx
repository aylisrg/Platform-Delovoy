"use client";
import { useScheduleUrl } from "@/hooks/use-schedule-url";
import { useTimelineData } from "@/hooks/use-timeline-data";

import { useCallback, useMemo, useState } from "react";
import { DateNavigator } from "@/components/admin/shared/date-navigator";
import { GazeboMobileBookingSheet } from "./mobile-booking-sheet";
import { GazeboBookingDetailCard } from "./booking-detail-card";
import {
  generateHalfHourSlots,
  getMaxEndFromBookings,
  isSlotFree,
  layoutBlocks,
  parseHHMM,
} from "@/lib/booking-time";
import type { TimelineData, TimelineBooking } from "@/modules/gazebos/types";
import { getResourcePricing, type ResourcePricing } from "@/modules/gazebos/pricing";
import { formatTime } from "@/lib/format";
import { PaymentDot } from "@/components/admin/shared/payment-badge";
import {
  CLEANING_HATCH_STYLE,
  deriveCleaningBlocks,
  formatCleaningDuration,
} from "@/lib/cleaning-blocks";

// Запасные границы — только если бэкенд не прислал часы (пустой data.hours).
const FALLBACK_OPEN_HHMM = "08:00";
const FALLBACK_CLOSE_HHMM = "23:00";

function toHHMM(iso: string): string {
  return formatTime(iso);
}

type SlotState = {
  resourceId: string;
  resourceName: string;
  startTime: string;
  maxEndTime: string;
  pricePerHour: number | null;
  pricing: ResourcePricing | null;
} | null;

type Props = {
  initialData: TimelineData;
  initialDate: string;
};

export function GazeboMobileTimeline({ initialData, initialDate }: Props) {
  const { date, data, loading, loadError, ready, load } =
    useTimelineData("/api/gazebos/timeline", initialData, initialDate);
  const [slot, setSlot] = useState<SlotState>(null);
  const [selectedBooking, setSelectedBooking] =
    useState<TimelineBooking | null>(null);
  const [chosenResourceId, setSelectedResourceId] = useState<string | null>(null);
  // Выбранной беседки может не быть в другом дне — тогда показываем первую.
  const selectedResourceId = data.resources.some((r) => r.id === chosenResourceId)
    ? chosenResourceId
    : (data.resources[0]?.id ?? null);

  // Границы ленты — из data.hours (бэкенд считает их из Module.config), а не
  // из дефолтов booking-time (08:00–23:00, они от Плей Парка). Раньше мобильная
  // админка предлагала менеджеру слоты вне часов работы беседок: до включения
  // проверки часов такие брони проходили, теперь сервер бы их отклонял.
  const openHHMM = data.hours[0] ?? FALLBACK_OPEN_HHMM;
  const closeHHMM = data.hours.length
    ? `${String(parseInt(data.hours[data.hours.length - 1].split(":")[0], 10) + 1).padStart(2, "0")}:00`
    : FALLBACK_CLOSE_HHMM;
  const slots = generateHalfHourSlots(openHHMM, closeHHMM);

  const loadTimeline = useCallback((newDate: string) => {
    setSelectedBooking(null);
    setSlot(null);
    return load(newDate);
  }, [load]);
  useScheduleUrl(date, initialDate, loadTimeline);

  function getResourceBookings(resourceId: string) {
    return data.bookings
      .filter((b) => b.resourceId === resourceId)
      .map((b) => ({
        id: b.id,
        booking: b,
        startHHMM: toHHMM(b.startTime),
        endHHMM: toHHMM(b.endTime),
      }));
  }

  // Блоки «Уборка» (#1091): как в дневном виде десктопа (#1085), обрезаются
  // закрытием дня и началом следующей брони.
  const cleaningBlocks = deriveCleaningBlocks(
    data.bookings,
    data.cleaningBufferMinutes,
    new Date(`${date}T${closeHHMM === "24:00" ? "23:59" : closeHHMM}:00+03:00`),
  );

  const selectedResource = useMemo(
    () => data.resources.find((r) => r.id === selectedResourceId) ?? null,
    [data.resources, selectedResourceId],
  );

  function handleSlotClick(resourceId: string, startHHMM: string) {
    const bookings = getResourceBookings(resourceId).map((b) => ({
      startHHMM: b.startHHMM,
      endHHMM: b.endHHMM,
    }));
    if (!isSlotFree(startHHMM, bookings)) return;
    const resource = data.resources.find((r) => r.id === resourceId);
    if (!resource) return;
    const pricePerHour = resource.pricePerHour
      ? Number(resource.pricePerHour)
      : null;
    setSlot({
      resourceId,
      resourceName: resource.name,
      startTime: startHHMM,
      maxEndTime: getMaxEndFromBookings(startHHMM, bookings, closeHHMM),
      pricePerHour,
      pricing: getResourcePricing(resource.metadata, pricePerHour, date),
    });
  }

  function handleCreated() {
    setSlot(null);
    loadTimeline(date);
  }

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <DateNavigator currentDate={date} onChange={loadTimeline} />
        {loading && (
          <span className="text-xs text-zinc-400 animate-pulse whitespace-nowrap">
            Загрузка...
          </span>
        )}
      </div>

      {loadError && (
        <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <p>Не удалось загрузить расписание на выбранную дату.</p>
          <button onClick={() => loadTimeline(date)} className="mt-2 underline">Повторить загрузку</button>
        </div>
      )}

      {ready && (data.resources.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-200 p-6 text-center text-sm text-zinc-400">
          Нет активных беседок
        </div>
      ) : (
        <>
          {/* Селектор беседки — одна колонка за раз, чтобы вертикальный день
              был читаемым на телефоне. */}
          <div className="mb-3 flex gap-2 overflow-x-auto pb-1 snap-x">
            {data.resources.map((resource) => {
              const active = resource.id === selectedResourceId;
              const count = data.bookings.filter(
                (b) => b.resourceId === resource.id,
              ).length;
              return (
                <button
                  key={resource.id}
                  type="button"
                  onClick={() => setSelectedResourceId(resource.id)}
                  className={`shrink-0 snap-start rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${
                    active
                      ? "border-blue-600 bg-blue-600 text-white"
                      : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300"
                  }`}
                >
                  {resource.name}
                  {count > 0 && (
                    <span
                      className={`ml-1.5 text-xs ${
                        active ? "text-blue-100" : "text-zinc-400"
                      }`}
                    >
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {selectedResource && (
            <div className="rounded-xl border border-zinc-200 bg-white shadow-sm overflow-hidden">
              <div className="flex items-center justify-between border-b border-zinc-100 px-3 py-2.5">
                <p className="text-sm font-semibold text-zinc-900">
                  {selectedResource.name}
                </p>
                <p className="text-xs text-zinc-500">
                  {selectedResource.capacity && `${selectedResource.capacity} чел.`}
                  {selectedResource.capacity &&
                    selectedResource.pricePerHour &&
                    " · "}
                  {selectedResource.pricePerHour &&
                    `${Number(selectedResource.pricePerHour)} ₽/ч`}
                </p>
              </div>

              {/* Вертикальная лента дня: время сверху вниз, без горизонтального
                  скролла. Свободный час — тап создаёт бронь; занятый блок — тап
                  открывает детали. */}
              <ul className="divide-y divide-zinc-50">
                {(() => {
                  const resourceBookings = getResourceBookings(
                    selectedResource.id,
                  );
                  const bookingsHHMM = resourceBookings.map((b) => ({
                    startHHMM: b.startHHMM,
                    endHHMM: b.endHHMM,
                  }));
                  const resourceCleaning = cleaningBlocks
                    .filter((c) => c.resourceId === selectedResource.id)
                    .map((c) => ({
                      ...c,
                      startHHMM: toHHMM(c.startTime),
                      endHHMM: toHHMM(c.endTime),
                    }));
                  // Бронь важнее уборки: слот, который задевают обе, — её.
                  const bookingSlots = layoutBlocks(slots, resourceBookings);
                  const cleaningSlots = layoutBlocks(
                    slots.filter((s) => !bookingSlots.has(s)),
                    resourceCleaning,
                  );
                  return slots.map((s) => {
                    const startingBookings = bookingSlots.get(s);
                    if (startingBookings) return startingBookings.map((activeBooking) => {
                      const isPending =
                        activeBooking.booking.status === "PENDING";
                      const spanSlots = Math.max(
                        1,
                        Math.round(
                          (parseHHMM(activeBooking.endHHMM) -
                            parseHHMM(activeBooking.startHHMM)) /
                            30,
                        ),
                      );
                      return (
                        <li key={activeBooking.id}>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedBooking(activeBooking.booking)
                            }
                            style={{ minHeight: `${spanSlots * 40}px` }}
                            className={`flex w-full items-center gap-3 px-3 py-2 text-left ${
                              isPending
                                ? "bg-amber-50"
                                : "bg-emerald-50"
                            }`}
                          >
                            <span className="w-24 shrink-0 text-xs font-medium tabular-nums text-zinc-500">
                              {activeBooking.startHHMM}–{activeBooking.endHHMM}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5">
                                <span className="min-w-0 truncate text-sm font-semibold text-zinc-900">
                                  {activeBooking.booking.clientName ?? "Без имени"}
                                </span>
                                {/* Оплата видна прямо в ленте: до этого на
                                    телефоне признака не было вовсе. */}
                                <PaymentDot booking={activeBooking.booking} />
                              </span>
                              <span
                                className={`text-xs font-medium ${
                                  isPending
                                    ? "text-amber-700"
                                    : "text-emerald-700"
                                }`}
                              >
                                {isPending ? "Ожидает" : "Подтверждена"}
                              </span>
                            </span>
                            <span className="shrink-0 text-zinc-300">›</span>
                          </button>
                        </li>
                      );
                    });

                    const startingCleaning = cleaningSlots.get(s);
                    if (startingCleaning) return startingCleaning.map((clean) => {
                      const parent = resourceBookings.find(
                        (b) => b.id === clean.bookingId,
                      );
                      const spanSlots = Math.max(
                        1,
                        Math.round(
                          (parseHHMM(clean.endHHMM) - parseHHMM(clean.startHHMM)) / 30,
                        ),
                      );
                      return (
                        <li key={`cleaning-${clean.bookingId}`}>
                          <button
                            type="button"
                            data-testid={`mobile-cleaning-${clean.bookingId}`}
                            aria-label="Уборка после брони, открыть бронь"
                            onClick={() =>
                              parent && setSelectedBooking(parent.booking)
                            }
                            style={{
                              ...CLEANING_HATCH_STYLE,
                              minHeight: `${spanSlots * 40}px`,
                            }}
                            className="flex w-full items-center gap-3 border-l-2 border-dashed border-zinc-300 bg-zinc-100 px-3 py-2 text-left"
                          >
                            <span className="w-24 shrink-0 text-xs font-medium tabular-nums text-zinc-500">
                              {clean.startHHMM}–{clean.endHHMM}
                            </span>
                            <span className="text-sm font-medium text-zinc-500">
                              <span aria-hidden="true">🧹 </span>
                              Уборка · {formatCleaningDuration(clean.minutes)}
                            </span>
                          </button>
                        </li>
                      );
                    });

                    const free = isSlotFree(s, bookingsHHMM);
                    return (
                      <li key={s}>
                        <button
                          type="button"
                          disabled={!free}
                          onClick={() => handleSlotClick(selectedResource.id, s)}
                          className={`flex h-10 w-full items-center gap-3 px-3 text-left text-sm transition-colors ${
                            free
                              ? "text-zinc-600 hover:bg-blue-50 active:bg-blue-100"
                              : "cursor-not-allowed text-zinc-300"
                          }`}
                        >
                          <span className="w-24 shrink-0 text-xs font-medium tabular-nums text-zinc-400">
                            {s}
                          </span>
                          {free && (
                            <span className="text-xs text-blue-600">
                              + Забронировать
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  });
                })()}
              </ul>
            </div>
          )}
        </>
      ))}

      {slot && (
        <GazeboMobileBookingSheet
          open={true}
          onClose={() => setSlot(null)}
          onCreated={handleCreated}
          resourceId={slot.resourceId}
          resourceName={slot.resourceName}
          date={date}
          startTime={slot.startTime}
          maxEndTime={slot.maxEndTime}
          pricePerHour={slot.pricePerHour}
          pricing={slot.pricing}
          minBookingHours={data.minBookingHours}
          openTime={openHHMM}
          closeTime={closeHHMM}
        />
      )}

      {selectedBooking && (
        <GazeboBookingDetailCard
          key={selectedBooking.id}
          booking={selectedBooking}
          resourceName={
            data.resources.find((r) => r.id === selectedBooking.resourceId)
              ?.name ?? "—"
          }
          pricePerHour={(() => {
            const r = data.resources.find(
              (r) => r.id === selectedBooking.resourceId,
            );
            return r?.pricePerHour ? Number(r.pricePerHour) : null;
          })()}
          isActiveNow={false}
          onClose={() => setSelectedBooking(null)}
          onStatusChanged={() => {
            setSelectedBooking(null);
            loadTimeline(date);
          }}
        />
      )}
    </div>
  );
}
