import type { Metadata } from "next";
import Link from "next/link";
import { after } from "next/server";
import { headers } from "next/headers";
import { listResources, isPublicBookingEnabled, getMinBookingHours } from "@/modules/gazebos/service";
import { getPublicPhone } from "@/modules/telephony/service";
import { BookOnlineButton, StickyBookingCta } from "@/components/public/gazebos/booking-cta";
import { GazeboList, GazeboNumberLinks } from "@/components/public/gazebos/gazebo-list";
import styles from "@/components/public/gazebos/gazebos.module.css";
import { getGazeboWorkingHours } from "@/components/public/gazebos/gazebo-presentation";
import { GAZEBO_INCLUDED } from "@/components/public/gazebos/gazebo-content";
import { BookingFlow } from "@/components/public/gazebos/booking-flow";
import { PricingSection } from "@/components/public/gazebos/pricing-section";
import { ParkingSection } from "@/components/public/gazebos/parking-section";
import { CallWidget } from "@/components/public/call-widget";
import { Navbar } from "@landing/components/navbar";
import { Footer } from "@landing/components/footer";
import { deriveSessionKeyFromHeaders, isPrefetchOrBot, recordFunnelStep } from "@/modules/analytics/product-events";
import { PUBLIC_CONTACTS } from "@/lib/public-contacts";
import { buildPublicPriceRows } from "@/modules/gazebos/pricing";
import type { GazeboResource } from "@/modules/gazebos/types";
import { buildCancellationSummary } from "@/modules/booking/cancellation-summary";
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

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: "Аренда беседок с мангалом в Подмосковье — Барбекю Парк, Селятино",
  description:
    "Снять беседку для шашлыка в Селятино, 30 км от Москвы по Киевскому шоссе. Пять закрытых беседок с отоплением на 12–30 человек, мангал, уголь и шампуры включены. Фото, цены, бронь онлайн.",
  path: "/gazebos",
});

function buildFaq(resources: GazeboResource[], minBookingHours: number): FaqItem[] {
  const prices = buildPublicPriceRows(resources);
  const weekday = minPrice(prices.map((row) => row.weekdayHour));
  const weekend = minPrice(prices.map((row) => row.weekendHour));
  const capacities = resources.map((resource) => resource.capacity ?? 0).filter((value) => value > 0);
  const cancellation = buildCancellationSummary();

  return [
    ...(weekday !== null && weekend !== null
      ? [{
          question: "Сколько стоит снять беседку с мангалом?",
          answer: `С понедельника по четверг — от ${formatRub(weekday)} в час, с пятницы по воскресенье — от ${formatRub(weekend)} в час. Минимальное время — ${minBookingHours} ч. Вы платите по часам, но не больше цены за день.`,
        }]
      : []),
    {
      question: "Что входит в аренду беседки?",
      answer: `${GAZEBO_INCLUDED.join("; ")}.`,
    },
    {
      question: "Можно ли снять беседку зимой?",
      answer: "Да. Беседки закрытые и с отоплением, поэтому компания сидит в тепле. Мангал стоит на улице у беседки, под навесом.",
    },
    ...(capacities.length > 0
      ? [{
          question: "На сколько человек рассчитаны беседки?",
          answer: `Самая маленькая — до ${Math.min(...capacities)} человек, самая большая — до ${Math.max(...capacities)}. Подойдут и для дня рождения, и для корпоратива.`,
        }]
      : []),
    {
      question: "Можно ли отменить или перенести бронь?",
      answer: cancellation.lines.slice(0, 2).join(" "),
    },
    {
      question: "Можно ли приехать с собакой?",
      answer: "Да, на поводке, а мелкие породы — в переноске.",
    },
  ];
}

export default async function GazebosPage() {
  const headersList = await headers();
  if (!isPrefetchOrBot(headersList)) {
    // First-party воронка (US-1 эпика #583, ADR 2026-09-16).
    after(() => {
      recordFunnelStep({ funnel: "gazebos", step: "view", sessionKey: deriveSessionKeyFromHeaders(headersList) });
    });
  }

  const [resources, phoneInfo, bookingEnabled, minBookingHours] = await Promise.all([
    listResources(true),
    getPublicPhone("gazebos"),
    isPublicBookingEnabled(),
    getMinBookingHours(),
  ]);

  const workingHours = getGazeboWorkingHours(resources);
  const [opens, closes] = workingHours?.split("–") ?? [];
  const faq = buildFaq(resources, minBookingHours);

  return (
    <>
      <JsonLd
        graph={[
          breadcrumbJsonLd("Аренда беседок", "/gazebos"),
          placeJsonLd({
            type: "LocalBusiness",
            path: "/gazebos",
            name: "Барбекю Парк",
            description: "Аренда закрытых беседок с мангалом и отоплением на 12–30 человек в Селятино.",
            image: "/media/IMG_3724_Custom.JPG.webp",
            telephone: PUBLIC_CONTACTS.gazebos.phone,
            ...(opens && closes && { openingHoursSpecification: openingHoursJsonLd(opens, closes) }),
            ...priceFromJsonLd("Аренда беседки с мангалом", minPrice(resources.map((item) => item.pricePerHour)), "час"),
          }),
          faqJsonLd(faq),
        ]}
      />
      <div className={styles.page}>
        <Navbar collapseAt="xl" action={bookingEnabled
          ? { href: "#booking", label: "Забронировать" }
          : { href: "#gazebo-help", label: "Помочь с выбором" }} />

        <main>
          <div className={styles.introSurface}>
          <section className={`${styles.container} ${styles.intro}`} aria-labelledby="gazebos-heading">
            <nav className={styles.breadcrumbs} aria-label="Хлебные крошки">
              <Link href="/">Главная</Link><span aria-hidden="true">/</span>
              <span aria-current="page">Аренда беседок</span>
            </nav>
            <h1 id="gazebos-heading" className={styles.title}>Аренда беседок с&nbsp;мангалом</h1>
            <p className={styles.tagline}>Барбекю Парк в Селятино</p>
            <p className={styles.introText}>Пять закрытых беседок с отоплением для шашлыков, дня рождения или корпоратива. Выберите беседку по фото и забронируйте время.</p>
            <div className={styles.introActions}>
              {bookingEnabled && <BookOnlineButton source="hero" className={styles.textLink}>Забронировать онлайн →</BookOnlineButton>}
              {phoneInfo && <a href={`tel:${phoneInfo.phone}`} data-testid="hero-phone" className={styles.textLink}>{phoneInfo.displayPhone}</a>}
            </div>
            {/* Комплект по п. 6.6 оферты — общий для всех беседок, поэтому один раз, а не в каждой карточке. */}
            <div className={styles.included}>
              <h2 id="gazebos-included">В аренду любой беседки входит</h2>
              <ul className={styles.includedList} aria-labelledby="gazebos-included">
                {GAZEBO_INCLUDED.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>
          </section>

            <div className={`${styles.container} ${styles.selectionBar}`}>
              <GazeboNumberLinks resources={resources} />
              <p className={styles.hours}>{workingHours && <>{workingHours} · </>}Минимум {minBookingHours} ч</p>
            </div>
          </div>
          <section className={`${styles.container} ${styles.selection}`} aria-label="Беседки и фотографии">
            <GazeboList resources={resources} bookingEnabled={bookingEnabled} minBookingHours={minBookingHours}>
              <aside id="gazebo-help" className={styles.help} aria-labelledby="gazebo-help-title">
                <h2 id="gazebo-help-title">Нужна помощь с выбором?</h2>
                <p>Подскажем, какая беседка подойдёт вашей компании, и поможем с бронью.</p>
                <h3>Как забронировать</h3>
                <ol className={styles.steps}>
                  <li><span aria-hidden="true">1</span>Выберите беседку по фото</li>
                  <li><span aria-hidden="true">2</span>Укажите дату и время</li>
                  <li><span aria-hidden="true">3</span>Проверьте детали и подтвердите бронь</li>
                </ol>
                {phoneInfo
                  ? <a href={`tel:${phoneInfo.phone}`} className={styles.primaryButton}>{phoneInfo.displayPhone}</a>
                  : <Link href="/#contacts" className={styles.primaryButton}>Связаться с нами</Link>}
              </aside>
            </GazeboList>
          </section>

        <section id="booking" className={styles.bookingSection} aria-label="Бронирование беседки">
          <div className={styles.container}>
          <div className={styles.bookingInner}>
            {bookingEnabled ? (
              <BookingFlow />
            ) : (
              <div className="rounded-2xl border border-black/[0.06] bg-zinc-50 px-6 py-12 text-center">
                <h2 className="font-[family-name:var(--font-manrope)] font-medium text-zinc-900 text-2xl">
                  Онлайн-бронирование временно недоступно
                </h2>
                <p className="text-zinc-500 font-[family-name:var(--font-inter)] text-base mt-3 max-w-md mx-auto leading-relaxed">
                  Мы принимаем брони по телефону. Позвоните нам — поможем выбрать
                  беседку и подберём время.
                </p>
                {phoneInfo && (
                  <a
                    href={`tel:${phoneInfo.phone}`}
                    className={`${styles.primaryButton} mt-6`}
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 13.5a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 2.69h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L7.91 9.4a16 16 0 0 0 6.29 6.29l.94-.94a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
                    </svg>
                    {phoneInfo.displayPhone}
                  </a>
                )}
              </div>
            )}
          </div>
          </div>
        </section>

        {/* Call widget */}
        {phoneInfo && (
          <CallWidget
            phone={phoneInfo.phone}
            displayPhone={phoneInfo.displayPhone}
            variant="light"
          />
        )}

        {/* Pricing & extras */}
        <PricingSection resources={resources} />

        {/* Автостоянка */}
        <ParkingSection />

        <Faq items={faq} />
        </main>

        {/* Sticky CTA на мобиле (~70px) не должен перекрывать низ футера (#1085). */}
        <div data-testid="footer-wrap" className={bookingEnabled ? "pb-24 md:pb-0" : undefined}>
          <Footer />
        </div>
        {bookingEnabled && <StickyBookingCta />}
      </div>
    </>
  );
}
