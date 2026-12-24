"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { InquiryStatus } from "@prisma/client";
import type { RentalApiBase } from "@/modules/rental/parks";

type Props = {
  inquiryId: string;
  currentStatus: InquiryStatus;
  isRead: boolean;
  apiBase: RentalApiBase;
};

export function InquiryActions({ inquiryId, currentStatus, isRead, apiBase }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function update(data: Record<string, unknown>) {
    setError(null);
    try {
      const res = await fetch(`${apiBase}/inquiries/${inquiryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error?.message ?? "Ошибка сохранения");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить");
    }
  }

  if (currentStatus === "CONVERTED" || currentStatus === "CLOSED") {
    return null;
  }

  return (
    <div className="flex gap-1.5 flex-wrap">
      {!isRead && (
        <Button size="sm" onClick={() => update({ isRead: true })}>
          Прочитано
        </Button>
      )}
      {currentStatus === "NEW" && (
        <Button size="sm" onClick={() => update({ status: "IN_PROGRESS", isRead: true })}>
          В работу
        </Button>
      )}
      {currentStatus === "IN_PROGRESS" && (
        <Button size="sm" onClick={() => update({ status: "CONVERTED" })}>
          Клиент
        </Button>
      )}
      <Button size="sm" variant="danger" onClick={() => update({ status: "CLOSED" })}>
        Закрыть
      </Button>
      {error && <p className="w-full text-xs text-red-600">{error}</p>}
    </div>
  );
}
