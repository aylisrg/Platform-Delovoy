"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { ContractStatus } from "@prisma/client";
import type { RentalApiBase } from "@/modules/rental/parks";

type Props = {
  contractId: string;
  currentStatus: ContractStatus;
  apiBase: RentalApiBase;
  /** Расторгает договоры только суперадмин: остальным сервер ответит 403. */
  canTerminate: boolean;
};

export function ContractActions({ contractId, currentStatus, apiBase, canTerminate }: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(path: string, method: "PUT" | "POST", body: Record<string, unknown>) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase}/contracts/${contractId}${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error?.message ?? "Ошибка сохранения");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить");
    } finally {
      setSaving(false);
    }
  }

  function terminate() {
    if (!confirm("Расторгнуть договор? Помещение освободится, вернуть договор будет нельзя.")) return;
    void send("/terminate", "POST", {});
  }

  if (currentStatus === "EXPIRED" || currentStatus === "TERMINATED") {
    return null;
  }

  return (
    <div className="flex gap-2 flex-wrap">
      {currentStatus === "DRAFT" && (
        <Button size="sm" disabled={saving} onClick={() => send("", "PUT", { status: "ACTIVE" })}>
          Активировать
        </Button>
      )}
      {canTerminate && (currentStatus === "ACTIVE" || currentStatus === "EXPIRING") && (
        <Button size="sm" variant="danger" disabled={saving} onClick={terminate}>
          Расторгнуть
        </Button>
      )}
      {error && <p className="w-full text-xs text-red-600">{error}</p>}
    </div>
  );
}
