import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Возврат с потерянным ответом: деньги могли уйти, а мы об этом не знаем.
 * Тесты гоняют сервис по состоянию в памяти, а не по отдельным вызовам моков:
 * важен итог — одна запись в леджере и одно движение денег у провайдера.
 */

type RefundRow = {
  id: string;
  paymentId: string;
  providerRefundId: string | null;
  idempotenceKey: string;
  amount: number;
  status: string;
  reason: string;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
};
type RemoteRefund = {
  id: string;
  status: "pending" | "succeeded" | "canceled";
  amount: { value: string; currency: string };
  payment_id: string;
  cancellation_details?: { party: string; reason: string };
};

const { state, tick } = vi.hoisted(() => ({
  state: {
    payment: {} as Record<string, unknown>,
    booking: {} as Record<string, unknown>,
    refunds: [] as unknown[],
    ledger: [] as { totalAmount: number }[],
    /** Возвраты у ЮKassa: ключ идемпотентности → возврат. */
    remote: new Map<string, unknown>(),
    respond: "ok" as "ok" | "lost" | "unreachable" | "rejected",
    remoteStatus: "succeeded" as string,
    remoteReason: undefined as string | undefined,
  },
  tick: () => new Promise((resolve) => setTimeout(resolve, 0)),
}));

vi.mock("@/modules/notifications/queue", () => ({ enqueueNotification: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), critical: vi.fn() },
  logAudit: vi.fn(),
}));

vi.mock("@/lib/yookassa/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/yookassa/client")>();
  const remoteRefunds = () => [...state.remote.values()] as RemoteRefund[];
  return {
    ...actual,
    isYooKassaConfigured: () => true,
    createPayment: vi.fn(),
    getPayment: vi.fn(),
    createRefund: vi.fn(
      async (
        body: { payment_id: string; amount: { value: string; currency: string } },
        key: string
      ) => {
        await tick();
        if (state.respond === "rejected") {
          throw new actual.YooKassaError("invalid_request", "нельзя", 400);
        }
        if (state.respond === "unreachable") {
          throw new actual.YooKassaError("network_error", "нет связи", 0);
        }
        if (!state.remote.has(key)) {
          state.remote.set(key, {
            id: `yk-ref-${state.remote.size + 1}`,
            status: state.remoteStatus,
            amount: body.amount,
            payment_id: body.payment_id,
            ...(state.remoteReason && {
              cancellation_details: { party: "yoo_money", reason: state.remoteReason },
            }),
          });
        }
        if (state.respond === "lost") {
          throw new actual.YooKassaError("internal_server_error", "YooKassa API 500", 500);
        }
        return state.remote.get(key);
      }
    ),
    getRefund: vi.fn(async (id: string) => {
      await tick();
      const found = remoteRefunds().find((r) => r.id === id);
      if (!found) throw new actual.YooKassaError("not_found", "нет такого", 404);
      return found;
    }),
    listPaymentRefunds: vi.fn(async (paymentId: string) => {
      await tick();
      return remoteRefunds().filter((r) => r.payment_id === paymentId);
    }),
  };
});

vi.mock("@/lib/db", () => {
  const refunds = () => state.refunds as RefundRow[];
  type Where = {
    id?: string;
    status?: string;
    paymentId?: string;
    providerRefundId?: string | null | { in: string[] };
    payment?: { providerPaymentId: string };
    updatedAt?: { lt: Date };
  };
  const matches = (row: RefundRow, where: Where) =>
    (where.id === undefined || row.id === where.id) &&
    (where.status === undefined || row.status === where.status) &&
    (where.paymentId === undefined || row.paymentId === where.paymentId) &&
    (where.providerRefundId === undefined ||
      (where.providerRefundId !== null && typeof where.providerRefundId === "object"
        ? where.providerRefundId.in.includes(row.providerRefundId ?? "")
        : row.providerRefundId === where.providerRefundId)) &&
    (where.payment === undefined ||
      state.payment.providerPaymentId === where.payment.providerPaymentId) &&
    (where.updatedAt === undefined || row.updatedAt < where.updatedAt.lt);
  const first = async (where: Where) => {
    await tick();
    const row = refunds().find((r) => matches(r, where));
    return row ? { ...row } : null;
  };
  const paymentRow = async () => {
    await tick();
    return { ...state.payment };
  };

  // Транзакции идут по одной — как при блокировке строки платежа в Postgres.
  let queue: Promise<unknown> = Promise.resolve();
  const prisma = {
    payment: {
      findUnique: paymentRow,
      findUniqueOrThrow: paymentRow,
      findMany: async () => [],
      update: async ({ data }: { data: Record<string, unknown> }) =>
        Object.assign(state.payment, data),
    },
    paymentRefund: {
      create: async ({ data }: { data: Partial<RefundRow> }) => {
        const row = {
          providerRefundId: null,
          status: "pending",
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
          id: `ref${refunds().length + 1}`,
        } as RefundRow;
        refunds().push(row);
        return { ...row };
      },
      findFirst: ({ where }: { where: Where }) => first(where),
      findUnique: ({ where }: { where: Where }) => first(where),
      findUniqueOrThrow: ({ where }: { where: Where }) => first(where),
      findMany: async ({ where, include }: { where: Where; include?: unknown }) => {
        await tick();
        return refunds()
          .filter((r) => matches(r, where))
          .map((r) => ({ ...r, ...(include ? { payment: { ...state.payment } } : {}) }));
      },
      update: async ({ where, data }: { where: Where; data: Partial<RefundRow> }) =>
        Object.assign(refunds().find((r) => matches(r, where))!, data),
      updateMany: async ({ where, data }: { where: Where; data: Partial<RefundRow> }) => {
        await tick();
        const rows = refunds().filter((r) => matches(r, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      },
    },
    booking: {
      findUnique: async () => ({ ...state.booking }),
      update: async ({ data }: { data: Record<string, unknown> }) =>
        Object.assign(state.booking, data),
    },
    financialTransaction: {
      create: async ({ data }: { data: { totalAmount: number } }) => state.ledger.push(data),
    },
    $executeRaw: async () => 1,
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => {
      const run = queue.then(() => fn(prisma));
      queue = run.catch(() => undefined);
      return run;
    },
  };
  return { prisma };
});

import { createRefund } from "@/lib/yookassa/client";
import { log } from "@/lib/logger";
import { enqueueNotification } from "@/modules/notifications/queue";
import { reconcilePayments, refundPayment, syncRefundByProviderId } from "../service";

const refunds = () => state.refunds as RefundRow[];
const remoteId = () => ([...state.remote.values()] as RemoteRefund[])[0].id;
const requestRefund = () =>
  refundPayment("pay1", { reason: "тест", performedById: "admin1", performedByName: "Admin" });
/** Сверка не трогает строки моложе пяти минут — их ещё ведёт сам запрос. */
const age = (minutes: number) =>
  refunds().forEach((r) => {
    r.createdAt = new Date(Date.now() - minutes * 60_000);
    r.updatedAt = r.createdAt;
  });

function expectRefundedOnce() {
  expect(state.remote.size).toBe(1);
  expect(refunds()).toHaveLength(1);
  expect(refunds()[0]).toMatchObject({ status: "succeeded", providerRefundId: remoteId() });
  expect(state.payment).toMatchObject({ status: "REFUNDED", refundedAmount: 1500 });
  expect(state.ledger.map((row) => row.totalAmount)).toEqual([-1500]);
  expect(state.booking.metadata).toMatchObject({ onlinePaidAmount: "0.00" });
  expect(enqueueNotification).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  vi.clearAllMocks();
  state.payment = {
    id: "pay1",
    providerPaymentId: "yk1",
    status: "SUCCEEDED",
    amount: 1500,
    refundedAmount: 0,
    subjectType: "BOOKING",
    subjectId: "book1",
    moduleSlug: "gazebos",
    description: "Беседка №1",
    metadata: null,
  };
  state.booking = { id: "book1", moduleSlug: "gazebos", metadata: { onlinePaidAmount: "1500.00" } };
  state.refunds = [];
  state.ledger = [];
  state.remote = new Map();
  state.respond = "ok";
  state.remoteStatus = "succeeded";
  state.remoteReason = undefined;
});

describe("ответ на создание возврата потерян", () => {
  it("возврат остаётся в обработке, а не «отменён»", async () => {
    state.respond = "lost";

    await expect(requestRefund()).resolves.toBe("ref1");

    expect(refunds()[0]).toMatchObject({ status: "pending", providerRefundId: null });
    expect(state.ledger).toEqual([]);
  });

  it("повторный запрос при живом возврате не создаёт второй", async () => {
    state.respond = "lost";
    await requestRefund();
    state.respond = "ok";

    await expect(requestRefund()).resolves.toBe("ref1");

    expect(refunds()).toHaveLength(1);
    expect(createRefund).toHaveBeenCalledTimes(1);
  });

  it("два одновременных запроса — один возврат", async () => {
    await expect(Promise.all([requestRefund(), requestRefund()])).resolves.toEqual(["ref1", "ref1"]);
    expectRefundedOnce();
  });

  it("вебхук находит возврат по платежу и сумме", async () => {
    state.respond = "lost";
    await requestRefund();

    await syncRefundByProviderId(remoteId());
    await syncRefundByProviderId(remoteId());

    expectRefundedOnce();
  });

  it("крон находит проведённый возврат в списке провайдера, нового не создаёт", async () => {
    state.respond = "lost";
    await requestRefund();
    age(10);

    const report = await reconcilePayments();

    expect(report).toMatchObject({ refundsChecked: 1, errors: 0 });
    expect(createRefund).toHaveBeenCalledTimes(1);
    expectRefundedOnce();
  });

  it("вебхук и крон одновременно — финализация одна", async () => {
    state.respond = "lost";
    await requestRefund();
    age(10);

    await Promise.all([
      syncRefundByProviderId(remoteId()),
      reconcilePayments(),
      syncRefundByProviderId(remoteId()),
    ]);

    expectRefundedOnce();
  });

  it("запрос до ЮKassa не дошёл — крон повторяет его с тем же ключом", async () => {
    state.respond = "unreachable";
    await requestRefund();
    age(10);
    state.respond = "ok";

    await reconcilePayments();

    const keys = vi.mocked(createRefund).mock.calls.map(([, key]) => key);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expectRefundedOnce();
  });

  it("за сутки не дошёл: ключ больше не действует — отмена и сигнал персоналу, а не новый POST", async () => {
    state.respond = "unreachable";
    await requestRefund();
    age(25 * 60);
    state.respond = "ok";

    await reconcilePayments();

    expect(createRefund).toHaveBeenCalledTimes(1);
    expect(refunds()[0].status).toBe("canceled");
    expect(log.critical).toHaveBeenCalledTimes(1);
    expect(state.payment.status).toBe("SUCCEEDED");
  });

  it("свежий возврат крон не трогает", async () => {
    state.respond = "lost";
    await requestRefund();

    expect((await reconcilePayments()).refundsChecked).toBe(0);
    expect(refunds()[0].status).toBe("pending");
  });
});

describe("определённый исход", () => {
  it("4xx — отказ: возврат отменён, можно оформить новый", async () => {
    state.respond = "rejected";
    await expect(requestRefund()).rejects.toMatchObject({ code: "REFUND_FAILED" });
    expect(refunds()[0].status).toBe("canceled");

    state.respond = "ok";
    await expect(requestRefund()).resolves.toBe("ref2");
    expect(state.ledger.map((row) => row.totalAmount)).toEqual([-1500]);
  });

  it("провайдер ответил canceled — это отказ, а не успех", async () => {
    state.remoteStatus = "canceled";
    state.remoteReason = "insufficient_funds";

    await expect(requestRefund()).rejects.toMatchObject({ code: "REFUND_INSUFFICIENT_FUNDS" });

    expect(refunds()[0]).toMatchObject({ status: "canceled", providerRefundId: "yk-ref-1" });
    expect(state.payment.status).toBe("SUCCEEDED");
    expect(state.ledger).toEqual([]);
  });

  it("возврат завис у провайдера и отклонён позже — крон отменяет и сообщает персоналу", async () => {
    state.remoteStatus = "pending";
    await requestRefund();
    age(10);
    Object.assign([...state.remote.values()][0] as RemoteRefund, {
      status: "canceled",
      cancellation_details: { party: "yoo_money", reason: "insufficient_funds" },
    });

    await reconcilePayments();
    await reconcilePayments();

    expect(refunds()[0].status).toBe("canceled");
    expect(log.critical).toHaveBeenCalledExactlyOnceWith(
      "payments",
      expect.stringContaining("недостаточно средств"),
      { paymentId: "pay1", refundId: "ref1" }
    );
    expect(state.ledger).toEqual([]);
  });

  it("возврат, оформленный в кабинете ЮKassa, в леджер не попадает, но виден в журнале", async () => {
    state.remote.set("manual", {
      id: "yk-manual", status: "succeeded", payment_id: "yk1",
      amount: { value: "1500.00", currency: "RUB" },
    });

    await syncRefundByProviderId("yk-manual");

    expect(state.ledger).toEqual([]);
    expect(log.error).toHaveBeenCalledTimes(1);
  });
});
