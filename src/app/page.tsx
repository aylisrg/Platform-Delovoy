import type { Metadata } from "next";
import { Navbar } from "@landing/components/navbar";
import { HeroSectionWithVideo } from "@landing/components/hero-section-with-video";
import { OfficesSection } from "@landing/components/offices-section";
import { getPublicOffices } from "@/modules/rental/service";
import { ServicesSection } from "@landing/components/services-section";
import { AdvantagesSection } from "@landing/components/advantages-section";
import { ReviewsSection } from "@landing/components/reviews-section";
import { ContactsSection } from "@landing/components/contacts-section";
import { Footer } from "@landing/components/footer";
import { FadeInSection } from "@/components/ui/fade-in-section";
import { PARK_LOCATION } from "@/lib/park-location";
import { PUBLIC_CONTACTS } from "@/lib/public-contacts";
import { JsonLd } from "@/components/seo/json-ld";
import { SITE_NAME, SITE_URL, WEEKDAYS, openingHoursJsonLd, pageMetadata, placeJsonLd } from "@/lib/seo/site";

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: "Бизнес-парк «Деловой» в Селятино — офисы, беседки, PS5, кафе",
  description:
    "Селятино, Промышленная ул., 1, 30 км от Москвы по Киевскому шоссе. Аренда офисов от 15 м², беседки с мангалом для шашлыков и корпоратива, PlayStation 5 по часам, кафе и охраняемая стоянка.",
  path: "/",
});

const SERVICES = [
  { name: "Аренда офисов", path: "/rental" },
  { name: "Аренда беседок с мангалом", path: "/gazebos" },
  { name: "PlayStation 5 по часам", path: "/ps-park" },
  { name: "Кафе с доставкой в офис", path: "/cafe" },
  { name: "Охраняемая стоянка", path: "/avtostoyanka" },
] as const;

// Рейтинга в разметке нет намеренно: отзывы собраны на Яндекс Картах, а Google
// не принимает оценки, которые организация публикует о себе сама.
const jsonLd = [
  {
    "@type": "WebSite",
    "@id": `${SITE_URL}/#website`,
    url: SITE_URL,
    name: SITE_NAME,
    alternateName: "Бизнес-парк «Деловой»",
    inLanguage: "ru",
  },
  placeJsonLd({
    type: "LocalBusiness",
    path: "/",
    name: "Бизнес-парк «Деловой»",
    alternateName: SITE_NAME,
    description: "Бизнес-парк в Селятино: офисы, беседки с мангалом, PlayStation-клуб, кафе и охраняемая стоянка.",
    image: "/media/hero-poster.jpg",
    logo: `${SITE_URL}/icons/webapp-512.png`,
    telephone: PUBLIC_CONTACTS.rental.phone,
    contactPoint: Object.values(PUBLIC_CONTACTS).map((contact) => ({
      "@type": "ContactPoint",
      contactType: contact.label,
      telephone: contact.phone,
      availableLanguage: "Russian",
    })),
    sameAs: [`https://yandex.ru/maps/org/${PARK_LOCATION.orgId}/`],
    openingHoursSpecification: [
      openingHoursJsonLd("08:00", "20:00", WEEKDAYS),
      openingHoursJsonLd("10:00", "18:00", ["Saturday", "Sunday"]),
    ],
    hasOfferCatalog: {
      "@type": "OfferCatalog",
      name: "Услуги бизнес-парка",
      itemListElement: SERVICES.map(({ name, path }) => ({
        "@type": "Offer",
        url: `${SITE_URL}${path}`,
        itemOffered: { "@type": "Service", name, url: `${SITE_URL}${path}` },
      })),
    },
  }),
];

export default async function Home() {
  const offices = await getPublicOffices();
  const availableCount = offices?.filter((office) => office.status === "AVAILABLE").length ?? null;
  return (
    <>
      <JsonLd graph={jsonLd} />
      <div className="bg-white min-h-screen">
        <Navbar />
        <HeroSectionWithVideo />
        <OfficesSection availableCount={availableCount} />
        <FadeInSection delay={0}>
          <ServicesSection />
        </FadeInSection>
        <FadeInSection delay={0.05}>
          <AdvantagesSection />
        </FadeInSection>
        <FadeInSection delay={0.05}>
          <ReviewsSection />
        </FadeInSection>
        <FadeInSection delay={0.05}>
          <ContactsSection />
        </FadeInSection>
        <Footer />
      </div>
    </>
  );
}
