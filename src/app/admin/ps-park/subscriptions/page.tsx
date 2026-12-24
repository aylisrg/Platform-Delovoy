import { requireAdminSectionPage } from "@/lib/require-admin-section-page";
import { SubscriptionsList } from "@/components/admin/subscriptions/subscriptions-list";

export const dynamic = "force-dynamic";

export default async function SubscriptionsPage() {
  await requireAdminSectionPage("ps-park");

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-zinc-900">Абонементы</h1>
        <p className="text-sm text-zinc-500 mt-1">
          Предоплаченные пакеты часов на гостя. F6 (MVP — только PS Park).
        </p>
      </div>
      <SubscriptionsList />
    </div>
  );
}
