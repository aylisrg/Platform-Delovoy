"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { updateUrlState } from "./use-url-state";

/**
 * Данные дня для расписаний админки (беседки и Плей Парк, десктоп и телефон).
 *
 * Сетка показывается только при `ready`: пока день не загружен или загрузка
 * упала, под новой датой нельзя держать брони прошлой — по ним отвечают гостю
 * и создают новые.
 */
export function useTimelineData<T>(endpoint: string, initialData: T, initialDate: string) {
  const [date, setDate] = useState(initialDate);
  const [data, setData] = useState(initialData);
  const [loadedDate, setLoadedDate] = useState(initialDate);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const request = useRef(0);
  const currentDate = useRef(initialDate);

  const load = useCallback(async (newDate: string) => {
    if (!newDate) return;
    const id = ++request.current;
    currentDate.current = newDate;
    updateUrlState({ date: newDate });
    setDate(newDate);
    setLoading(true);
    setLoadError(false);
    try {
      const res = await fetch(`${endpoint}?date=${newDate}`);
      const json = await res.json();
      if (res.ok === false || !json.success) throw new Error("Timeline unavailable");
      // Ответ на уже покинутую дату не должен перетереть более новый.
      if (id !== request.current) return;
      setData(json.data);
      setLoadedDate(newDate);
    } catch {
      if (id === request.current) setLoadError(true);
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [endpoint]);

  // router.refresh() после действия вне сетки (очередь «Ожидают подтверждения»)
  // приносит новый initialData, а состояние хранит старый: подтверждённая бронь
  // так и висела бы в расписании ожидающей.
  const seenInitial = useRef(initialData);
  useEffect(() => {
    if (seenInitial.current === initialData) return;
    seenInitial.current = initialData;
    if (currentDate.current !== initialDate) {
      void load(currentDate.current);
      return;
    }
    request.current++;
    setData(initialData);
    setLoadedDate(initialDate);
    setLoadError(false);
    setLoading(false);
  }, [initialData, initialDate, load]);

  return {
    date,
    data,
    setData,
    loading,
    loadError,
    ready: !loadError && loadedDate === date,
    load,
    /** Номер последней загрузки — чтобы откат не затёр уже пришедшие данные. */
    request,
    /** Дата на экране прямо сейчас, а не в замыкании начатого действия. */
    currentDate,
  };
}
