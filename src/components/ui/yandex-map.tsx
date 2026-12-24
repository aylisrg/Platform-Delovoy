import React from "react";
import { YandexMapFrame } from "./yandex-map-frame";

export function buildYandexEmbedUrl(
  lat: number,
  lon: number,
  zoom: number,
  orgId?: string,
): string {
  // pt= рисует красный pin (pm2rdl) — гарантированно виден в map-widget/v1.
  // oid= добавляет карточку организации при клике (открывается поверх карты).
  // Без pt= маркер не отображается, даже если oid передан.
  const base =
    `https://yandex.ru/map-widget/v1/?ll=${lon}%2C${lat}` +
    `&z=${zoom}&pt=${lon}%2C${lat}%2Cpm2rdl&l=map&lang=ru_RU`;
  return orgId ? `${base}&oid=${orgId}` : base;
}

/** Маршрут от текущего положения до точки; на телефоне открывает приложение Яндекс Карт. */
export function buildYandexRouteUrl(lat: number, lon: number, zoom: number): string {
  return (
    `https://yandex.ru/maps/?ll=${lon}%2C${lat}` +
    `&z=${zoom}&pt=${lon}%2C${lat}&mode=routes&rtext=~${lat}%2C${lon}&rtt=auto`
  );
}

/** Карточка организации: отзывы, часы, фото. */
export function buildYandexOrgUrl(
  lat: number,
  lon: number,
  zoom: number,
  orgId: string,
): string {
  return `https://yandex.ru/maps/org/${orgId}/?ll=${lon}%2C${lat}&z=${zoom}`;
}

export interface YandexMapProps {
  lat: number;
  lon: number;
  zoom?: number;
  title: string;
  /** Адрес в заглушке — виден до загрузки карты и без JavaScript. */
  address: string;
  theme?: "light" | "dark";
  className?: string;
  /** ID организации в Яндекс Картах: добавляет ссылку на её карточку. */
  orgId?: string;
}

const wrapperByTheme = {
  light: "bg-[#f5f5f7] ring-1 ring-black/5",
  dark: "bg-zinc-900 ring-1 ring-zinc-800",
} as const;

const primaryByTheme = {
  light: "bg-[#1d1d1f] text-white hover:bg-black",
  dark: "bg-violet-600 text-white hover:bg-violet-500",
} as const;

const secondaryByTheme = {
  light: "bg-[#f5f5f7] text-[#1d1d1f] hover:bg-[#ebebed]",
  dark: "bg-zinc-900 text-zinc-200 border border-zinc-800 hover:bg-zinc-800 hover:text-white",
} as const;

const linkBase =
  "inline-flex min-h-11 items-center gap-2 rounded-full px-5 py-3 text-sm font-medium transition-colors font-[family-name:var(--font-inter)]";

/**
 * Карта парка. Виджет Яндекса весит около 2 МБ и ставит свои cookie, поэтому
 * сервер отдаёт заглушку с адресом и ссылками, а iframe подключает
 * YandexMapFrame, когда блок действительно понадобился.
 */
export function YandexMap({
  lat,
  lon,
  zoom = 16,
  title,
  address,
  theme = "light",
  className = "aspect-[4/3] min-h-[400px]",
  orgId,
}: YandexMapProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className={`relative w-full overflow-hidden rounded-3xl ${wrapperByTheme[theme]} ${className}`}>
        <YandexMapFrame
          src={buildYandexEmbedUrl(lat, lon, zoom, orgId)}
          title={title}
          address={address}
          theme={theme}
        />
      </div>
      <div className="flex flex-wrap gap-3">
        <a
          href={buildYandexRouteUrl(lat, lon, zoom)}
          target="_blank"
          rel="noopener noreferrer"
          className={`${linkBase} ${primaryByTheme[theme]}`}
        >
          Построить маршрут
        </a>
        {orgId && (
          <a
            href={buildYandexOrgUrl(lat, lon, zoom, orgId)}
            target="_blank"
            rel="noopener noreferrer"
            className={`${linkBase} ${secondaryByTheme[theme]}`}
          >
            Открыть в Яндекс Картах
          </a>
        )}
      </div>
    </div>
  );
}
