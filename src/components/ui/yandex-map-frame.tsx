"use client";

import { useEffect, useRef, useState } from "react";

const SLOW_LOAD_MS = 12_000;

type NetworkInformation = { saveData?: boolean; effectiveType?: string };

/**
 * Сама подгружается только на устройствах с мышью. На телефоне карта внутри
 * страницы перехватывает прокрутку и тратит около 2 МБ трафика, а человеку
 * чаще нужен маршрут в приложении — там карта открывается по нажатию.
 */
export function canAutoloadMap(): boolean {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  if (connection?.saveData || /2g/.test(connection?.effectiveType ?? "")) return false;
  return (
    typeof IntersectionObserver !== "undefined" &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches
  );
}

const toneByTheme = {
  light: { pin: "text-[#0071e3]", text: "text-[#1d1d1f]", hint: "text-[#6e6e73]", button: "bg-white text-[#1d1d1f] ring-1 ring-black/10 hover:bg-[#ebebed]" },
  dark: { pin: "text-violet-400", text: "text-zinc-100", hint: "text-zinc-400", button: "bg-zinc-800 text-white ring-1 ring-white/10 hover:bg-zinc-700" },
} as const;

export function YandexMapFrame({
  src,
  title,
  address,
  theme,
}: {
  src: string;
  title: string;
  address: string;
  theme: "light" | "dark";
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const requestedByUser = useRef(false);
  const [active, setActive] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const root = rootRef.current;
    if (active || !root || !canAutoloadMap()) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setActive(true);
      },
      // Браузерный loading="lazy" начинал загрузку за 1250–2500 px, то есть
      // почти всегда сразу при открытии страницы.
      { rootMargin: "150px 0px" },
    );
    observer.observe(root);
    return () => observer.disconnect();
  }, [active]);

  useEffect(() => {
    if (!active || loaded) return;
    if (requestedByUser.current) frameRef.current?.focus();
    const timer = setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => clearTimeout(timer);
  }, [active, loaded]);

  const tone = toneByTheme[theme];

  return (
    <div ref={rootRef} className="absolute inset-0" data-testid="yandex-map">
      {!loaded && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center">
          <svg className={`h-9 w-9 ${tone.pin}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 22s-8-7.5-8-13a8 8 0 0 1 16 0c0 5.5-8 13-8 13z" />
            <circle cx="12" cy="9" r="3" />
          </svg>
          <p className={`max-w-xs font-[family-name:var(--font-inter)] text-[15px] font-medium leading-relaxed ${tone.text}`}>
            {address}
          </p>
          {active ? (
            <p role="status" className={`font-[family-name:var(--font-inter)] text-sm ${tone.hint}`}>
              {slow ? "Карта долго не отвечает — постройте маршрут по кнопке ниже." : "Загружаем карту…"}
            </p>
          ) : (
            <button
              type="button"
              onClick={() => {
                requestedByUser.current = true;
                setActive(true);
              }}
              className={`min-h-11 rounded-full px-5 py-2.5 font-[family-name:var(--font-inter)] text-sm font-medium transition-colors ${tone.button}`}
            >
              Показать карту
            </button>
          )}
        </div>
      )}
      {active && (
        <iframe
          ref={frameRef}
          src={src}
          title={title}
          allowFullScreen
          referrerPolicy="no-referrer-when-downgrade"
          onLoad={() => setLoaded(true)}
          className={`absolute inset-0 h-full w-full border-0 transition-opacity ${loaded ? "opacity-100" : "pointer-events-none opacity-0"}`}
        />
      )}
    </div>
  );
}
