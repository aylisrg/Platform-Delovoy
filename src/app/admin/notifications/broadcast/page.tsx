"use client";

import { useState, useCallback, useRef } from "react";
import { useSession } from "next-auth/react";
import { Dialog } from "@/components/ui/dialog";
import { NotificationsTabs } from "@/components/admin/notifications/notifications-tabs";
import { formatDateTime } from "@/lib/format";
import { AdminHeader } from "@/components/admin/header";
import { SEGMENT_LABELS } from "@/modules/notifications/cohorts/segments";
import { SEGMENT_KEYS } from "@/modules/notifications/cohorts/validation";

type SegmentKey = (typeof SEGMENT_KEYS)[number];

type PreviewData = {
  segmentKey: SegmentKey;
  label: string;
  total: number;
  sample: Array<{
    id: string;
    name: string | null;
    email: string | null;
    phone: string | null;
  }>;
};

type Campaign = {
  id: string;
  segmentKey: string;
  status: string;
  total: number;
  sent: number;
  failed: number;
  createdAt: string;
  payload: { title: string; body: string };
};

export const dynamic = "force-dynamic";

export default function BroadcastPage() {
  const { data: session } = useSession();
  const isSuperAdmin = session?.user?.role === "SUPERADMIN";

  const [confirming, setConfirming] = useState(false);
  const pending = useRef(false);
  const previewRequest = useRef(0);
  const [segmentKey, setSegmentKey] = useState<SegmentKey | "">("");
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [ctaLabel, setCtaLabel] = useState("");
  const [ctaUrl, setCtaUrl] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{
    campaignId: string;
    total: number;
    sent: number;
    failed: number;
  } | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignsLoading, setCampaignsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPreview = useCallback(async (key: SegmentKey) => {
    const request = ++previewRequest.current;
    setPreviewLoading(true);
    setError(null);
    setPreview(null);
    try {
      const res = await fetch(
        `/api/notifications/broadcast/preview?segment=${key}`,
      );
      const json = await res.json();
      if (request !== previewRequest.current) return;
      if (json.success) setPreview(json.data);
      else setError(json.error?.message ?? "Ошибка загрузки превью");
    } catch {
      if (request === previewRequest.current) setError("Сеть недоступна");
    } finally {
      if (request === previewRequest.current) setPreviewLoading(false);
    }
  }, []);

  const handleSegmentChange = (key: SegmentKey | "") => {
    setSegmentKey(key);
    setPreview(null);
    if (key) loadPreview(key as SegmentKey);
  };

  const loadCampaigns = useCallback(async () => {
    setCampaignsLoading(true);
    try {
      const res = await fetch("/api/notifications/broadcast");
      const json = await res.json();
      if (json.success) setCampaigns(json.data);
      else setError("Не удалось загрузить историю рассылок");
    } catch {
      setError("Не удалось загрузить историю. Уже принятую рассылку повторять не нужно.");
    } finally {
      setCampaignsLoading(false);
    }
  }, []);

  const handleSend = async () => {
    if (
      pending.current ||
      !segmentKey ||
      !title.trim() ||
      !body.trim() ||
      !preview ||
      preview.segmentKey !== segmentKey ||
      previewLoading
    )
      return;
    pending.current = true;
    setError(null);
    setResult(null);
    setSending(true);
    try {
      const res = await fetch("/api/notifications/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          segmentKey,
          title: title.trim(),
          body: body.trim(),
          ctaLabel: ctaLabel.trim() || undefined,
          ctaUrl: ctaUrl.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (json.success) {
        setResult(json.data);
        setConfirming(false);
        await loadCampaigns();
      } else {
        setError(json.error?.message ?? "Ошибка рассылки");
      }
    } catch {
      setError("Сеть недоступна");
    } finally {
      pending.current = false;
      setSending(false);
    }
  };

  if (!isSuperAdmin) {
    return (
      <>
        <AdminHeader title="Рассылки" />
        <div className="p-8 text-sm text-zinc-500">
          Только суперадмин может создавать рассылки.
        </div>
      </>
    );
  }

  return (
    <>
      <AdminHeader title="Рассылки" />
      <div className="space-y-6 p-4 lg:p-8 max-w-3xl">
        <NotificationsTabs active="broadcast" isSuperadmin />
        {confirming && preview && (
          <Dialog
            title="Проверьте рассылку"
            busy={sending}
            onClose={() => setConfirming(false)}
          >
            <div className="space-y-4 text-sm">
              <p>
                <strong>Аудитория:</strong> {preview.label} · {preview.total} в
                сегменте
              </p>
              <p>
                <strong>Доставка:</strong> в доступный личный канал каждого
                получателя — Telegram, email или push, согласно его настройкам.
                Отключённые уведомления и режим «Не беспокоить» учитываются
                системой; число доставок может быть меньше размера сегмента.
              </p>
              <ul className="space-y-1 text-zinc-600">
                {preview.sample.slice(0, 5).map((person) => (
                  <li key={person.id}>
                    {person.name ?? "Без имени"} ·{" "}
                    {person.email ?? person.phone ?? "Контакт в профиле"}
                  </li>
                ))}
              </ul>
              <article className="space-y-2 rounded-xl border border-zinc-200 p-4">
                <h3 className="font-semibold">{title}</h3>
                <p className="whitespace-pre-wrap break-words">{body}</p>
                {ctaLabel && (
                  <p className="break-all text-blue-700">
                    {ctaLabel} → {ctaUrl}
                  </p>
                )}
              </article>
              {error && (
                <p role="alert" className="text-red-700">
                  {error}
                </p>
              )}
              <button
                type="button"
                disabled={sending}
                onClick={handleSend}
                className="min-h-11 w-full rounded-lg bg-blue-600 px-4 text-white disabled:opacity-50"
              >
                {sending ? "Отправляем…" : "Подтвердить отправку"}
              </button>
            </div>
          </Dialog>
        )}
        {/* Segment picker */}
        <section className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500 mb-4">
            1. Выберите сегмент
          </h2>
          <div className="flex flex-wrap gap-2">
            {SEGMENT_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => handleSegmentChange(key)}
                className={`rounded-full px-4 py-1.5 text-sm font-medium border transition-colors ${
                  segmentKey === key
                    ? "bg-zinc-900 text-white border-zinc-900"
                    : "bg-white text-zinc-700 border-zinc-300 hover:border-zinc-500"
                }`}
              >
                {SEGMENT_LABELS[key]}
              </button>
            ))}
          </div>

          {previewLoading && (
            <p className="mt-3 text-sm text-zinc-400">Загружаем аудиторию…</p>
          )}

          {preview && (
            <div className="mt-4 rounded-lg bg-zinc-50 border border-zinc-200 p-4">
              <p className="text-sm font-medium text-zinc-900">
                {preview.label} —{" "}
                <span className="text-blue-600">
                  {preview.total} пользователей
                </span>
              </p>
              {preview.sample.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {preview.sample.slice(0, 5).map((u) => (
                    <li key={u.id} className="text-xs text-zinc-500">
                      {u.name ?? "—"} ·{" "}
                      {u.email ?? u.phone ?? "Контакт не указан"}
                    </li>
                  ))}
                  {preview.total > 5 && (
                    <li className="text-xs text-zinc-400">
                      … и ещё {preview.total - 5}
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}
        </section>

        {/* Message composer */}
        <section className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500 mb-4">
            2. Сообщение
          </h2>
          <div className="space-y-3">
            <div>
              <label
                htmlFor="broadcast-title"
                className="block text-xs font-medium text-zinc-700 mb-1"
              >
                Заголовок <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                id="broadcast-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Новые часы работы в праздники"
                maxLength={200}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-500 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="broadcast-body"
                className="block text-xs font-medium text-zinc-700 mb-1"
              >
                Текст <span className="text-red-500">*</span>
              </label>
              <textarea
                id="broadcast-body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Уважаемые клиенты, сообщаем что в выходные…"
                maxLength={1000}
                rows={4}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-500 focus:outline-none resize-y"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="broadcast-cta-label"
                  className="block text-xs font-medium text-zinc-700 mb-1"
                >
                  Кнопка (необязательно)
                </label>
                <input
                  type="text"
                  id="broadcast-cta-label"
                  value={ctaLabel}
                  onChange={(e) => setCtaLabel(e.target.value)}
                  placeholder="Подробнее"
                  maxLength={80}
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-500 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="broadcast-cta-url"
                  className="block text-xs font-medium text-zinc-700 mb-1"
                >
                  URL кнопки
                </label>
                <input
                  type="url"
                  id="broadcast-cta-url"
                  value={ctaUrl}
                  onChange={(e) => setCtaUrl(e.target.value)}
                  placeholder="https://…"
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-500 focus:outline-none"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Send button */}
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
            disabled={
              sending ||
              !segmentKey ||
              !title.trim() ||
              !body.trim() ||
              previewLoading ||
              !preview ||
              preview.segmentKey !== segmentKey ||
              preview.total === 0 ||
              Boolean(ctaLabel.trim()) !== Boolean(ctaUrl.trim())
            }
            className="rounded-lg bg-zinc-900 px-6 py-2.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {sending ? "Отправляем…" : "Проверить и отправить"}
          </button>
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>

        {/* Result */}
        {result && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm">
            <p className="font-medium text-emerald-900">Рассылка запущена</p>
            <p className="mt-1 text-emerald-800">
              Получателей в сегменте: {result.total}. Сообщения ставятся в
              очередь — ход виден в истории ниже.
            </p>
            <p className="mt-1 text-xs text-emerald-700">
              ID кампании: {result.campaignId}
            </p>
          </div>
        )}

        {/* Campaign history */}
        <section className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">
              История рассылок
            </h2>
            <button
              type="button"
              onClick={loadCampaigns}
              className="text-xs text-zinc-500 hover:text-zinc-700"
            >
              Обновить
            </button>
          </div>

          {campaignsLoading && (
            <p className="text-sm text-zinc-400">Загружаем…</p>
          )}

          {campaigns.length === 0 && !campaignsLoading && (
            <p className="text-sm text-zinc-400">
              Нет кампаний.{" "}
              <button
                type="button"
                onClick={loadCampaigns}
                className="underline text-zinc-500"
              >
                Загрузить
              </button>
            </p>
          )}

          {campaigns.length > 0 && (
            <div className="space-y-2">
              {campaigns.map((c) => (
                <div
                  key={c.id}
                  className="flex items-start justify-between gap-3 rounded-lg border border-zinc-100 bg-zinc-50 p-3 text-sm"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-zinc-900 truncate">
                      {c.payload.title}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      {SEGMENT_LABELS[c.segmentKey as SegmentKey] ??
                        c.segmentKey}{" "}
                      · {formatDateTime(c.createdAt)}
                    </p>
                  </div>
                  <div className="shrink-0 text-right text-xs text-zinc-500">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 font-medium ${
                        c.status === "completed"
                          ? "bg-emerald-100 text-emerald-700"
                          : c.status === "running"
                            ? "bg-amber-100 text-amber-700"
                            : "bg-zinc-100 text-zinc-600"
                      }`}
                    >
                      {c.status === "completed"
                        ? "готово"
                        : c.status === "running"
                          ? "в процессе"
                          : c.status === "failed"
                            ? "прервана — отправьте ещё раз, чтобы продолжить"
                            : c.status}
                    </span>
                    <p className="mt-1">
                      {c.sent}/{c.total}
                      {c.failed > 0 && (
                        <span className="ml-1 text-red-500">
                          ({c.failed} ошибок)
                        </span>
                      )}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
