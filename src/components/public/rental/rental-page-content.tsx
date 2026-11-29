"use client";

import { useState, useRef, useCallback } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { InquiryForm } from "./inquiry-form";

import { useUrlState, updateUrlState } from "@/hooks/use-url-state";
import type { PublicOffice } from "@/modules/rental/types";

export function RentalPageContent({
  offices,
}: {
  offices: PublicOffice[] | null;
}) {
  const [selectedOfficeIds, setSelectedOfficeIds] = useState<string[]>([]);
  const query = useUrlState();
  const building = query.get("building") ?? "";
  const minArea = query.get("area") ?? "";
  const maxBudget = query.get("budget") ?? "";
  const formRef = useRef<HTMLDivElement>(null);

  const totalOffices = offices?.length ?? 0;
  const available = offices?.filter((o) => o.status === "AVAILABLE") ?? [];

  const filtered = available.filter(
    (office) =>
      (!building || String(office.building) === building) &&
      (!minArea || office.area >= Number(minArea)) &&
      (!maxBudget ||
        (office.pricePerMonth > 0 &&
          office.pricePerMonth <= Number(maxBudget))),
  );

  const handleSelectOffice = useCallback((officeId: string) => {
    setSelectedOfficeIds((prev) => {
      if (prev.includes(officeId)) return prev;
      return [...prev, officeId];
    });
    setTimeout(() => {
      formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
  }, []);

  const handleDeselectOffice = useCallback((officeId: string) => {
    setSelectedOfficeIds((prev) => prev.filter((id) => id !== officeId));
  }, []);

  const handleFormReset = useCallback(() => {
    setSelectedOfficeIds([]);
  }, []);

  return (
    <div className="space-y-8">
      <div
        className="rounded-2xl bg-zinc-900 p-6 text-white"
        data-testid="occupancy-banner"
      >
        <h2 className="text-lg font-semibold">
          {offices === null
            ? "Не удалось загрузить каталог"
            : `Свободных помещений: ${available.length}`}
        </h2>
        <p className="mt-2 text-sm text-zinc-300">
          {offices === null
            ? "Попробуйте обновить страницу или оставьте заявку — менеджер уточнит доступность."
            : "Выберите офис из актуального списка. Если ничего не подходит, оставьте заявку на подбор."}
        </p>
        {offices === null && (
          <a className="mt-3 inline-block underline" href="/rental">
            Повторить загрузку
          </a>
        )}
      </div>

      {/* Available offices */}
      {available.length > 0 ? (
        <section>
          <h2 className="text-xl font-bold text-zinc-900 mb-1">
            Доступные помещения
          </h2>
          <p className="text-sm text-zinc-500 mb-5">
            Доступно: {available.length} из {totalOffices} помещений
          </p>

          <div className="mb-5 grid gap-3 rounded-xl bg-zinc-50 p-4 sm:grid-cols-3">
            <label className="grid gap-1 text-sm font-medium">
              Корпус
              <select
                value={building}
                onChange={(e) => updateUrlState({ building: e.target.value })}
                className="min-h-11 min-w-0 rounded-lg border border-zinc-300 bg-white px-3 text-base"
              >
                <option value="">Все корпуса</option>
                {Array.from(new Set(available.map((office) => office.building)))
                  .sort((a, b) => a - b)
                  .map((value) => (
                    <option key={value} value={value}>
                      Корпус {value}
                    </option>
                  ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-medium">
              Площадь от, м²
              <input
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                value={minArea}
                onChange={(e) => updateUrlState({ area: e.target.value }, true)}
                className="min-h-11 min-w-0 rounded-lg border border-zinc-300 px-3 text-base"
              />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              Бюджет до, ₽/месяц
              <input
                type="number"
                min="0"
                inputMode="numeric"
                value={maxBudget}
                onChange={(e) =>
                  updateUrlState({ budget: e.target.value }, true)
                }
                className="min-h-11 min-w-0 rounded-lg border border-zinc-300 px-3 text-base"
              />
            </label>
          </div>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <p role="status" className="text-sm text-zinc-600">
              Найдено: {filtered.length}
              {maxBudget ? " · Только офисы с указанной ценой" : ""}
            </p>
            {(building || minArea || maxBudget) && (
              <button
                onClick={() =>
                  updateUrlState({ building: null, area: null, budget: null })
                }
                className="min-h-11 text-sm text-blue-700"
              >
                Сбросить фильтры
              </button>
            )}
          </div>
          {filtered.length === 0 && (
            <p className="rounded-xl border border-zinc-200 p-5 text-sm text-zinc-600">
              По этим параметрам офисов нет. Измените фильтры или оставьте
              заявку на подбор ниже.
            </p>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((office) => {
              const isSelected = selectedOfficeIds.includes(office.id);
              return (
                <Card
                  key={office.id}
                  className={`border-green-200 ${isSelected ? "ring-2 ring-blue-500" : ""}`}
                >
                  <CardContent>
                    <div className="flex items-start justify-between mb-3">
                      <div>
                        <p className="text-lg font-bold text-zinc-900">
                          Офис №{office.number}
                        </p>
                        <p className="text-sm text-zinc-500">
                          Корпус {office.building} · {office.floor} этаж
                        </p>
                      </div>
                      <span className="inline-flex items-center rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-700">
                        Свободен
                      </span>
                    </div>

                    <div className="space-y-1 text-sm text-zinc-600">
                      <div className="flex justify-between">
                        <span>Площадь:</span>
                        <span className="font-medium">{office.area} м²</span>
                      </div>
                      <div className="flex justify-between">
                        <span>Цена/месяц:</span>
                        <span className="font-semibold text-zinc-900">
                          {office.pricePerMonth > 0
                            ? `${office.pricePerMonth.toLocaleString("ru-RU")} ₽`
                            : "Стоимость по запросу"}
                        </span>
                      </div>
                    </div>

                    {(office.hasWetPoint ||
                      office.hasToilet ||
                      office.hasRoofAccess) && (
                      <p className="mt-3 text-sm text-zinc-600">
                        {[
                          office.hasWetPoint && "Мокрая точка",
                          office.hasToilet && "Санузел",
                          office.hasRoofAccess && "Выход на крышу",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    )}
                    <button
                      aria-pressed={isSelected}
                      onClick={() =>
                        isSelected
                          ? handleDeselectOffice(office.id)
                          : handleSelectOffice(office.id)
                      }
                      className={`mt-3 min-h-11 w-full rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                        isSelected
                          ? "bg-blue-100 text-blue-700 hover:bg-blue-200"
                          : "bg-blue-600 text-white hover:bg-blue-700"
                      }`}
                    >
                      {isSelected ? "✓ Выбран" : "Запросить просмотр"}
                    </button>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </section>
      ) : offices !== null ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-center">
          <p className="text-lg font-semibold text-zinc-900 mb-1">
            Сейчас свободных помещений нет
          </p>
          <p className="text-sm text-zinc-600">
            Сейчас свободных офисов нет, но вы можете оставить заявку ниже — мы
            свяжемся с вами, как только появится вакантное помещение.
          </p>
        </div>
      ) : null}

      {/* Inquiry Form */}
      <div ref={formRef} id="inquiry-form" className="scroll-mt-24">
        <InquiryForm
          offices={available.map((o) => ({
            id: o.id,
            number: o.number,
            floor: o.floor,
            building: o.building,
            status: o.status,
          }))}
          selectedOfficeIds={selectedOfficeIds}
          onToggleOffice={(id) =>
            selectedOfficeIds.includes(id)
              ? handleDeselectOffice(id)
              : setSelectedOfficeIds((prev) => [...prev, id])
          }
          onFormReset={handleFormReset}
        />
      </div>
    </div>
  );
}
