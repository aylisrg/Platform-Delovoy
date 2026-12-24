import type { Metadata } from "next";
import Link from "next/link";
import { getGuardedParkingInfo, getParkingPricing } from "@/modules/parking/service";
import { getPublicPhone } from "@/modules/telephony/service";
import { YandexMap, buildYandexRouteUrl } from "@/components/ui/yandex-map";
import { CallWidget } from "@/components/public/call-widget";
import { Navbar } from "@landing/components/navbar";
import { Footer } from "@landing/components/footer";
import { PARK_LOCATION } from "@/lib/park-location";
import { Faq } from "@/components/seo/faq";
import { JsonLd } from "@/components/seo/json-ld";
import {
  breadcrumbJsonLd,
  faqJsonLd,
  formatRub,
  minPrice,
  openingHoursJsonLd,
  pageMetadata,
  placeJsonLd,
  priceFromJsonLd,
  type FaqItem,
} from "@/lib/seo/site";
import type { ParkingPricing } from "@/modules/parking/types";

// Телефон берётся из конфигурации в БД (getPublicPhone) — рендерим по запросу,
// как на странице /gazebos, чтобы сборка не пыталась пререндерить без БД.
export const dynamic = "force-dynamic";

const ACCENT = "#16A34A";

export const metadata: Metadata = pageMetadata({
  title: "Охраняемая стоянка в Селятино для грузовых и легковых авто",
  description:
    "Платная стоянка на Киевском шоссе, 30 км от Москвы: оставить машину или грузовик на ночь, на сутки и дольше. Охрана и видеонаблюдение круглосуточно, въезд 24/7. Цены и маршрут.",
  path: "/avtostoyanka",
});

function buildFaq(pricing: ParkingPricing): FaqItem[] {
  return [
    {
      question: "Сколько стоит стоянка?",
      answer: `${pricing.tariffs
        .map((tariff) => `${tariff.vehicle} — ${formatRub(tariff.nightPrice)} за ночь, далее ${formatRub(tariff.dayPrice)} за сутки`)
        .join(". ")}. Ночь — ${pricing.nightWindow}.`,
    },
    {
      question: "Можно ли оставить грузовик?",
      answer: "Да, на площадке есть места и для грузовых, и для легковых автомобилей. Охрана на въезде покажет свободное.",
    },
    {
      question: "Можно ли приехать ночью?",
      answer: "Да, стоянка работает круглосуточно и без выходных: заехать и забрать машину можно в любое время.",
    },
    {
      question: "Как оплатить?",
      answer: "Наличными или онлайн, по тарифу за ночь или за сутки.",
    },
    {
      question: "Где находится стоянка?",
      answer: "Селятино, Промышленная ул., 1, территория бизнес-парка «Деловой». Это 30 км от Москвы по Киевскому шоссе.",
    },
  ];
}

// Иконки по порядку карточек преимуществ.
const FEATURE_ICONS = [
  // Охрана — щит
  "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  // Видеонаблюдение — камера
  "M23 7l-7 5 7 5V7zM1 5h15v14H1z",
  // Любой транспорт — грузовик
  "M1 3h15v13H1zM16 8h4l3 3v5h-7V8zM5.5 19a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM18.5 19a1.5 1.5 0 100-3 1.5 1.5 0 000 3z",
  // Освещение — лампочка
  "M9 18h6M10 22h4M12 2a7 7 0 00-4 12.7c.6.5 1 1.3 1 2.1V17h6v-.2c0-.8.4-1.6 1-2.1A7 7 0 0012 2z",
  // Ночь/сутки — часы
  "M12 22a10 10 0 100-20 10 10 0 000 20zM12 6v6l4 2",
  // Удобный въезд — точка на карте
  "M12 22s-8-7.5-8-13a8 8 0 0116 0c0 5.5-8 13-8 13zM12 9a3 3 0 100 6 3 3 0 000-6z",
];

export default async function AvtostoyankaPage() {
  const [info, phoneInfo] = await Promise.all([
    Promise.resolve(getGuardedParkingInfo()),
    getPublicPhone("parking"),
  ]);
  const pricing = getParkingPricing();
  const faq = buildFaq(pricing);

  return (
    <>
      <JsonLd
        graph={[
          breadcrumbJsonLd("Охраняемая стоянка", "/avtostoyanka"),
          placeJsonLd({
            type: "ParkingFacility",
            path: "/avtostoyanka",
            name: "Охраняемая стоянка бизнес-парка «Деловой»",
            description: "Платная охраняемая стоянка в Селятино для грузовых и легковых автомобилей, круглосуточно.",
            isAccessibleForFree: false,
            ...(phoneInfo && { telephone: phoneInfo.phone }),
            openingHoursSpecification: openingHoursJsonLd("00:00", "23:59"),
            ...priceFromJsonLd("Стоянка на сутки", minPrice(pricing.tariffs.map((tariff) => tariff.dayPrice)), "сутки"),
          }),
          faqJsonLd(faq),
        ]}
      />
      <div className="bg-white min-h-screen">
        <Navbar action={{ href: "#directions", label: "Как добраться" }} />

        {/* Hero */}
        <section className="relative overflow-hidden pt-28 pb-16 px-6">
          {/* Мягкий зелёный градиент-фон */}
          <div
            className="absolute inset-0 -z-10"
            style={{
              background:
                "radial-gradient(1200px 500px at 50% -10%, rgba(22,163,74,0.10), transparent 60%)",
            }}
          />
          <div className="max-w-[1200px] mx-auto">
            <Link
              href="/"
              className="text-[#86868b] hover:text-[#1d1d1f] text-sm font-[family-name:var(--font-inter)] transition-colors"
            >
              ← Главная
            </Link>
            <div className="mt-6 max-w-3xl">
              <span
                className="inline-block text-xs font-medium px-3 py-1 rounded-full font-[family-name:var(--font-inter)]"
                style={{ backgroundColor: `${ACCENT}18`, color: ACCENT }}
              >
                Отдельная услуга · для всех
              </span>
              <h1
                className="font-[family-name:var(--font-manrope)] font-[500] text-[#1d1d1f] mt-5"
                style={{ fontSize: "clamp(38px, 6vw, 64px)", letterSpacing: "-2px", lineHeight: 0.98 }}
              >
                Охраняемая стоянка в&nbsp;Селятино
              </h1>
              <p className="text-[#4b4b4f] font-[family-name:var(--font-inter)] text-lg mt-5 leading-relaxed">
                {info.tagline}. Для легковых и грузовых автомобилей: круглосуточный въезд,
                видеонаблюдение и освещение, 30 км от Москвы по Киевскому шоссе.
              </p>

              <div className="flex flex-wrap items-center gap-3 mt-8">
                {phoneInfo && (
                  <a
                    href={`tel:${phoneInfo.phone}`}
                    className="inline-flex items-center gap-2 bg-[#1d1d1f] text-white font-[family-name:var(--font-manrope)] font-medium text-sm px-5 py-3 rounded-full hover:bg-black transition-colors"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 13.5a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 2.69h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L7.91 9.4a16 16 0 0 0 6.29 6.29l.94-.94a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
                    </svg>
                    Позвонить {phoneInfo.displayPhone}
                  </a>
                )}
                <a
                  href={buildYandexRouteUrl(PARK_LOCATION.lat, PARK_LOCATION.lon, 16)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-2 font-[family-name:var(--font-inter)] font-medium text-sm px-5 py-3 rounded-full text-white transition-opacity hover:opacity-90"
                  style={{ backgroundColor: "#15803D" }}
                >
                  Построить маршрут
                </a>
                <a
                  href="#price"
                  className="inline-flex items-center gap-2 font-[family-name:var(--font-inter)] font-medium text-sm px-5 py-3 rounded-full transition-colors"
                  style={{ backgroundColor: `${ACCENT}15`, color: ACCENT }}
                >
                  Смотреть прайс
                </a>
              </div>

              {/* Chips: режим работы + адрес */}
              <div className="flex flex-wrap gap-x-8 gap-y-2 mt-8 text-sm font-[family-name:var(--font-inter)]">
                <span className="text-[#86868b]">
                  <span className="text-[#1d1d1f] font-medium">Режим работы:</span> {info.hours}
                </span>
                <span className="text-[#86868b]">
                  <span className="text-[#1d1d1f] font-medium">Адрес:</span> {info.address}
                </span>
              </div>
            </div>
          </div>
        </section>

        {phoneInfo && (
          <CallWidget
            phone={phoneInfo.phone}
            displayPhone={phoneInfo.displayPhone}
            variant="light"
          />
        )}

        {/* Преимущества */}
        <section className="px-6 py-20 border-t border-black/[0.04]">
          <div className="max-w-[1200px] mx-auto">
            <h2
              className="font-[family-name:var(--font-manrope)] font-[500] text-[#1d1d1f] mb-10"
              style={{ fontSize: "clamp(26px, 3.2vw, 36px)", letterSpacing: "-1px" }}
            >
              Почему у нас спокойно за авто
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {info.features.map((f, i) => (
                <div
                  key={f.title}
                  className="bg-[#f5f5f7] rounded-2xl p-6 hover:bg-[#efeff1] transition-colors"
                >
                  <div
                    className="w-11 h-11 rounded-xl flex items-center justify-center mb-4"
                    style={{ backgroundColor: `${ACCENT}18`, color: ACCENT }}
                  >
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d={FEATURE_ICONS[i % FEATURE_ICONS.length]} />
                    </svg>
                  </div>
                  <h3 className="font-[family-name:var(--font-manrope)] font-semibold text-[#1d1d1f] text-lg mb-1">
                    {f.title}
                  </h3>
                  <p className="text-[#86868b] font-[family-name:var(--font-inter)] text-sm leading-relaxed">
                    {f.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Прайс */}
        <section id="price" className="px-6 py-20 border-t border-black/[0.04]">
          <div className="max-w-[900px] mx-auto">
            <h2
              className="font-[family-name:var(--font-manrope)] font-[500] text-[#1d1d1f]"
              style={{ fontSize: "clamp(26px, 3.2vw, 36px)", letterSpacing: "-1px" }}
            >
              Прайс
            </h2>
            <p className="text-[#86868b] font-[family-name:var(--font-inter)] text-sm mt-3">
              Ночной тариф — {pricing.nightWindow}. При более длительном хранении действует суточная ставка.
            </p>

            {/* Desktop table */}
            <div className="hidden sm:block mt-8 overflow-hidden rounded-2xl border border-black/[0.06]">
              <table className="w-full text-sm font-[family-name:var(--font-inter)]">
                <thead className="bg-[#f5f5f7] text-[#86868b]">
                  <tr>
                    <th className="text-left px-6 py-4 font-medium">Транспорт</th>
                    <th className="text-right px-6 py-4 font-medium">Ночь ({pricing.nightWindow})</th>
                    <th className="text-right px-6 py-4 font-medium">Далее, сутки</th>
                  </tr>
                </thead>
                <tbody className="text-[#1d1d1f]">
                  {pricing.tariffs.map((t, i) => (
                    <tr key={t.vehicle} className={i > 0 ? "border-t border-black/[0.04]" : ""}>
                      <td className="px-6 py-4 font-medium">{t.vehicle}</td>
                      <td className="px-6 py-4 text-right tabular-nums">{formatRub(t.nightPrice)}</td>
                      <td className="px-6 py-4 text-right tabular-nums">{formatRub(t.dayPrice)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <div className="sm:hidden mt-8 grid gap-4">
              {pricing.tariffs.map((t) => (
                <div key={t.vehicle} className="bg-[#f5f5f7] rounded-2xl p-5 font-[family-name:var(--font-inter)]">
                  <div className="font-[family-name:var(--font-manrope)] font-semibold text-[#1d1d1f] mb-3">
                    {t.vehicle}
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div>
                      <div className="text-xs text-[#86868b] mb-1">Ночь</div>
                      <div className="text-[#1d1d1f] tabular-nums">{formatRub(t.nightPrice)}</div>
                    </div>
                    <div>
                      <div className="text-xs text-[#86868b] mb-1">Сутки</div>
                      <div className="text-[#1d1d1f] tabular-nums">{formatRub(t.dayPrice)}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Как это работает */}
        <section className="px-6 py-20 border-t border-black/[0.04]">
          <div className="max-w-[1200px] mx-auto">
            <h2
              className="font-[family-name:var(--font-manrope)] font-[500] text-[#1d1d1f] mb-10"
              style={{ fontSize: "clamp(26px, 3.2vw, 36px)", letterSpacing: "-1px" }}
            >
              Как это работает
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {info.steps.map((s, i) => (
                <div key={s.title} className="relative">
                  <div
                    className="w-9 h-9 rounded-full flex items-center justify-center font-[family-name:var(--font-manrope)] font-semibold text-sm mb-4"
                    style={{ backgroundColor: ACCENT, color: "white" }}
                  >
                    {i + 1}
                  </div>
                  <h3 className="font-[family-name:var(--font-manrope)] font-semibold text-[#1d1d1f] mb-1">
                    {s.title}
                  </h3>
                  <p className="text-[#86868b] font-[family-name:var(--font-inter)] text-sm leading-relaxed">
                    {s.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Как добраться */}
        <section id="directions" className="scroll-mt-14 px-6 py-20 border-t border-black/[0.04]">
          <div className="max-w-[1200px] mx-auto">
            <div className="mb-8">
              <h2
                className="font-[family-name:var(--font-manrope)] font-[500] text-[#1d1d1f]"
                style={{ fontSize: "clamp(26px, 3.2vw, 36px)", letterSpacing: "-1px" }}
              >
                Как добраться
              </h2>
              <p className="text-[#86868b] font-[family-name:var(--font-inter)] text-sm mt-3">
                {info.address} · 30 км от Москвы по Киевскому шоссе.
              </p>
            </div>
            <YandexMap
              lat={PARK_LOCATION.lat}
              lon={PARK_LOCATION.lon}
              zoom={16}
              title="Охраняемая автостоянка — бизнес-парк «Деловой», Селятино"
              address="Селятино, Промышленная ул., 1 — въезд на территорию бизнес-парка «Деловой»"
              theme="light"
              className="aspect-[4/3] min-h-[300px] sm:aspect-[16/9] sm:min-h-[420px]"
            />
          </div>
        </section>

        <Faq items={faq} />

        {/* CTA */}
        <section className="px-6 pb-24">
          <div className="max-w-[1200px] mx-auto">
            <div
              className="rounded-3xl px-8 py-14 text-center"
              style={{ backgroundColor: `${ACCENT}12` }}
            >
              <h2
                className="font-[family-name:var(--font-manrope)] font-[500] text-[#1d1d1f]"
                style={{ fontSize: "clamp(24px, 3vw, 34px)", letterSpacing: "-1px" }}
              >
                Нужно оставить машину?
              </h2>
              <p className="text-[#4b4b4f] font-[family-name:var(--font-inter)] text-base mt-3 max-w-xl mx-auto">
                {phoneInfo ? "Позвоните — подскажем свободные места и ответим на вопросы. Или заезжайте сразу, площадка работает круглосуточно." : "Заезжайте круглосуточно. Охрана на въезде подскажет свободное место и условия размещения автомобиля."}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 mt-8">
                {phoneInfo && (
                  <a
                    href={`tel:${phoneInfo.phone}`}
                    className="inline-flex items-center gap-2 bg-[#1d1d1f] text-white font-[family-name:var(--font-manrope)] font-medium text-sm px-6 py-3.5 rounded-full hover:bg-black transition-colors"
                  >
                    Позвонить {phoneInfo.displayPhone}
                  </a>
                )}
                <a
                  href={buildYandexRouteUrl(PARK_LOCATION.lat, PARK_LOCATION.lon, 16)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 font-[family-name:var(--font-inter)] font-medium text-sm px-6 py-3.5 rounded-full bg-white text-[#1d1d1f] hover:bg-[#f5f5f7] transition-colors"
                >
                  Построить маршрут
                </a>
              </div>
            </div>
          </div>
        </section>

        <Footer />
      </div>
    </>
  );
}
