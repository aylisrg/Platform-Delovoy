import { ClientsList } from "@/components/admin/clients/clients-list";
import { listClients } from "@/modules/clients/service";
import { requireAdminSectionPage } from "@/lib/require-admin-section-page";

// F8: per-module guests view for gazebos. Mirrors /admin/ps-park/clients.
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

export default async function GazebosClientsListPage() {
  await requireAdminSectionPage("gazebos");

  const { clients, total } = await listClients({
    moduleSlug: "gazebos",
    limit: PAGE_SIZE,
    offset: 0,
    sortBy: "lastActivity",
    sortOrder: "desc",
  });

  return (
    <ClientsList
      initialClients={clients.map((c) => ({
        id: c.id,
        name: c.name,
        email: c.email,
        phone: c.phone,
        bookingCount: c.bookingCount,
        totalSpent: c.totalSpent,
        lastActivityAt: c.lastActivityAt,
        createdAt: c.createdAt,
      }))}
      initialTotal={total}
      pageSize={PAGE_SIZE}
      moduleSlug="gazebos"
    />
  );
}
