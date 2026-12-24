import { describe, expect, it } from "vitest";
import {
  OG_IMAGE,
  SITE_URL,
  breadcrumbJsonLd,
  faqJsonLd,
  hourToTime,
  minPrice,
  openingHoursJsonLd,
  pageMetadata,
  placeJsonLd,
  priceFromJsonLd,
} from "../site";

describe("pageMetadata", () => {
  const meta = pageMetadata({ title: "Заголовок", description: "Описание", path: "/gazebos" });

  it("не добавляет к заголовку шаблон и ставит canonical своей страницы", () => {
    expect(meta.title).toEqual({ absolute: "Заголовок" });
    expect(meta.alternates?.canonical).toBe("/gazebos");
  });

  it("отдаёт превью, которое существует, и в Open Graph, и в Twitter", () => {
    expect(meta.openGraph).toMatchObject({ title: "Заголовок", url: "/gazebos", images: [OG_IMAGE] });
    expect(meta.twitter).toMatchObject({ images: ["/opengraph-image"] });
  });
});

describe("разметка schema.org", () => {
  it("собирает карточку направления с общим адресом", () => {
    const place = placeJsonLd({
      type: "LocalBusiness",
      path: "/gazebos",
      name: "Барбекю Парк",
      description: "Беседки",
      image: "/media/a.webp",
      telephone: "+70000000000",
    });
    expect(place).toMatchObject({
      "@type": "LocalBusiness",
      "@id": `${SITE_URL}/gazebos`,
      image: `${SITE_URL}/media/a.webp`,
      telephone: "+70000000000",
      address: { addressLocality: "Селятино" },
    });
  });

  it("не публикует предложение без цены", () => {
    expect(priceFromJsonLd("Аренда", null, "час")).toEqual({});
    expect(JSON.stringify(priceFromJsonLd("Аренда", 800, "час"))).toContain('"minPrice":800');
  });

  it("крошки ведут с главной на страницу", () => {
    expect(breadcrumbJsonLd("Кафе", "/cafe").itemListElement).toMatchObject([
      { position: 1, item: SITE_URL },
      { position: 2, name: "Кафе", item: `${SITE_URL}/cafe` },
    ]);
  });

  it("вопросы и часы работы попадают в разметку как есть", () => {
    expect(faqJsonLd([{ question: "Q?", answer: "A" }]).mainEntity[0]).toMatchObject({
      name: "Q?",
      acceptedAnswer: { text: "A" },
    });
    expect(openingHoursJsonLd("08:00", "20:00").dayOfWeek).toHaveLength(7);
  });
});

describe("minPrice", () => {
  it("берёт наименьшую положительную цену, в том числе из Decimal и строк", () => {
    expect(minPrice([1100, "800", { toString: () => "900" }, 0, null])).toBe(800);
  });

  it("без цен возвращает null", () => {
    expect(minPrice([])).toBeNull();
    expect(minPrice([null, 0, undefined, "нет"])).toBeNull();
  });
});

describe("hourToTime", () => {
  it.each([[9, "09:00"], [23, "23:00"], [24, "23:59"]])("%i → %s", (hour, time) => {
    expect(hourToTime(hour)).toBe(time);
  });
});
