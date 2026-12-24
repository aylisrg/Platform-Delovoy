import type { Prisma } from "@prisma/client";

/**
 * Статус абонемента обновляется лениво, при чтении списка или карточки, поэтому
 * просроченный пасс может всё ещё числиться ACTIVE. Индекс «один ACTIVE на
 * гостя» таких тонкостей не знает и не пустит новый — перед активацией
 * закрываем всё, что активным быть уже не должно. EXPIRED важнее DEPLETED.
 */
export async function closeStaleSubscriptions(
  client: Pick<Prisma.TransactionClient, "subscription">,
  userId: string
): Promise<void> {
  await client.subscription.updateMany({
    where: { userId, status: "ACTIVE", validTo: { lt: new Date() } },
    data: { status: "EXPIRED" },
  });
  await client.subscription.updateMany({
    where: { userId, status: "ACTIVE", remainingHours: { lte: 0 } },
    data: { status: "DEPLETED" },
  });
}
