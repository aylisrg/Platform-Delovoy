"use client";
import { useEffect } from "react";
import { useUrlState } from "./use-url-state";
/** Restores the chosen day on Back/Forward, including the hidden responsive view. */
export function useScheduleUrl(
  date: string,
  initialDate: string,
  load: (date: string) => Promise<void>,
) {
  const query = useUrlState();
  const candidate = query.get("date");
  const requested =
    candidate &&
    /^\d{4}-\d{2}-\d{2}$/.test(candidate) &&
    !Number.isNaN(new Date(candidate).getTime())
      ? candidate
      : initialDate;
  useEffect(() => {
    if (requested !== date) void load(requested);
  }, [requested, date, load]);
}
