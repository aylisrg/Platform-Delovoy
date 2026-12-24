// @vitest-environment jsdom
//
// «Расторгнуть» и «Активировать» слали PATCH, которого у маршрута нет (405), и
// молчали об ошибке. А в разделе «НеДеловой» те же компоненты ходили в API
// Делового. Проверяем адрес, метод и видимую ошибку.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { ContractActions } from "../contract-actions";
import { ContractEditModal } from "../contract-edit-modal";
import { DealKanban } from "../deal-kanban";
import { DealModal } from "../deal-modal";
import { ExpiredContractsCard } from "../expired-contracts-card";
import { InquiryActions } from "../inquiry-actions";
import { MarkPaidButton } from "../mark-paid-button";
import { TenantEditModal } from "../tenant-edit-modal";

const ok = { ok: true, status: 200, json: async () => ({ success: true, data: {} }) } as Response;
const sent = (i = 0) => {
  const [url, init] = vi.mocked(fetch).mock.calls[i];
  return { url, method: init?.method, body: init?.body ? JSON.parse(init.body as string) : undefined };
};

beforeEach(() => {
  refresh.mockClear();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok));
  vi.stubGlobal("confirm", vi.fn(() => true));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ContractActions", () => {
  it("расторгает через POST /terminate своего парка", async () => {
    render(
      <ContractActions contractId="c1" currentStatus="ACTIVE" apiBase="/api/nedelovoy" canTerminate />
    );
    fireEvent.click(screen.getByText("Расторгнуть"));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toMatchObject({ url: "/api/nedelovoy/contracts/c1/terminate", method: "POST" });
  });

  it("активирует черновик через PUT", async () => {
    render(
      <ContractActions contractId="c1" currentStatus="DRAFT" apiBase="/api/rental" canTerminate={false} />
    );
    fireEvent.click(screen.getByText("Активировать"));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent()).toEqual({
      url: "/api/rental/contracts/c1",
      method: "PUT",
      body: { status: "ACTIVE" },
    });
  });

  it("показывает ошибку сервера и не предлагает расторжение без прав", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ success: false, error: { code: "X", message: "Помещение занято" } }),
    } as Response);
    render(
      <ContractActions contractId="c1" currentStatus="DRAFT" apiBase="/api/rental" canTerminate={false} />
    );
    fireEvent.click(screen.getByText("Активировать"));
    expect(await screen.findByText("Помещение занято")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();

    cleanup();
    render(
      <ContractActions contractId="c1" currentStatus="ACTIVE" apiBase="/api/rental" canTerminate={false} />
    );
    expect(screen.queryByText("Расторгнуть")).toBeNull();
  });
});

describe("действия раздела «НеДеловой» идут в его API", () => {
  it("оплата и заявка", async () => {
    render(<MarkPaidButton paymentId="p1" apiBase="/api/nedelovoy" />);
    fireEvent.click(screen.getByText("Отметить оплаченным"));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(sent().url).toBe("/api/nedelovoy/payments/p1");

    render(<InquiryActions inquiryId="i1" currentStatus="NEW" isRead={false} apiBase="/api/nedelovoy" />);
    fireEvent.click(screen.getByText("В работу"));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(sent(1).url).toBe("/api/nedelovoy/inquiries/i1");
  });
});

const contract = {
  id: "c1",
  startDate: "2026-01-01T00:00:00.000Z",
  endDate: "2026-11-30T00:00:00.000Z",
  pricePerSqm: 1000,
  monthlyRate: 50000,
  currency: "RUB",
  newPricePerSqm: 1200,
  priceIncreaseDate: "2026-06-01T00:00:00.000Z",
  deposit: 5000,
  contractNumber: "A-1",
  notes: "старая заметка",
  tenant: { companyName: "ООО Икс" },
  office: { number: "1", floor: 1, building: 1 },
};

describe("очистка полей", () => {
  it("договор: пустые поля уходят как null", async () => {
    const { container } = render(
      <ContractEditModal
        contract={{ ...contract, status: "ACTIVE" }}
        apiBase="/api/nedelovoy"
        open
        onClose={() => {}}
      />
    );
    fireEvent.change(screen.getByDisplayValue("старая заметка"), { target: { value: "" } });
    fireEvent.change(screen.getByDisplayValue("1200"), { target: { value: "" } });
    fireEvent.change(screen.getByDisplayValue("2026-06-01"), { target: { value: "" } });
    fireEvent.submit(container.querySelector("form")!);

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(sent()).toEqual({
      url: "/api/nedelovoy/contracts/c1",
      method: "PUT",
      body: { notes: null, newPricePerSqm: null, priceIncreaseDate: null },
    });
  });

  it("договор, истёкший только по дате, можно продлить", () => {
    render(
      <ContractEditModal
        contract={{ ...contract, status: "EXPIRED", dbStatus: "ACTIVE" }}
        apiBase="/api/rental"
        open
        onClose={() => {}}
      />
    );
    expect((screen.getByDisplayValue("2026-11-30") as HTMLInputElement).disabled).toBe(false);
  });

  it("арендатор: пустой телефон уходит как null", async () => {
    const { container } = render(
      <TenantEditModal
        tenant={{
          id: "t1",
          companyName: "ООО Икс",
          tenantType: "COMPANY",
          contactName: null,
          phone: "79990000000",
          email: null,
          inn: null,
          legalAddress: null,
          needsLegalAddress: false,
          notes: null,
        }}
        apiBase="/api/rental"
        open
        onClose={() => {}}
      />
    );
    fireEvent.change(screen.getByDisplayValue("79990000000"), { target: { value: "" } });
    fireEvent.submit(container.querySelector("form")!);

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(sent()).toMatchObject({ url: "/api/rental/tenants/t1", body: { phone: null } });
  });
});

const deal = {
  id: "d1",
  contactName: "Иван",
  phone: "+7",
  email: "a@x.ru",
  companyName: null,
  stage: "NEW_LEAD",
  priority: "WARM",
  source: "PHONE",
  sortOrder: 0,
  dealValue: 100,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  office: null,
} as never;

describe("сделки", () => {
  it("правка: очищенное поле — null, адрес — свой парк", async () => {
    const { container } = render(
      <DealModal deal={deal} offices={[]} apiBase="/api/nedelovoy" onClose={() => {}} />
    );
    fireEvent.change(screen.getByDisplayValue("a@x.ru"), { target: { value: "" } });
    fireEvent.submit(container.querySelector("form")!);

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(sent()).toMatchObject({
      url: "/api/nedelovoy/deals/d1",
      method: "PATCH",
      body: { email: null, dealValue: 100 },
    });
  });

  it("новая сделка с сервера появляется на доске после refresh", () => {
    const props = { offices: [], now: Date.now(), apiBase: "/api/rental" as const };
    const { rerender } = render(<DealKanban {...props} initialDeals={[]} />);
    expect(screen.queryByText("Иван")).toBeNull();
    rerender(<DealKanban {...props} initialDeals={[deal]} />);
    expect(screen.getByText("Иван")).toBeTruthy();
  });
});

describe("ExpiredContractsCard", () => {
  it("показывает договор и расторжение суперадмину, пустой список — ничего", () => {
    const row = {
      id: "c1",
      dbStatus: "ACTIVE" as const,
      endDate: "2026-11-30T00:00:00.000Z",
      monthlyRate: 50000,
      tenant: { companyName: "ООО Икс" },
      office: { number: "1", building: 1 },
    };
    const { container, rerender } = render(
      <ExpiredContractsCard contracts={[row]} apiBase="/api/rental" canTerminate />
    );
    expect(screen.getByText("ООО Икс")).toBeTruthy();
    expect(screen.getByText("Расторгнуть")).toBeTruthy();
    rerender(<ExpiredContractsCard contracts={[]} apiBase="/api/rental" canTerminate />);
    expect(container.textContent).toBe("");
  });
});
