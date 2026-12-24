"use client";

import { useState, useEffect, useMemo } from "react";
import { toISODate } from "@/lib/format";
import { useTelegram } from "./TelegramProvider";
import { Button, EmptyState, SectionHeader, Skeleton } from "./ui";

export interface TimeSlot {
  time: string; // начало: "10:00"
  endTime: string; // конец: "11:00"
  available: boolean;
}

interface SlotPickerProps {
  /** Fetch availability for a given date: returns array of time slots */
  fetchSlots: (date: string) => Promise<TimeSlot[]>;
  /** When selection changes; пустые времена — выбор сброшен. */
  onSelect: (date: string, startTime: string, endTime: string) => void;
  /** Minimum booking duration in hours */
  minHours?: number;
}

const DAYS_AHEAD = 14;

const MONTHS_SHORT = [
  "янв", "фев", "мар", "апр", "мая", "июн",
  "июл", "авг", "сен", "окт", "ноя", "дек",
];
const WEEKDAYS = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

/**
 * Ближайшие дни по московскому календарю. Считаем в UTC от готовой даты:
 * локальная полночь через toISOString() давала «вчера» восточнее Гринвича.
 */
function getDays(): { iso: string; day: number; month: string; label: string }[] {
  const start = new Date(`${toISODate(new Date())}T00:00:00Z`).getTime();
  return Array.from({ length: DAYS_AHEAD }, (_, i) => {
    const d = new Date(start + i * 24 * 60 * 60 * 1000);
    return {
      iso: d.toISOString().slice(0, 10),
      day: d.getUTCDate(),
      month: MONTHS_SHORT[d.getUTCMonth()],
      label: i === 0 ? "Сегодня" : i === 1 ? "Завтра" : WEEKDAYS[d.getUTCDay()],
    };
  });
}

function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Когда можно закончить, если начать в `start`: концы подряд идущих свободных
 * слотов. Первый занятый слот обрывает список — бронь не может его перешагнуть.
 */
function getEndTimes(slots: TimeSlot[], start: string, minHours: number): string[] {
  const ends: string[] = [];
  let cursor = start;
  for (const slot of slots.slice(slots.findIndex((s) => s.time === start))) {
    if (!slot.available || slot.time !== cursor) break;
    if (toMinutes(slot.endTime) - toMinutes(start) >= minHours * 60) ends.push(slot.endTime);
    cursor = slot.endTime;
  }
  return ends;
}

export function SlotPicker({ fetchSlots, onSelect, minHours = 1 }: SlotPickerProps) {
  const { haptic } = useTelegram();
  const days = useMemo(() => getDays(), []);

  const [selectedDate, setSelectedDate] = useState(days[0].iso);
  // slots: null — загрузка не удалась
  const [loaded, setLoaded] = useState<{ date: string; slots: TimeSlot[] | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [startSlot, setStartSlot] = useState<string | null>(null);
  const [endSlot, setEndSlot] = useState<string | null>(null);

  const loading = loaded?.date !== selectedDate;
  const slots = useMemo(() => (loading ? [] : (loaded?.slots ?? [])), [loading, loaded]);

  // После «Назад» с подтверждения выбор здесь пуст, а у страницы остался прежний.
  useEffect(() => {
    onSelect(days[0].iso, "", "");
  }, [onSelect, days]);

  useEffect(() => {
    // Ответ за прошлую дату может прийти позже ответа за текущую.
    let current = true;
    fetchSlots(selectedDate)
      .catch(() => null)
      .then((result) => {
        if (current) setLoaded({ date: selectedDate, slots: result });
      });
    return () => {
      current = false;
    };
  }, [selectedDate, fetchSlots, attempt]);

  const select = (date: string, start: string | null, end: string | null) => {
    haptic.selection();
    setSelectedDate(date);
    setStartSlot(start);
    setEndSlot(end);
    onSelect(date, start ?? "", end ?? "");
  };

  const handleSlotTap = (time: string) => {
    if (startSlot === time) select(selectedDate, null, null);
    else select(selectedDate, time, getEndTimes(slots, time, minHours)[0]);
  };

  const endTimes = startSlot ? getEndTimes(slots, startSlot, minHours) : [];

  return (
    <div className="tg-page-enter">
      {/* Date picker — horizontal scroll */}
      <div className="flex gap-2 overflow-x-auto px-4 py-3 scrollbar-hide">
        {days.map((d) => {
          const isActive = d.iso === selectedDate;

          return (
            <button
              key={d.iso}
              type="button"
              aria-pressed={isActive}
              onClick={() => {
                if (!isActive) select(d.iso, null, null);
              }}
              className="flex flex-col items-center flex-shrink-0 rounded-xl px-3 py-2 transition-colors"
              style={{
                background: isActive
                  ? "var(--tg-button)"
                  : "var(--tg-section-bg)",
                color: isActive ? "var(--tg-button-text)" : "var(--tg-text)",
                minWidth: 64,
              }}
            >
              <span className="text-[11px] font-medium opacity-80">
                {d.label}
              </span>
              <span className="text-[20px] font-bold leading-tight">
                {d.day}
              </span>
              <span className="text-[11px] opacity-70">
                {d.month}
              </span>
            </button>
          );
        })}
      </div>

      {/* Minimum booking hint */}
      <div className="px-4 pt-1">
        <p className="text-[13px]" style={{ color: "var(--tg-hint)" }}>
          Минимальное бронирование — {minHours} ч.
        </p>
      </div>

      {/* Start time slots */}
      <div className="px-4 mt-2">
        <SectionHeader>Время начала</SectionHeader>
        {loading ? (
          <div className="grid grid-cols-4 gap-2 mt-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-10 rounded-xl" />
            ))}
          </div>
        ) : loaded?.slots === null ? (
          <EmptyState
            icon="alert"
            title="Не удалось загрузить время"
            hint="Проверьте соединение и попробуйте ещё раз"
            action={
              <Button
                onClick={() => {
                  setLoaded(null);
                  setAttempt((n) => n + 1);
                }}
              >
                Обновить
              </Button>
            }
          />
        ) : slots.length === 0 ? (
          <EmptyState
            icon="clock"
            title="Нет свободных слотов"
            hint="Выберите другую дату — свободное время появится в списке"
          />
        ) : (
          <div className="grid grid-cols-4 gap-2 mt-2">
            {slots.map((slot) => {
              const isSelected = startSlot === slot.time;
              // Свободный час, после которого не набирается минимум, тоже не начало.
              const canStart = getEndTimes(slots, slot.time, minHours).length > 0;
              return (
                <button
                  key={slot.time}
                  type="button"
                  disabled={!canStart}
                  aria-pressed={isSelected}
                  onClick={() => handleSlotTap(slot.time)}
                  className={`tg-slot ${isSelected ? "selected" : ""} ${!canStart ? "unavailable" : ""}`}
                  style={
                    isSelected ? undefined : { background: "var(--tg-section-bg)" }
                  }
                >
                  {slot.time}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* End time (if start selected) */}
      {startSlot && endTimes.length > 0 && (
        <div className="px-4 mt-4 tg-page-enter">
          <SectionHeader>Время окончания</SectionHeader>
          <div className="grid grid-cols-4 gap-2 mt-2">
            {endTimes.map((time) => {
              const isSelected = endSlot === time;
              return (
                <button
                  key={time}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => select(selectedDate, startSlot, time)}
                  className={`tg-slot ${isSelected ? "selected" : ""}`}
                  style={
                    isSelected ? undefined : { background: "var(--tg-section-bg)" }
                  }
                >
                  {time}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
