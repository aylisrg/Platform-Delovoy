"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useTelegram, ApiFetchError } from "@/components/webapp/TelegramProvider";
import { Card, Icon, Skeleton } from "@/components/webapp/ui";
import type { BusinessOverview } from "@/modules/analytics/business-overview";
import { BUSINESS_OVERVIEW_PERIODS, type BusinessOverviewPeriod } from "@/modules/analytics/business-types";

const currency = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const percent = new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });
const dates = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", timeZone: "Europe/Moscow" });
const shortDate = (iso: string) => dates.format(new Date(iso + "T12:00:00+03:00"));
const periods = { "7d": "7 дней", "30d": "30 дней", "last-month": "Прошлый месяц" };
const metrics = { receipts: "Поступления", bookings: "Брони", orders: "Заказы" };
type Metric = keyof typeof metrics;
type LoadState = { status: "loading" | "error" | "forbidden" } | { status: "ready"; data: BusinessOverview };

function OverviewFigures({ data }: { data: BusinessOverview }) {
  const [metric, setMetric] = useState<Metric>("receipts");
  const values = data.days.map(day => day[metric]);
  const peak = Math.max(0, ...values);
  const receipts = metric === "receipts";
  const total = receipts ? data.totals.receipts : values.reduce((sum, value) => sum + value, 0);
  const prior = data.previous[metric];
  const change = Math.round((total - prior) * 100) / 100;
  const money = currency.format;
  const earned = data.gazeboRevenue;
  const query = new URLSearchParams({ period: "custom", from: data.period.from, to: data.period.to });
  return <>
    <div className="px-4 pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] text-[var(--overview-muted)]">{shortDate(data.period.from)} — {shortDate(data.period.to)} {data.period.to.slice(0, 4)} · МСК</p>
        <select aria-label="Показатель графика" value={metric} onChange={event => setMetric(event.target.value as Metric)}
          className="min-h-11 max-w-[46%] bg-transparent text-[13px] font-semibold text-[var(--tg-link)]">
          {Object.entries(metrics).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {receipts && <p className="text-xs text-[var(--overview-muted)]">По кассовой книге</p>}
      <p className="break-words text-[32px] leading-tight font-bold tracking-tight tabular-nums">{receipts ? money(total) : total.toLocaleString("ru-RU")}</p>
      <p className="mt-1 text-[12px] text-[var(--overview-muted)]">
        <strong>{change > 0 ? "+" : ""}{receipts ? money(change) : change}{prior > 0 && ` (${percent.format(change / prior)})`}</strong> к предыдущим {data.period.days} дням
      </p>
      <div role="img" aria-label={`${metrics[metric]} по дням. Максимум за день — ${receipts ? money(peak) : peak}.`}
        className="mt-4 flex h-14 items-end gap-[2px] border-b border-[var(--tg-separator)]">
        {peak === 0 && <span className="self-center text-xs text-[var(--overview-muted)]">{receipts ? "В книге нет поступлений за период" : metric === "bookings" ? "За период нет броней" : "За период нет заказов"}</span>}
        {peak > 0 && data.days.map((day, i) => <span key={day.date} title={`${shortDate(day.date)} · ${receipts ? money(values[i]) : values[i]}`}
          className="min-w-0 flex-1 rounded-t-sm bg-[var(--tg-accent)]"
          style={{ height: values[i] > 0 ? `max(2px, ${100 * values[i] / peak}%)` : 0 }} />)}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-[var(--overview-muted)]">
        <span>{shortDate(data.period.from)}</span>
        {peak > 0 && <span>Макс. за день · {receipts ? money(peak) : peak}</span>}
        <span>{shortDate(data.period.to)}</span>
      </div>
    </div>

    <dl className="mx-4 mt-4 grid grid-cols-2 gap-3 border-y border-[var(--tg-separator)] py-3">
      <div><dt className="text-xs text-[var(--overview-muted)]">Выручка беседок</dt>
        <dd className="mt-1 font-bold tabular-nums">{earned.unpriced > 0 && earned.completed === earned.unpriced ? "Нет данных" : money(earned.amount)}</dd>
        <dd className="text-xs text-[var(--overview-muted)]">По завершённым арендам</dd>
        {earned.estimated > 0 && <dd className="text-xs">По часовому тарифу — {earned.estimated}</dd>}
        {earned.unpriced > 0 && <dd className="text-xs">Без известной цены — {earned.unpriced}</dd>}
      </div>
      <div><dt className="text-xs text-[var(--overview-muted)]">Итог по кассе</dt>
        <dd className="mt-1 font-bold tabular-nums">{money(data.totals.net)}</dd>
        <dd className="text-xs text-[var(--overview-muted)]">С учётом возвратов и корректировок</dd>
      </div>
    </dl>

    <table className="w-full border-separate border-spacing-x-0 border-spacing-y-1 px-4 py-2 text-[13px]">
      <caption className="sr-only">Учтённые поступления и активность по направлениям</caption>
      <thead className="text-[11px] text-[var(--overview-muted)]"><tr>
        <th scope="col" className="text-left font-medium">Направление</th>
        <th scope="col" className="text-right font-medium">Брони / заказы</th>
        <th scope="col" className="text-right font-medium">Поступления</th>
      </tr></thead>
      <tbody>{data.directions.map(line => <tr key={line.slug}>
        <th scope="row" className="py-1 text-left font-medium">{line.label}</th>
        <td className="text-right tabular-nums">{line.count}</td>
        <td className="text-right font-semibold tabular-nums">{money(line.receipts)}</td>
      </tr>)}</tbody>
    </table>
    {data.unpostedOnline > 0 && <p className="px-4 pb-3 text-xs">Требуют сверки онлайн-оплаты беседок на {money(data.unpostedOnline)}. Эта сумма пока не входит в учтённые поступления.</p>}
    <Link href={`/webapp/business-analytics?${query}&source=home`}
      className="flex min-h-11 items-center justify-between border-t border-[var(--tg-separator)] px-4 text-[14px] font-semibold text-[var(--tg-link)]">
      Открыть полный отчёт<Icon name="chevron-right" size={16} />
    </Link>
  </>;
}

function OverviewPeriod({ period }: { period: BusinessOverviewPeriod }) {
  const { apiFetch } = useTelegram();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    apiFetch<BusinessOverview>(`/api/webapp/business-analytics/overview?period=${period}`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setState({ status: "ready", data }); })
      .catch(error => {
        if (controller.signal.aborted) return;
        setState({ status: error instanceof ApiFetchError && [401, 403].includes(error.status) ? "forbidden" : "error" });
      });
    return () => controller.abort();
  }, [apiFetch, period, attempt]);
  if (state.status === "ready") return <OverviewFigures data={state.data} />;
  if (state.status === "loading") return <div role="status" aria-label="Загрузка отчёта" className="space-y-3 p-4"><Skeleton className="h-8 w-40" /><Skeleton className="h-14 w-full" /></div>;
  if (state.status === "forbidden") return <p role="status" className="p-4 text-sm">Нет доступа к финансовой аналитике.</p>;
  return <div role="status" className="flex items-center justify-between gap-3 px-4 py-2 text-sm">Не удалось загрузить отчёт
    <button className="min-h-11 font-semibold text-[var(--tg-link)]" onClick={() => { setState({ status: "loading" }); setAttempt(attempt + 1); }}>Повторить</button>
  </div>;
}

export function BusinessOverviewCard() {
  const [period, setPeriod] = useState<BusinessOverviewPeriod>("last-month");
  return <section aria-labelledby="business-home-heading" className="mx-4 mt-4 [--overview-muted:color-mix(in_srgb,var(--tg-subtitle)_65%,var(--tg-text))]">
    <Card className="overflow-hidden">
      <div className="px-4 pt-4"><h2 id="business-home-heading" className="text-[20px] font-bold tracking-tight">Бизнес парка</h2>
        <div role="group" aria-label="Период отчёта" className="mt-3 flex rounded-xl bg-[var(--tg-secondary-bg)] p-1">
          {BUSINESS_OVERVIEW_PERIODS.map(value => <button key={value} type="button" aria-pressed={period === value}
            className={`min-h-10 flex-1 rounded-lg px-1 text-[13px] font-medium ${period === value ? "bg-[var(--tg-section-bg)] text-[var(--tg-accent)] shadow-sm" : "text-[var(--overview-muted)]"}`}
            onClick={() => setPeriod(value)}>{periods[value]}</button>)}
        </div>
      </div>
      <OverviewPeriod key={period} period={period} />
    </Card>
  </section>;
}
