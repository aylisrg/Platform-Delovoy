import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * Действующая ссылка на онлайн-оплату этой брони.
 *
 * Повторный запрос ссылки возвращает прежнюю: вторая живая ссылка на тот же
 * счёт — это возможность оплатить его дважды. `amount` — точная сумма либо
 * условие на неё: ссылка на большую сумму, чем осталось к оплате, не годится.
 */
export async function findLiveBookingPayment(
  bookingId: string,
  amount: number | Prisma.DecimalFilter
): Promise<{ id: string; confirmationUrl: string; amount: number } | null> {
  const payment = await prisma.payment.findFirst({
    where: {
      subjectType: "BOOKING",
      subjectId: bookingId,
      status: "PENDING",
      amount,
      confirmationUrl: { not: null },
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, confirmationUrl: true, amount: true },
  });
  if (!payment?.confirmationUrl) return null;
  return { id: payment.id, confirmationUrl: payment.confirmationUrl, amount: Number(payment.amount) };
}
