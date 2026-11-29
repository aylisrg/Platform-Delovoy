import Link from "next/link";
import { StatsPage } from "@/components/admin/notifications/stats/stats-page";
import { auth } from "@/lib/auth";
import { AdminHeader } from "@/components/admin/header";
import { NotificationsTabs } from "@/components/admin/notifications/notifications-tabs";
import { NotificationRouting } from "@/components/admin/notifications/NotificationRouting";
import { WebPushOptIn } from "@/components/admin/notifications/WebPushOptIn";

export const dynamic = "force-dynamic";

export default async function NotificationsRoutingPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const session = await auth();
  const isSuperadmin = session?.user?.role === "SUPERADMIN";

  const rules = (await searchParams).view === "rules" || !isSuperadmin;
  return (
    <>
      <AdminHeader title="Уведомления" />
      <div className="space-y-6 p-4 lg:p-8">
        <NotificationsTabs active={rules ? "routing" : "stats"} isSuperadmin={isSuperadmin} />
        <p className="text-sm text-zinc-600">Общие правила задают доставку для команды. <Link href="/dashboard?section=profile" className="text-blue-700 underline">Мои личные уведомления</Link> настраиваются отдельно.</p>
        {!rules ? <StatsPage /> : <>
        {/* Web Push opt-in (PR 3 / overdue-session-reminders).
            Видна только MANAGER/SUPERADMIN — компонент сам делает RBAC guard. */}
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-zinc-500">
            Мои push-уведомления в этом браузере
          </h2>
          <WebPushOptIn />
        </section>
        <NotificationRouting />
        </>}
      </div>
    </>
  );
}
