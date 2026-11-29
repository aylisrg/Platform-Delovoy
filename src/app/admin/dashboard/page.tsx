import { AdminHeader } from "@/components/admin/header";
import { ServerStatusCard } from "@/components/admin/server-status-card";
import { StatusWidget } from "@/components/admin/status-widget";
import { DashboardGrid } from "@/components/admin/dashboard-grid";
import { TelephonySummaryCard } from "@/components/admin/telephony/summary-card";
import { Suspense, type ReactNode } from "react";
import { auth } from "@/lib/auth";
import { getUserAdminSections } from "@/lib/permissions";
import { visibleTeamServices } from "@/lib/team-services";
import { getDashboardStats } from "@/modules/analytics/service";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const session = await auth();
  const sections = session?.user?.id ? await getUserAdminSections(session.user.id) : [];
  const stats = await getDashboardStats(sections);
  const cards: { id: string; node: ReactNode }[] = [];
  if (sections.includes("monitoring")) cards.push({ id: "server", node: <ServerStatusCard /> });
  if (stats) {
    if (stats.activeModules !== null) cards.push({
      id: "modules",
      node: <StatusWidget title="Активные модули" value={stats.activeModules} status="info" description={`из ${stats.totalModules} доступных`} href="/admin/modules" />,
    });
    const bookingLinks = [
      { label: "Барбекю Парк", href: "/admin/gazebos", count: stats.gazeboBookingsToday },
      { label: "Плей Парк", href: "/admin/ps-park", count: stats.psParkBookingsToday },
    ].filter((link): link is { label: string; href: string; count: number } => link.count !== null);
    if (bookingLinks.length > 0) cards.push({
      id: "bookings",
      node: <StatusWidget title="Бронирования сегодня" value={stats.bookingsToday} description="Сегодня по Москве" subLinks={bookingLinks} />,
    });
    if (stats.ordersToday !== null) cards.push({
      id: "orders",
      node: <StatusWidget title="Заказы сегодня" value={stats.ordersToday} description="Кафе · сегодня по Москве" href="/admin/cafe" />,
    });
  }
  const services = visibleTeamServices(session?.user?.role, sections).filter((service) => service.section !== "dashboard");
  const quickLinks = session?.user?.role === "SUPERADMIN"
    ? services.filter((service) => ["architect", "modules", "monitoring", "users"].includes(service.section))
    : services.slice(0, 4);

  return (
    <>
      <AdminHeader title="Дашборд" />
      <div className="p-4 lg:p-8">
        {stats === null && (
          <div role="alert" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p>Не удалось загрузить показатели. Данные временно недоступны.</p>
            <a href="/admin/dashboard" className="mt-2 inline-block underline">Повторить загрузку</a>
          </div>
        )}
        <div data-testid="dashboard-stats">
          <DashboardGrid storageKey="admin-dashboard-stats-order" className="grid grid-cols-1 gap-4 lg:gap-6 sm:grid-cols-2 lg:grid-cols-4" cards={cards} />
        </div>
        <Suspense fallback={<div className="mt-6 h-40 animate-pulse rounded-xl bg-zinc-100" aria-label="Загружаем статистику звонков" />}>
          <TelephonySummaryCard />
        </Suspense>
        {quickLinks.length > 0 && (
          <div className="mt-8">
            <h2 className="text-lg font-semibold text-zinc-900">Быстрый доступ</h2>
            <div className="mt-4">
              <DashboardGrid
                storageKey="admin-dashboard-quicklinks-order"
                className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
                cards={quickLinks.map((service) => ({ id: service.section, node: <QuickLink href={service.href} title={service.label} description={service.description} /> }))}
              />
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function QuickLink({ href, title, description }: { href: string; title: string; description: string }) {
  return (
    <a href={href} className="block rounded-xl border border-zinc-200 bg-white p-6 shadow-sm transition-shadow hover:shadow-md">
      <h3 className="font-semibold text-zinc-900">{title}</h3>
      <p className="mt-1 text-sm text-zinc-500">{description}</p>
    </a>
  );
}
