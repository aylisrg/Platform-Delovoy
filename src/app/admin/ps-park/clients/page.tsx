import { ClientsList } from "@/components/admin/clients/clients-list";
import { listClients } from "@/modules/clients/service";
import { requireAdminSectionPage } from "@/lib/require-admin-section-page";

// F8: per-module guests view. A manager who has access to `ps-park` (module
// section grant or SUPERADMIN) sees only guests who have at least one
// PS Park booking. Editing a guest's card from here still requires the
// same `canViewClient` check on the detail page.
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

export default async function PsParkClientsListPage() {
  await requireAdminSectionPage("ps-park");

  const { clients, total } = await listClients({
    moduleSlug: "ps-park",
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
      moduleSlug="ps-park"
    />
  );
}
