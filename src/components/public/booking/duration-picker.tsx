"use client";
import { useState } from "react";
export type DurationSlot = {
  startTime: string;
  endTime: string;
  isAvailable: boolean;
};
/** Do not bridge an occupied hour, a cleaning buffer or a gap in operating hours. */
export function contiguousRange(
  slots: DurationSlot[],
  start: string,
  hours: number,
): string[] | null {
  const index = slots.findIndex((slot) => slot.startTime === start);
  if (index < 0 || !Number.isInteger(hours) || hours < 1) return null;
  const range = slots.slice(index, index + hours);
  if (
    range.length !== hours ||
    range.some(
      (slot, i) =>
        !slot.isAvailable || (i > 0 && range[i - 1].endTime !== slot.startTime),
    )
  )
    return null;
  return range.map((slot) => slot.startTime);
}
export function DurationPicker({
  slots,
  selected,
  durations,
  onSelect,
  dark = false,
  name,
}: {
  slots: DurationSlot[];
  selected: string[];
  durations: number[];
  onSelect: (slots: string[]) => void;
  dark?: boolean;
  name: string;
}) {
  const [duration, setDuration] = useState(durations[0]);
  const activeDuration = selected.length || duration;
  const starts = slots.filter((slot) =>
    contiguousRange(slots, slot.startTime, activeDuration),
  );
  const start =
    starts.find((slot) => slot.startTime === selected[0])?.startTime ??
    starts[0]?.startTime ??
    "";
  function choose(hours: number, preferred = start) {
    setDuration(hours);
    const range =
      contiguousRange(slots, preferred, hours) ??
      slots
        .map((slot) => contiguousRange(slots, slot.startTime, hours))
        .find(Boolean);
    if (range) onSelect(range);
  }
  return (
    <fieldset
      className={`mb-4 space-y-3 rounded-xl border p-3 ${dark ? "border-white/20 text-white" : "border-zinc-200 bg-zinc-50 text-zinc-900"}`}
    >
      <legend className="px-1 text-sm font-medium">
        Быстрый выбор времени
      </legend>
      <div className="flex flex-wrap gap-2">
        {durations.map((hours) => (
          <button
            type="button"
            key={hours}
            aria-label={`${name}: ${hours} ч.`}
            aria-pressed={selected.length === hours}
            disabled={
              !slots.some((slot) =>
                contiguousRange(slots, slot.startTime, hours),
              )
            }
            onClick={() => choose(hours)}
            className={`min-h-11 rounded-lg border px-4 text-sm disabled:opacity-40 ${selected.length === hours ? "border-blue-500 bg-blue-600 text-white" : dark ? "border-white/30" : "border-zinc-300 bg-white"}`}
          >
            {hours} ч.
          </button>
        ))}
      </div>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Начало
        <select
          aria-label={`Начало: ${name}`}
          value={start}
          disabled={!starts.length}
          onChange={(event) => choose(activeDuration, event.target.value)}
          className={`min-h-11 min-w-0 rounded-lg border px-3 text-base ${dark ? "border-white/30 bg-[#161624] text-white" : "border-zinc-300 bg-white"}`}
        >
          {!starts.length && <option value="">Нет свободного интервала</option>}
          {starts.map((slot) => (
            <option key={slot.startTime} value={slot.startTime}>
              {slot.startTime}
            </option>
          ))}
        </select>
        <span className={dark ? "text-white/70" : "text-zinc-600"}>
          на {activeDuration} ч.
        </span>
      </label>
    </fieldset>
  );
}
