import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo/site";

// lastModified намеренно нет: раньше здесь стояло «сейчас» на каждый запрос, а
// дата, которая меняется без изменений страницы, учит поисковик её игнорировать.
// changeFrequency и priority Яндекс и Google не используют.
//
// Архивные редакции оферты (/oferta/v/*, /oferta/archive) сюда не входят: они
// noindex, в поиске должна быть одна действующая.
export const SITEMAP_PATHS = [
  "",
  "/rental",
  "/gazebos",
  "/ps-park",
  "/cafe",
  "/avtostoyanka",
  "/parking",
  "/oferta",
  "/privacy",
] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  return SITEMAP_PATHS.map((path) => ({ url: `${SITE_URL}${path}` }));
}
