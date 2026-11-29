"use client";
import Link from "next/link";
import { useTelegram } from "./TelegramProvider";
export function GuestAccess({ botUrl }: { botUrl: string }) {
  const { ready, user } = useTelegram();
  if (!ready || user) return null;
  return (
    <section
      className="m-4 space-y-3 rounded-2xl p-4"
      style={{ background: "var(--tg-secondary-bg)" }}
      aria-label="Вход в Mini App"
    >
      <h2 className="text-lg font-semibold">
        Откройте Деловой Парк в Telegram
      </h2>
      <p className="text-sm" style={{ color: "var(--tg-subtitle)" }}>
        Запустите бота и откройте приложение, чтобы видеть свои визиты и заказы.
      </p>
      <a
        href={botUrl}
        className="flex min-h-12 items-center justify-center rounded-xl px-4 text-base font-medium"
        style={{
          background: "var(--tg-button)",
          color: "var(--tg-button-text)",
        }}
      >
        Открыть бота в Telegram
      </a>
      <Link
        href="/"
        className="flex min-h-11 items-center justify-center text-sm"
        style={{ color: "var(--tg-link)" }}
      >
        Перейти на сайт
      </Link>
    </section>
  );
}
