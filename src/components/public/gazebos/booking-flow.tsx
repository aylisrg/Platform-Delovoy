"use client";

import { DurationPicker } from "@/components/public/booking/duration-picker";
import { useState, useCallback, useRef, useEffect } from "react";
import { useSession } from "next-auth/react";
import { reachGoal } from "@/lib/metrika";
import { sendFunnelBeacon } from "@/lib/funnel-beacon";
import { Toast } from "@/components/ui/toast";
import { AuthModal } from "@/components/ui/auth-modal";
import {
  InventoryItemPicker,
  itemsToPayload,
  type BookingItem,
  type ResolvedBookingItem,
} from "@/components/inventory-item-picker";
import { pickRandom, TOAST_BOOKING_SUCCESS } from "@/lib/easter-eggs";
import { formatDate as formatDateUnified } from "@/lib/format";
import { OfferAcceptance, type SummaryLine } from "@/components/public/offer-acceptance";
import {
  calcBookingPrice,
  freeHoursToFullDay,
  type ResourcePricing,
} from "@/modules/gazebos/pricing";
import { CleaningBufferHint } from "@/components/public/booking/cleaning-buffer-hint";
import { PRESELECT_EVENT } from "@/components/public/gazebos/booking-cta";

type TimeSlot = {
  startTime: string;
  endTime: string;
  isAvailable: boolean;
};

type ResourceAvailability = {
  date: string;
  resource: {
    id: string;
    name: string;
    pricePerHour: string | number | null;
    capacity: number | null;
  };
  slots: TimeSlot[];
  pricing: ResourcePricing | null;
};

type BookingStep = "date" | "slots" | "form" | "done";

const ACCENT = "#16A34A";

export function BookingFlow() {
  const { data: session, status: sessionStatus } = useSession();
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [step, setStep] = useState<BookingStep>("date");
  const [date, setDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [availability, setAvailability] = useState<ResourceAvailability[]>([]);
  const [minBookingHours, setMinBookingHours] = useState(4);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedResourceId, setSelectedResourceId] = useState<string | null>(null);
  const [selectedSlots, setSelectedSlots] = useState<string[]>([]);
  const [guestCount, setGuestCount] = useState("");
  const [comment, setComment] = useState("");
  const [selectedItems, setSelectedItems] = useState<BookingItem[]>([]);
  const [resolvedItems, setResolvedItems] = useState<ResolvedBookingItem[]>([]);
  const [guestName, setGuestName] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: "success" | "error"; visible: boolean }>({
    message: "", type: "success", visible: false,
  });
  const slotSelectedFired = useRef(false);
  // Беседка, выбранная кнопкой на карточке (#1085): показываем её первой.
  const [preferredResourceId, setPreferredResourceId] = useState<string | null>(null);

  useEffect(() => {
    function onPreselect(e: Event) {
      const id = (e as CustomEvent<{ resourceId?: string }>).detail?.resourceId;
      if (id) setPreferredResourceId(id);
    }
    window.addEventListener(PRESELECT_EVENT, onPreselect);
    return () => window.removeEventListener(PRESELECT_EVENT, onPreselect);
  }, []);

  const isAuthenticated = sessionStatus === "authenticated" && !!session?.user;

  // First-party воронка (US-1 эпика #583, ADR 2026-09-16) — раз за визит.
  function trackSlotSelected() {
    if (slotSelectedFired.current) return;
    slotSelectedFired.current = true;
    sendFunnelBeacon("gazebos", "slot_selected");
  }

  const showToast = useCallback((message: string, type: "success" | "error") => {
    setToast({ message, type, visible: true });
  }, []);

  async function loadAvailability() {
    setLoading(true);
    setError(null);
    setSelectedResourceId(null);
    setSelectedSlots([]);
    try {
      const res = await fetch(`/api/gazebos/availability?date=${date}`);
      const data = await res.json();
      if (data.success) {
        setAvailability(data.data.resources ?? data.data);
        setMinBookingHours(data.data.minBookingHours ?? 4);
        setStep("slots");
      } else {
        setError(data.error?.message ?? "Ошибка загрузки");
      }
    } catch {
      setError("Не удалось загрузить данные");
    } finally {
      setLoading(false);
    }
  }

  function toggleSlot(resourceId: string, slotStart: string) {
    trackSlotSelected();
    if (selectedResourceId && selectedResourceId !== resourceId) {
      setSelectedResourceId(resourceId);
      setSelectedSlots([slotStart]);
      return;
    }
    setSelectedResourceId(resourceId);
    setSelectedSlots((prev) => {
      if (prev.includes(slotStart)) {
        const idx = prev.indexOf(slotStart);
        if (idx === 0 || idx === prev.length - 1) return prev.filter((s) => s !== slotStart);
        return prev.slice(0, idx);
      }
      if (prev.length === 0) return [slotStart];
      const allSlots = getAvailableSlots(resourceId);
      const sortedSelected = [...prev].sort();
      const firstIdx = allSlots.indexOf(sortedSelected[0]);
      const lastIdx = allSlots.indexOf(sortedSelected[sortedSelected.length - 1]);
      const newIdx = allSlots.indexOf(slotStart);
      if (newIdx === firstIdx - 1 || newIdx === lastIdx + 1) return [...prev, slotStart].sort();
      return [slotStart];
    });
  }

  /**
   * Выкуп беседки на весь рабочий день одним кликом.
   *
   * Берём ВСЕ слоты дня, а не только свободные: при дырке посередине набор
   * свернулся бы в диапазон поверх чужой брони и сервер ответил бы
   * BOOKING_CONFLICT. Поэтому кнопка активна только на полностью свободном дне.
   */
  function selectFullDay(resourceId: string, slotStarts: string[]) {
    trackSlotSelected();
    setSelectedResourceId(resourceId);
    setSelectedSlots((prev) =>
      selectedResourceId === resourceId && prev.length === slotStarts.length
        ? []
        : [...slotStarts]
    );
  }

  function getAvailableSlots(resourceId: string): string[] {
    return availability.find((a) => a.resource.id === resourceId)
      ?.slots.map((s) => s.startTime) ?? [];
  }

  function getSelectedResource() {
    return availability.find((a) => a.resource.id === selectedResourceId);
  }

  function getTimeRange() {
    if (selectedSlots.length === 0 || !selectedResourceId) return null;
    const sorted = [...selectedSlots].sort();
    const resource = availability.find((a) => a.resource.id === selectedResourceId);
    if (!resource) return null;
    const lastSlot = resource.slots.find((s) => s.startTime === sorted[sorted.length - 1]);
    return { startTime: sorted[0], endTime: lastSlot?.endTime ?? sorted[sorted.length - 1] };
  }

  function getPriceBreakdown() {
    const resource = getSelectedResource();
    const hours = selectedSlots.length;
    if (!resource || hours === 0) return null;
    const pricing = resource.pricing;
    // Один расчёт с сервером: раньше формула потолка была скопирована сюда
    // посимвольно и могла разъехаться с pricing.ts.
    if (pricing) return calcBookingPrice(pricing, hours);
    // Fallback for resources without priceList
    if (!resource.resource.pricePerHour) return null;
    const rate = Number(resource.resource.pricePerHour);
    const total = hours * rate;
    return {
      hours,
      hourRate: rate,
      dayRate: 0,
      isWeekend: false,
      hourlyTotal: total,
      total,
      appliedDayRate: false,
      savings: 0,
    };
  }

  async function submitBooking(acceptance: {
    acceptMarketing: boolean;
    offerVersionSlug: string;
  }) {
    const timeRange = getTimeRange();
    if (!selectedResourceId || !timeRange) return;
    setSubmitting(true);
    reachGoal("gazebo_booking_submit");
    try {
      const res = await fetch("/api/gazebos/book", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resourceId: selectedResourceId,
          date,
          startTime: timeRange.startTime,
          endTime: timeRange.endTime,
          ...(guestCount && { guestCount: parseInt(guestCount, 10) }),
          ...(comment && { comment }),
          items: itemsToPayload(selectedItems),
          ...(!isAuthenticated && {
            guestName: guestName.trim(),
            guestPhone: guestPhone.trim(),
            email: guestEmail.trim(),
          }),
          // Акцепт: отметка, редакция, которую видел клиент, и отдельное
          // согласие на рекламу. IP и user-agent проставит сервер.
          acceptOffer: true,
          offerVersionSlug: acceptance.offerVersionSlug,
          acceptMarketing: acceptance.acceptMarketing,
        }),
      });
      const data = await res.json();
      if (data.success) {
        reachGoal("gazebo_booking_success");
        // Онлайн-оплата включена → уводим на страницу оплаты ЮKassa.
        // Бронь подтвердится автоматически после успешного платежа.
        if (data.data?.payment?.confirmationUrl) {
          showToast("Переходим к оплате…", "success");
          window.location.href = data.data.payment.confirmationUrl;
          return;
        }
        setStep("done");
        showToast(pickRandom(TOAST_BOOKING_SUCCESS), "success");
      } else {
        showToast(data.error?.message ?? "Ошибка при бронировании", "error");
      }
    } catch {
      showToast("Не удалось отправить бронирование", "error");
    } finally {
      setSubmitting(false);
    }
  }

  function resetFlow() {
    setStep("date");
    setSelectedResourceId(null);
    setSelectedSlots([]);
    setGuestCount("");
    setComment("");
    setSelectedItems([]);
    setResolvedItems([]);
    setAvailability([]);
    setGuestName("");
    setGuestPhone("");
    setGuestEmail("");
  }

  const selectedResource = getSelectedResource();
  const timeRange = getTimeRange();
  const breakdown = getPriceBreakdown();
  const totalPrice = breakdown?.total ?? 0;

  // Выбран ли рабочий день целиком — от этого зависят подписи «весь день».
  const daySlotCount = selectedResource?.slots.length ?? 0;
  const isFullDay = daySlotCount > 0 && selectedSlots.length === daySlotCount;
  // Сколько часов можно добрать до полного дня бесплатно. Дневной тариф —
  // потолок цены, поэтому после точки безубыточности лишние часы стоят 0 ₽.
  // Это и закрывает «огрызок дня», который иначе уходит другому клиенту.
  const freeHours =
    selectedResource?.pricing &&
    !isFullDay &&
    selectedSlots.length > 0 &&
    selectedResource.slots.every((s) => s.isAvailable)
      ? freeHoursToFullDay(selectedResource.pricing, selectedSlots.length, daySlotCount)
      : 0;
  const itemsTotal = resolvedItems.reduce((sum, i) => sum + i.price * i.quantity, 0);
  const fmtRub = (n: number) => `${n.toLocaleString("ru-RU")} ₽`;

  /**
   * Сводка заказа построчно (ТЗ §5.1.1): аренда и каждая доп. услуга своей
   * строкой с ценой. Итог считает сам блок акцепта — из тех же чисел, что
   * уезжают на сервер.
   */
  function summaryLines(): SummaryLine[] {
    const lines: SummaryLine[] = [];
    if (selectedResource && timeRange) {
      lines.push({
        label: `${selectedResource.resource.name} · ${formatDate(date)} · ${timeRange.startTime}–${timeRange.endTime}`,
        value: "",
        muted: true,
      });
    }
    if (breakdown) {
      lines.push({
        label: breakdown.appliedDayRate
          ? `Аренда, дневной тариф (${breakdown.isWeekend ? "Пт–Вс" : "Пн–Чт"})`
          : `Аренда, ${breakdown.hours} ч × ${fmtRub(breakdown.hourRate)} (${breakdown.isWeekend ? "Пт–Вс" : "Пн–Чт"})`,
        value: fmtRub(breakdown.total),
      });
      if (breakdown.appliedDayRate && breakdown.savings > 0) {
        lines.push({
          label: "Экономия против почасового тарифа",
          value: `−${fmtRub(breakdown.savings)}`,
          muted: true,
        });
      }
    }
    for (const item of resolvedItems) {
      lines.push({
        label: `${item.name} × ${item.quantity} ${item.unit}`,
        value: fmtRub(item.price * item.quantity),
      });
    }
    return lines;
  }

  return (
    <>
      <AuthModal isOpen={showAuthModal} onClose={() => setShowAuthModal(false)} />
      <Toast
        message={toast.message}
        type={toast.type}
        isVisible={toast.visible}
        onClose={() => setToast((t) => ({ ...t, visible: false }))}
      />

      <div className="rounded-2xl border border-black/[0.08] overflow-hidden bg-white" data-testid="booking-flow">
        {/* Header */}
        <div className="px-6 py-5 border-b border-black/[0.04] flex items-center justify-between">
          <h2
            className="font-[family-name:var(--font-manrope)] font-semibold text-[#1d1d1f] text-xl"
            style={{ letterSpacing: "-0.4px" }}
          >
            Забронировать беседку
          </h2>
          <StepIndicator current={step} />
        </div>

        {/* Content */}
        <div className="px-6 py-6">

          {/* Step 1: Date */}
          {step === "date" && (
            <div className="space-y-5">
              <div>
                <p className="text-[#6e6e73] text-sm font-[family-name:var(--font-inter)]">
                  Выберите дату для бронирования
                </p>
                <p className="text-[#6e6e73] text-xs sm:text-sm font-[family-name:var(--font-inter)] mt-1">
                  Минимальное бронирование — {minBookingHours} часа подряд
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label
                    htmlFor="booking-date"
                    className="block text-[#6e6e73] text-xs font-[family-name:var(--font-inter)] mb-1.5"
                  >
                    Дата
                  </label>
                  <input
                    id="booking-date"
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    min={new Date().toISOString().split("T")[0]}
                    className="bg-white border border-black/[0.08] rounded-xl px-4 py-3 text-[#1d1d1f] text-sm font-[family-name:var(--font-inter)] focus:outline-none focus:border-[#0071e3] focus:ring-1 focus:ring-[#0071e3]/20 transition-colors"
                  />
                </div>
                <button
                  onClick={loadAvailability}
                  disabled={loading}
                  className="bg-[#0071e3] text-white font-medium text-sm py-3 px-6 rounded-full hover:bg-[#0077ED] transition-all disabled:opacity-50 font-[family-name:var(--font-inter)]"
                >
                  {loading ? "Загрузка..." : "Показать доступность"}
                </button>
              </div>
              {error && (
                <p className="text-red-500 text-xs font-[family-name:var(--font-inter)]">{error}</p>
              )}
            </div>
          )}

          {/* Step 2: Slots */}
          {step === "slots" && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-[#6e6e73] text-sm font-[family-name:var(--font-inter)]">
                  {formatDate(date)}
                </p>
                <button
                  onClick={() => setStep("date")}
                  className="text-[#0071e3] hover:text-[#0071e3]/80 text-xs font-[family-name:var(--font-inter)] transition-colors"
                >
                  изменить
                </button>
                <span className="text-xs font-medium px-2.5 py-0.5 rounded-full font-[family-name:var(--font-inter)] bg-amber-50 text-amber-700 border border-amber-200">
                  Минимум {minBookingHours} ч.
                </span>
              </div>

              <CleaningBufferHint className="text-[#6e6e73] font-[family-name:var(--font-inter)]" />

              {[...availability]
                .sort((a, b) =>
                  Number(b.resource.id === preferredResourceId) - Number(a.resource.id === preferredResourceId)
                )
                .map((item) => {
                const isSelected = selectedResourceId === item.resource.id;
                const hasAvailable = item.slots.some((s) => s.isAvailable);
                // Весь день доступен, только когда свободен весь день целиком —
                // иначе выбор лёг бы поверх чужой брони.
                const dayFullyFree =
                  item.slots.length > 0 && item.slots.every((s) => s.isAvailable);
                const firstBusy = item.slots.find((s) => !s.isAvailable)?.startTime;
                const dayStart = item.slots[0]?.startTime;
                const dayEnd = item.slots[item.slots.length - 1]?.endTime;
                const fullDayPrice = item.pricing
                  ? calcBookingPrice(item.pricing, item.slots.length).total
                  : null;
                const fullDayPicked =
                  isSelected && item.slots.length > 0 && selectedSlots.length === item.slots.length;

                return (
                  <div
                    key={item.resource.id}
                    data-testid={`resource-${item.resource.id}`}
                    data-preferred={item.resource.id === preferredResourceId ? "true" : undefined}
                    className={`rounded-2xl p-5 border transition-all ${
                      item.resource.id === preferredResourceId && !isSelected
                        ? "border-[#16A34A]/60 ring-2 ring-[#16A34A]/20"
                        : isSelected
                        ? "border-[#16A34A]/40 bg-[#16A34A]/[0.04]"
                        : "border-black/[0.06] hover:border-black/[0.12]"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2 mb-3">
                      <h3
                        className="font-[family-name:var(--font-manrope)] font-semibold text-[#1d1d1f] text-base"
                        style={{ letterSpacing: "-0.3px" }}
                      >
                        {item.resource.name}
                      </h3>
                      {item.resource.capacity && (
                        <span className="text-[#6e6e73] text-xs font-[family-name:var(--font-inter)]">
                          до {item.resource.capacity} чел.
                        </span>
                      )}
                      {item.pricing ? (
                        <span
                          className="text-xs font-medium px-2.5 py-0.5 rounded-full font-[family-name:var(--font-inter)]"
                          style={{ backgroundColor: `${ACCENT}20`, color: ACCENT }}
                          title={item.pricing.isWeekend ? "Тариф Пт-Вс" : "Тариф Пн-Чт"}
                        >
                          {item.pricing.hourRate.toLocaleString("ru-RU")} ₽/час
                          <span className="text-[10px] opacity-70 ml-1">
                            · {item.pricing.isWeekend ? "Пт–Вс" : "Пн–Чт"}
                          </span>
                        </span>
                      ) : item.resource.pricePerHour ? (
                        <span
                          className="text-xs font-medium px-2.5 py-0.5 rounded-full font-[family-name:var(--font-inter)]"
                          style={{ backgroundColor: `${ACCENT}20`, color: ACCENT }}
                        >
                          {Number(item.resource.pricePerHour)} ₽/час
                        </span>
                      ) : null}
                      {!hasAvailable && (
                        <span className="text-[#6e6e73] text-xs font-[family-name:var(--font-inter)] bg-[#f5f5f7] px-2.5 py-0.5 rounded-full">
                          Всё занято
                        </span>
                      )}
                    </div>

                    {item.slots.length > 0 && (
                      <button
                        disabled={!dayFullyFree}
                        onClick={() =>
                          selectFullDay(
                            item.resource.id,
                            item.slots.map((s) => s.startTime)
                          )
                        }
                        className={`w-full mb-3 rounded-xl px-4 py-3 min-h-[44px] text-sm font-medium transition-all font-[family-name:var(--font-inter)] border ${
                          fullDayPicked
                            ? "bg-[#16A34A] text-white border-[#16A34A] shadow-lg shadow-[#16A34A]/20"
                            : dayFullyFree
                              ? "bg-white text-[#1d1d1f] border-[#16A34A]/40 hover:border-[#16A34A]"
                              : "bg-[#f5f5f7]/50 text-[#1d1d1f]/30 border-black/[0.04] cursor-not-allowed"
                        }`}
                      >
                        Весь день · {dayStart}–{dayEnd}
                        {fullDayPrice !== null && ` · ${fmtRub(fullDayPrice)}`}
                        {!dayFullyFree && firstBusy && (
                          <span className="block text-xs font-normal mt-0.5">
                            занято с {firstBusy}
                          </span>
                        )}
                      </button>
                    )}

                    <DurationPicker key={`${date}-${item.resource.id}`} name={item.resource.name} slots={item.slots} selected={isSelected ? selectedSlots : []} durations={Array.from(new Set([minBookingHours, 6].filter((hours) => hours >= minBookingHours)))} onSelect={(slots) => { trackSlotSelected(); setSelectedResourceId(item.resource.id); setSelectedSlots(slots); }} />
                    <p className="mb-2 text-xs text-[#6e6e73]">Минимум {minBookingHours} ч. Можно уточнить время по часам:</p>
                    <div className="flex flex-wrap gap-2">
                      {item.slots.map((slot) => {
                        const isSlotSelected = isSelected && selectedSlots.includes(slot.startTime);
                        return (
                          <button
                            key={slot.startTime}
                            aria-pressed={isSlotSelected}
                            disabled={!slot.isAvailable}
                            onClick={() => toggleSlot(item.resource.id, slot.startTime)}
                            className={`rounded-lg px-3.5 py-2.5 min-h-[44px] text-sm font-medium transition-all font-[family-name:var(--font-inter)] ${
                              isSlotSelected
                                ? "bg-[#16A34A] text-white shadow-lg shadow-[#16A34A]/20"
                                : slot.isAvailable
                                  ? "bg-[#f5f5f7] text-[#1d1d1f]/70 border border-black/[0.06] hover:border-black/[0.12]"
                                  : "bg-[#f5f5f7]/50 text-[#1d1d1f]/20 cursor-not-allowed"
                            }`}
                          >
                            {slot.startTime}–{slot.endTime}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {/* Selection summary */}
              {selectedResourceId && selectedSlots.length > 0 && timeRange && (
                <div
                  className={`rounded-2xl p-4 border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
                    selectedSlots.length >= minBookingHours
                      ? "bg-[#16A34A]/[0.04] border-[#16A34A]/20"
                      : "bg-amber-50/60 border-amber-200"
                  }`}
                >
                  <div className="text-sm font-[family-name:var(--font-inter)]">
                    <span className="text-[#1d1d1f] font-medium">
                      {selectedResource?.resource.name}
                    </span>
                    <span className="text-[#6e6e73] mx-2">·</span>
                    <span className={selectedSlots.length < minBookingHours ? "text-amber-600 font-medium" : "text-[#6e6e73]"}>
                      {timeRange.startTime}–{timeRange.endTime}{" "}
                      {selectedSlots.length < minBookingHours
                        ? `(${selectedSlots.length} из ${minBookingHours} ч.)`
                        : isFullDay
                          ? "(весь день)"
                          : `(${selectedSlots.length} ч.)`}
                    </span>
                    {totalPrice > 0 && selectedSlots.length >= minBookingHours && (
                      <>
                        <span className="text-[#6e6e73] mx-2">·</span>
                        <span className="text-[#1d1d1f] font-semibold">{fmtRub(totalPrice)}</span>
                        {breakdown?.appliedDayRate && (
                          <span
                            className="ml-2 text-[10px] uppercase tracking-wide font-semibold px-2 py-0.5 rounded-full"
                            style={{ backgroundColor: `${ACCENT}20`, color: ACCENT }}
                          >
                            дневной тариф · −{fmtRub(breakdown.savings)}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                  {freeHours > 0 && selectedResource && (
                    <button
                      onClick={() =>
                        selectFullDay(
                          selectedResource.resource.id,
                          selectedResource.slots.map((s) => s.startTime)
                        )
                      }
                      className="w-full sm:w-auto text-xs font-medium px-4 py-2 rounded-full border border-[#16A34A]/40 text-[#16A34A] hover:bg-[#16A34A]/[0.06] transition-colors font-[family-name:var(--font-inter)]"
                    >
                      Ещё {freeHours} ч — бесплатно. Взять весь день →
                    </button>
                  )}
                  <button
                    onClick={() => setStep("form")}
                    disabled={selectedSlots.length < minBookingHours}
                    className="w-full sm:w-auto text-white text-sm font-medium px-5 py-2.5 rounded-full transition-all font-[family-name:var(--font-inter)] disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{
                      backgroundColor: selectedSlots.length >= minBookingHours ? ACCENT : "#9ca3af",
                    }}
                  >
                    {selectedSlots.length < minBookingHours
                      ? `Ещё ${minBookingHours - selectedSlots.length} ч.`
                      : "Продолжить →"}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Step 3: Form */}
          {step === "form" && selectedResource && timeRange && (
            <div className="space-y-5">
              {/* Параметры брони. Цены — ниже, в сводке над кнопкой оплаты:
                  итог должен считаться там же, где клиент подтверждает заказ. */}
              <div className="rounded-2xl border border-black/[0.08] p-5 space-y-2">
                {[
                  ["Беседка", selectedResource.resource.name],
                  ["Дата", formatDate(date)],
                  [
                    "Время",
                    `${timeRange.startTime}–${timeRange.endTime} (${
                      isFullDay ? "весь день" : `${selectedSlots.length} ч.`
                    })`,
                  ],
                ].map(([label, val]) => (
                  <div key={label} className="flex justify-between text-sm font-[family-name:var(--font-inter)]">
                    <span className="text-[#6e6e73]">{label}</span>
                    <span className="text-[#1d1d1f] font-medium">{val}</span>
                  </div>
                ))}
              </div>

              {/* Inventory item picker */}
              <InventoryItemPicker
                value={selectedItems}
                onChange={setSelectedItems}
                onResolvedChange={setResolvedItems}
              />

              {/* Guest count */}
              <div>
                <label
                  htmlFor="guest-count"
                  className="block text-[#6e6e73] text-xs font-[family-name:var(--font-inter)] mb-1.5"
                >
                  Количество гостей
                  {selectedResource.resource.capacity && (
                    <span className="text-[#6e6e73]/50"> (макс. {selectedResource.resource.capacity})</span>
                  )}
                </label>
                <input
                  id="guest-count"
                  type="number"
                  min="1"
                  max={selectedResource.resource.capacity ?? undefined}
                  value={guestCount}
                  onChange={(e) => setGuestCount(e.target.value)}
                  placeholder="Необязательно"
                  className="w-full bg-white border border-black/[0.08] rounded-xl px-4 py-3 text-[#1d1d1f] placeholder-[#6e6e73]/50 text-sm font-[family-name:var(--font-inter)] focus:outline-none focus:border-[#0071e3] focus:ring-1 focus:ring-[#0071e3]/20 transition-colors"
                />
              </div>

              {/* Comment */}
              <div>
                <label
                  htmlFor="comment"
                  className="block text-[#6e6e73] text-xs font-[family-name:var(--font-inter)] mb-1.5"
                >
                  Комментарий
                </label>
                <textarea
                  id="comment"
                  rows={3}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Пожелания, особые условия..."
                  className="w-full bg-white border border-black/[0.08] rounded-xl px-4 py-3 text-[#1d1d1f] placeholder-[#6e6e73]/50 text-sm font-[family-name:var(--font-inter)] focus:outline-none focus:border-[#0071e3] focus:ring-1 focus:ring-[#0071e3]/20 transition-colors resize-none"
                />
              </div>

              {/* Guest contacts — only when not authenticated */}
              {!isAuthenticated && (
                <div className="rounded-2xl bg-[#f5f5f7] border border-black/[0.04] p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[#1d1d1f] text-sm font-medium font-[family-name:var(--font-inter)]">
                        Бронирование без регистрации
                      </p>
                      <p className="text-[#6e6e73] text-xs mt-0.5 font-[family-name:var(--font-inter)]">
                        На e-mail придёт подтверждение брони и ссылка на её отмену или перенос
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAuthModal(true)}
                      className="text-[#0071e3] text-xs font-medium hover:underline font-[family-name:var(--font-inter)] shrink-0 mt-0.5"
                    >
                      Войти вместо этого
                    </button>
                  </div>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="guest-name"
                        className="block text-[#6e6e73] text-xs font-[family-name:var(--font-inter)] mb-1.5"
                      >
                        Ваше имя
                      </label>
                      <input
                        id="guest-name"
                        type="text"
                        value={guestName}
                        onChange={(e) => setGuestName(e.target.value)}
                        placeholder="Иван"
                        required
                        autoComplete="name"
                        className="w-full bg-white border border-black/[0.08] rounded-xl px-4 py-3 text-[#1d1d1f] placeholder-[#6e6e73]/50 text-sm font-[family-name:var(--font-inter)] focus:outline-none focus:border-[#0071e3] focus:ring-1 focus:ring-[#0071e3]/20 transition-colors"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="guest-phone"
                        className="block text-[#6e6e73] text-xs font-[family-name:var(--font-inter)] mb-1.5"
                      >
                        Телефон
                      </label>
                      <input
                        id="guest-phone"
                        type="tel"
                        value={guestPhone}
                        onChange={(e) => setGuestPhone(e.target.value)}
                        placeholder="+7 (___) ___-__-__"
                        required
                        autoComplete="tel"
                        className="w-full bg-white border border-black/[0.08] rounded-xl px-4 py-3 text-[#1d1d1f] placeholder-[#6e6e73]/50 text-sm font-[family-name:var(--font-inter)] focus:outline-none focus:border-[#0071e3] focus:ring-1 focus:ring-[#0071e3]/20 transition-colors"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label
                        htmlFor="guest-email"
                        className="block text-[#6e6e73] text-xs font-[family-name:var(--font-inter)] mb-1.5"
                      >
                        E-mail
                      </label>
                      <input
                        id="guest-email"
                        type="email"
                        value={guestEmail}
                        onChange={(e) => setGuestEmail(e.target.value)}
                        placeholder="ivan@example.com"
                        required
                        autoComplete="email"
                        className="w-full bg-white border border-black/[0.08] rounded-xl px-4 py-3 text-[#1d1d1f] placeholder-[#6e6e73]/50 text-sm font-[family-name:var(--font-inter)] focus:outline-none focus:border-[#0071e3] focus:ring-1 focus:ring-[#0071e3]/20 transition-colors"
                      />
                      <p className="text-[#6e6e73]/70 text-xs mt-1.5 font-[family-name:var(--font-inter)]">
                        Сюда придут подтверждение бронирования и кассовый чек.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Акцепт оферты — сводка, условия отмены, отметки, оплата */}
              <OfferAcceptance
                lines={summaryLines()}
                total={totalPrice + itemsTotal}
                submitting={submitting}
                disabled={
                  !isAuthenticated &&
                  (!guestName.trim() || !guestPhone.trim() || !guestEmail.trim())
                }
                onSubmit={submitBooking}
                onBack={() => setStep("slots")}
              />
            </div>
          )}

          {/* Step 4: Done */}
          {step === "done" && (
            <div className="text-center py-10 space-y-4">
              <div className="text-[#16A34A] text-4xl mb-2">✓</div>
              <h3
                className="font-[family-name:var(--font-manrope)] font-semibold text-[#1d1d1f] text-lg"
                style={{ letterSpacing: "-0.3px" }}
              >
                Заявка отправлена!
              </h3>
              <p className="text-[#6e6e73] text-sm font-[family-name:var(--font-inter)] max-w-md mx-auto">
                Ваше бронирование ожидает подтверждения администратора.
                {isAuthenticated
                  ? " Вы получите уведомление, когда бронь будет подтверждена."
                  : " Мы позвоним вам для подтверждения."}
              </p>

              {!isAuthenticated && (
                <div className="mx-auto max-w-md rounded-2xl border border-[#0071e3]/20 bg-[#0071e3]/[0.04] p-4 text-left">
                  <p className="text-[#1d1d1f] text-sm font-medium font-[family-name:var(--font-inter)]">
                    Получайте уведомления автоматически
                  </p>
                  <p className="text-[#6e6e73] text-xs mt-1 mb-3 font-[family-name:var(--font-inter)]">
                    Войдите через Telegram или Яндекс — статус брони придёт сам, не придётся ждать звонка.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowAuthModal(true)}
                    className="bg-[#0071e3] text-white text-sm font-medium px-4 py-2 rounded-full hover:bg-[#0077ED] transition-all font-[family-name:var(--font-inter)]"
                  >
                    Подключить уведомления
                  </button>
                </div>
              )}

              <button
                onClick={resetFlow}
                className="bg-[#1d1d1f]/[0.06] hover:bg-[#1d1d1f]/[0.1] text-[#1d1d1f] text-sm px-6 py-3 rounded-full transition-all font-[family-name:var(--font-inter)] font-medium mt-2"
              >
                Новое бронирование
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function StepIndicator({ current }: { current: BookingStep }) {
  const steps: { key: BookingStep; label: string }[] = [
    { key: "date", label: "Дата" },
    { key: "slots", label: "Время" },
    { key: "form", label: "Детали" },
  ];
  const currentIdx = steps.findIndex((s) => s.key === current);

  return (
    <div className="flex items-center gap-1.5">
      {steps.map((s, i) => {
        const isDone = current === "done" || i < currentIdx;
        const isActive = s.key === current;
        return (
          <div key={s.key} className="flex items-center gap-1.5">
            <div
              className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium font-[family-name:var(--font-inter)] transition-colors ${
                isDone
                  ? "bg-[#16A34A] text-white"
                  : isActive
                    ? "bg-[#1d1d1f]/10 text-[#1d1d1f] border border-black/[0.1]"
                    : "bg-[#f5f5f7] text-[#6e6e73]"
              }`}
            >
              {isDone ? "✓" : i + 1}
            </div>
            <span
              className={`text-xs hidden sm:inline font-[family-name:var(--font-inter)] ${
                isActive ? "text-[#1d1d1f]" : "text-[#6e6e73]"
              }`}
            >
              {s.label}
            </span>
            {i < steps.length - 1 && (
              <div className={`w-4 h-px ${isDone ? "bg-[#16A34A]/50" : "bg-black/[0.08]"}`} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function formatDate(dateStr: string): string {
  return formatDateUnified(dateStr + "T00:00:00");
}
