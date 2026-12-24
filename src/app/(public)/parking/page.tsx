import type { Metadata } from "next";
import Link from "next/link";
import { getParkingInfo, getParkingPricing } from "@/modules/parking/service";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Navbar } from "@landing/components/navbar";
import { Footer } from "@landing/components/footer";
import { JsonLd } from "@/components/seo/json-ld";
import { breadcrumbJsonLd, formatRub, openingHoursJsonLd, pageMetadata, placeJsonLd } from "@/lib/seo/site";

// Static parking info — cache the page (ISR) and revalidate periodically so
// edits propagate without rebuilding, while still serving from cache.
export const revalidate = 600;

const info = getParkingInfo();

export const metadata: Metadata = pageMetadata({
  title: `Парковка бизнес-парка «Деловой», Селятино — ${info.totalSpots} мест`,
  description: `Парковка бизнес-парка в Селятино: ${info.tenantSpots} мест для арендаторов бесплатно и ${info.guestSpots} гостевых, первые 2 часа бесплатно. Круглосуточно. Отдельно — платная охраняемая стоянка.`,
  path: "/parking",
});

export default function ParkingPage() {
  const pricing = getParkingPricing();

  return (
    <>
      <JsonLd
        graph={[
          breadcrumbJsonLd("Парковка", "/parking"),
          placeJsonLd({
            type: "ParkingFacility",
            path: "/parking",
            name: "Парковка бизнес-парка «Деловой»",
            description: `Парковка на ${info.totalSpots} мест: ${info.tenantSpots} для арендаторов и ${info.guestSpots} гостевых.`,
            openingHoursSpecification: openingHoursJsonLd("00:00", "23:59"),
          }),
        ]}
      />
      <div className="min-h-screen bg-zinc-50">
        <Navbar />
        <div className="pt-14">
          <header className="bg-white border-b border-zinc-200">
            <div className="max-w-4xl mx-auto px-4 py-8">
              <h1 className="text-3xl font-bold text-zinc-900">Парковка бизнес-парка «Деловой»</h1>
              <p className="mt-2 text-zinc-600">
                {info.totalSpots} мест на территории в Селятино, круглосуточно.
                Нужно оставить машину надолго — есть{" "}
                <Link href="/avtostoyanka" className="text-blue-600 hover:underline">охраняемая стоянка</Link>.
              </p>
            </div>
          </header>

          <main className="max-w-4xl mx-auto px-4 py-8 space-y-8">
            {/* Stats */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Card>
                <CardContent>
                  <p className="text-sm text-zinc-500">Всего мест</p>
                  <p className="text-2xl font-bold text-zinc-900 mt-1">{info.totalSpots}</p>
                </CardContent>
              </Card>
              <Card>
                <CardContent>
                  <p className="text-sm text-zinc-500">Для арендаторов</p>
                  <p className="text-2xl font-bold text-zinc-900 mt-1">{info.tenantSpots}</p>
                </CardContent>
              </Card>
              <Card>
                <CardContent>
                  <p className="text-sm text-zinc-500">Гостевых мест</p>
                  <p className="text-2xl font-bold text-zinc-900 mt-1">{info.guestSpots}</p>
                </CardContent>
              </Card>
            </div>

            {/* Operating hours */}
            <Card>
              <CardContent>
                <h2 className="text-lg font-semibold text-zinc-900 mb-2">Режим работы</h2>
                <div className="flex items-center gap-2">
                  <Badge variant="success">Открыто</Badge>
                  <span className="text-zinc-600">{info.operatingHours}</span>
                </div>
              </CardContent>
            </Card>

            {/* Rules */}
            <Card>
              <CardContent>
                <h2 className="text-lg font-semibold text-zinc-900 mb-4">Правила парковки</h2>
                <ul className="space-y-3">
                  {info.rules.map((rule, i) => (
                    <li key={i} className="flex items-start gap-3 text-sm text-zinc-600">
                      <span className="mt-0.5 w-5 h-5 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center text-xs font-medium shrink-0">
                        {i + 1}
                      </span>
                      {rule}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            {/* Платная охраняемая автостоянка (гости барбекю-парка) */}
            <Card>
              <CardContent>
                <h2 className="text-lg font-semibold text-zinc-900 mb-2">
                  Платная охраняемая автостоянка
                </h2>
                <p className="text-sm text-zinc-600 mb-4">
                  Для гостей{" "}
                  <Link href="/gazebos" className="text-blue-600 hover:underline">
                    барбекю-парка
                  </Link>{" "}
                  — оставить машину под охраной на ночь ({pricing.nightWindow}).
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-zinc-100 text-left text-zinc-500">
                        <th className="pb-2 font-medium">Транспорт</th>
                        <th className="pb-2 font-medium text-right">Ночь</th>
                        <th className="pb-2 font-medium text-right">Далее, сутки</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pricing.tariffs.map((t) => (
                        <tr key={t.vehicle} className="border-b border-zinc-50">
                          <td className="py-2.5 text-zinc-900">{t.vehicle}</td>
                          <td className="py-2.5 text-zinc-600 text-right tabular-nums">{formatRub(t.nightPrice)}</td>
                          <td className="py-2.5 text-zinc-600 text-right tabular-nums">{formatRub(t.dayPrice)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>

            {/* Contacts */}
            {info.contacts.phone && (
              <Card>
                <CardContent>
                  <h2 className="text-lg font-semibold text-zinc-900 mb-2">Контакты</h2>
                  <p className="text-sm text-zinc-600">
                    По вопросам парковки:{" "}
                    <a href={`tel:${info.contacts.phone.replace(/[^\d+]/g, "")}`} className="text-blue-600 hover:underline">
                      {info.contacts.phone}
                    </a>
                  </p>
                </CardContent>
              </Card>
            )}
          </main>
          <Footer />
        </div>
      </div>
    </>
  );
}
