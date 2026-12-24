"use client";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ContractActions } from "./contract-actions";
import { formatDate } from "@/lib/format";
import type { ContractStatus } from "@prisma/client";
import type { RentalApiBase } from "@/modules/rental/parks";

export type ExpiredContract = {
  id: string;
  /** Статус в БД: по дате договор истёк, но сам по себе статус не меняется. */
  dbStatus: ContractStatus;
  endDate: string;
  monthlyRate: number;
  tenant: { companyName: string };
  office: { number: string; building: number };
};

/**
 * Срок договора прошёл, а помещение по-прежнему занято. Освобождать его
 * автоматически нельзя (арендатор может продлеваться) — показываем менеджеру.
 */
export function ExpiredContractsCard({
  contracts,
  apiBase,
  canTerminate,
}: {
  contracts: ExpiredContract[];
  apiBase: RentalApiBase;
  canTerminate: boolean;
}) {
  if (contracts.length === 0) return null;

  return (
    <Card className="border-red-200">
      <CardHeader className="bg-red-50/50">
        <h2 className="font-semibold text-red-900">
          Договор истёк, помещение всё ещё занято
          <span className="ml-2 text-sm font-normal text-red-600">({contracts.length})</span>
        </h2>
        <p className="mt-1 text-sm text-red-800">
          Помещение нельзя сдать заново, а ставка учитывается в выручке. Продлите договор
          (вкладка «Договоры» → «Изм.», новая дата окончания) или расторгните его.
        </p>
      </CardHeader>
      <CardContent>
        <ul className="space-y-2">
          {contracts.map((c) => (
            <li
              key={c.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-red-50/50 px-3 py-2 text-sm"
            >
              <div className="flex items-center gap-3">
                <span className="font-medium text-zinc-900">
                  К{c.office.building}·{c.office.number}
                </span>
                <span className="text-zinc-600">{c.tenant.companyName}</span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-zinc-500">
                  {c.monthlyRate.toLocaleString("ru-RU")} ₽/мес
                </span>
                <Badge variant="danger">истёк {formatDate(c.endDate)}</Badge>
                <ContractActions
                  contractId={c.id}
                  currentStatus={c.dbStatus}
                  apiBase={apiBase}
                  canTerminate={canTerminate}
                />
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
