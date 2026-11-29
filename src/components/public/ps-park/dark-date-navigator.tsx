"use client";

import { formatDate, toISODate } from "@/lib/format";

type Props = {
  currentDate: string;
  onChange: (date: string) => void;
};

export function DarkDateNavigator({ currentDate, onChange }: Props) {
  const today = toISODate(new Date());
  const isToday = currentDate === today;

  function shiftDate(days: number) {
    const d = new Date(currentDate);
    d.setUTCDate(d.getUTCDate() + days);
    onChange(d.toISOString().split("T")[0]);
  }

  function formatDisplayDate(dateStr: string) {
    return formatDate(dateStr);
  }

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <button
        onClick={() => onChange(today)}
        className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
          isToday
            ? "bg-violet-600 text-white"
            : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
        }`}
      >
        Сегодня
      </button>

      <div className="flex items-center gap-1">
        <button
          onClick={() => shiftDate(-1)}
          aria-label="Предыдущий день"
          className="rounded-lg px-2 py-1.5 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 transition-colors"
        >
          &larr;
        </button>
        <span className="text-sm font-medium text-zinc-200 min-w-[160px] text-center">
          {formatDisplayDate(currentDate)}
        </span>
        <button
          onClick={() => shiftDate(1)}
          aria-label="Следующий день"
          className="rounded-lg px-2 py-1.5 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 transition-colors"
        >
          &rarr;
        </button>
      </div>

      <input
        type="date"
        aria-label="Дата бронирования"
        value={currentDate}
        onChange={(e) => { if (e.target.value) onChange(e.target.value); }}
        className="rounded-lg border border-zinc-700 bg-zinc-800 text-zinc-200 px-2 py-1 text-sm focus:border-violet-500 focus:outline-none focus:ring-1 focus:ring-violet-500"
      />
    </div>
  );
}
