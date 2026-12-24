import { prisma } from "@/lib/db";

export type GuestMatch = { name: string; phone: string };

const MAX_RESULTS = 8;
const SCAN_LIMIT = 50;

/**
 * Автокомплит гостя по телефону в quick-форме (#666, AC-4: обязан работать
 * для MANAGER без назначения на модуль `clients`). Ищет по `Booking` того же
 * `moduleSlug`, а не по общему `User`/CRM — оператор видит только гостей,
 * реально бронировавших СВОЙ модуль, без доступа к кросс-модульным данным,
 * которые отдаёт `/api/admin/clients`.
 */
export async function searchGuestsByPhone(moduleSlug: string, phone: string): Promise<GuestMatch[]> {
  const bookings = await prisma.booking.findMany({
    where: {
      moduleSlug,
      deletedAt: null,
      // Бронь из личного кабинета и бота хранит гостя в учётной записи.
      OR: [{ clientPhone: { contains: phone } }, { user: { phone: { contains: phone } } }],
    },
    select: {
      clientName: true,
      clientPhone: true,
      createdAt: true,
      user: { select: { name: true, phone: true } },
    },
    orderBy: { createdAt: "desc" },
    take: SCAN_LIMIT,
  });

  const seen = new Map<string, GuestMatch>();
  for (const b of bookings) {
    const guestPhone = b.clientPhone ?? b.user?.phone;
    const guestName = b.clientName ?? b.user?.name;
    if (!guestPhone || !guestName || !guestPhone.includes(phone) || seen.has(guestPhone)) continue;
    seen.set(guestPhone, { name: guestName, phone: guestPhone });
    if (seen.size >= MAX_RESULTS) break;
  }
  return [...seen.values()];
}
