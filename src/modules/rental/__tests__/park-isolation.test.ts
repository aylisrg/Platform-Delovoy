/**
 * Один общий набор таблиц на два парка: по чужому id функция обязана ответить
 * «не найдено» и ничего не изменить. Мок ведёт себя как БД — отдаёт запись,
 * только если условие по парку совпало.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/modules/notifications/queue", () => ({ enqueueNotification: vi.fn() }));
vi.mock("@/modules/tasks/service", () => ({ createTask: vi.fn() }));

vi.mock("@/lib/db", () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    create: vi.fn(),
    update: vi.fn(),
    upsert: vi.fn(),
    delete: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
    updateMany: vi.fn(),
    aggregate: vi.fn().mockResolvedValue({ _max: { sortOrder: null } }),
  });
  return {
    prisma: {
      office: model(),
      tenant: model(),
      rentalContract: model(),
      rentalInquiry: model(),
      rentalDeal: model(),
      rentalPayment: model(),
      managerTask: model(),
      taskCategory: model(),
      $transaction: vi.fn(),
    },
  };
});

import { prisma } from "@/lib/db";
import * as service from "@/modules/rental/service";

const NEDELOVOY_ROW = {
  id: "n1",
  parkSlug: "nedelovoy",
  officeId: "o1",
  status: "ACTIVE",
  building: 1,
  floor: 1,
  number: "1",
};

const inPark = (row: { parkSlug: string }) =>
  (async ({ where }: { where: { parkSlug?: string } }) =>
    where.parkSlug === undefined || where.parkSlug === row.parkSlug ? row : null) as never;

const mutations = () =>
  [
    prisma.office.update,
    prisma.office.delete,
    prisma.rentalContract.update,
    prisma.rentalInquiry.update,
    prisma.rentalDeal.update,
    prisma.rentalDeal.delete,
    prisma.$transaction,
  ].map((fn) => vi.mocked(fn).mock.calls.length);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.office.findUnique).mockImplementation(inPark(NEDELOVOY_ROW));
  vi.mocked(prisma.rentalContract.findUnique).mockImplementation(inPark(NEDELOVOY_ROW));
  vi.mocked(prisma.rentalInquiry.findUnique).mockImplementation(inPark(NEDELOVOY_ROW));
  vi.mocked(prisma.rentalDeal.findUnique).mockImplementation(inPark(NEDELOVOY_ROW));
  vi.mocked(prisma.rentalDeal.findMany).mockResolvedValue([]);
});

describe("запись НеДеловой недоступна из раздела Делового", () => {
  it("чтение офиса и договора", async () => {
    expect(await service.getOffice("n1", "delovoy")).toBeNull();
    expect(await service.getContract("n1", "delovoy")).toBeNull();
    expect(await service.getOffice("n1", "nedelovoy")).toMatchObject({ id: "n1" });
  });

  it.each([
    ["updateOffice", () => service.updateOffice("n1", { comment: "x" }, "delovoy")],
    ["deleteOffice", () => service.deleteOffice("n1", "delovoy")],
    ["updateContract", () => service.updateContract("n1", { notes: "x" }, "delovoy")],
    ["renewContract", () => service.renewContract("n1", { newEndDate: "2030-01-01" }, "delovoy")],
    ["terminateContract", () => service.terminateContract("n1", "delovoy")],
    ["getInquiry", () => service.getInquiry("n1", "delovoy")],
    ["updateInquiry", () => service.updateInquiry("n1", { isRead: true }, "delovoy")],
    ["getDeal", () => service.getDeal("n1", "delovoy")],
    ["updateDeal", () => service.updateDeal("n1", { stage: "WON" }, "delovoy")],
    ["deleteDeal", () => service.deleteDeal("n1", "delovoy")],
    [
      "reorderDeals",
      () => service.reorderDeals([{ dealId: "n1", newStage: "WON", sortOrder: 0 }], "delovoy"),
    ],
  ])("%s отвечает «не найдено» и ничего не меняет", async (_name, call) => {
    await expect(call()).rejects.toMatchObject({ code: expect.stringMatching(/_NOT_FOUND$/) });
    expect(mutations()).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("договор и сделка не создаются на офис другого парка", async () => {
    vi.mocked(prisma.tenant.findUnique).mockResolvedValue({ id: "t1" } as never);

    await expect(
      service.createContract({
        tenantId: "t1",
        officeId: "n1",
        startDate: "2026-01-01",
        endDate: "2026-12-31",
        monthlyRate: 1,
      })
    ).rejects.toMatchObject({ code: "OFFICE_NOT_FOUND" });
    await expect(
      service.createDeal({ contactName: "И", phone: "+7", officeId: "n1" })
    ).rejects.toMatchObject({ code: "OFFICE_NOT_FOUND" });
  });
});

describe("видимость арендаторов", () => {
  it("договор или сделка этого парка либо карточка без связей", async () => {
    vi.mocked(prisma.rentalDeal.findMany).mockResolvedValue([
      { tenantId: "t-delovoy", parkSlug: "delovoy" },
      { tenantId: "t-nedelovoy", parkSlug: "nedelovoy" },
    ] as never);

    expect(await service.tenantScopeWhere("delovoy")).toEqual({
      OR: [
        { contracts: { some: { parkSlug: "delovoy" } } },
        { id: { in: ["t-delovoy"] } },
        { contracts: { none: {} }, id: { notIn: ["t-delovoy", "t-nedelovoy"] } },
      ],
    });
  });

  it("правило действует в списке, карточке, правке и удалении", async () => {
    vi.mocked(prisma.tenant.findUnique).mockResolvedValue(null);
    const scope = await service.tenantScopeWhere("nedelovoy");

    await service.listTenants({ parkSlug: "nedelovoy" });
    await service.getTenant("t1", "nedelovoy");
    await expect(service.updateTenant("t1", { notes: "x" }, "nedelovoy")).rejects.toThrow();
    await expect(service.deleteTenant("t1", "nedelovoy")).rejects.toThrow();

    const list = vi.mocked(prisma.tenant.findMany).mock.calls[0][0]!;
    expect(list.where!.AND).toEqual([scope]);
    expect(list.include).toEqual({
      _count: { select: { contracts: { where: { parkSlug: "nedelovoy" } } } },
    });
    const byId = vi.mocked(prisma.tenant.findUnique).mock.calls;
    expect(byId).toHaveLength(3);
    for (const [args] of byId) expect(args.where).toMatchObject(scope);
    expect(byId[0][0].include!.contracts).toMatchObject({ where: { parkSlug: "nedelovoy" } });
    expect(prisma.tenant.update).not.toHaveBeenCalled();
  });

  it("сделку нельзя привязать к чужому арендатору, чтобы увидеть его карточку", async () => {
    vi.mocked(prisma.tenant.findUnique).mockResolvedValue(null);

    await expect(
      service.updateDeal("n1", { tenantId: "t-delovoy" }, "nedelovoy")
    ).rejects.toMatchObject({ code: "TENANT_NOT_FOUND" });
    expect(prisma.rentalDeal.update).not.toHaveBeenCalled();
  });
});

describe("importFromJson", () => {
  it("создаёт офисы и договоры в указанном парке", async () => {
    vi.mocked(prisma.tenant.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.tenant.upsert).mockResolvedValue({ id: "t1" } as never);
    vi.mocked(prisma.office.upsert).mockResolvedValue({ id: "o1" } as never);
    vi.mocked(prisma.rentalContract.create).mockResolvedValue({ id: "c1" } as never);

    await service.importFromJson(
      {
        tenants: [{ companyName: "ООО Икс" }],
        offices: [{ number: "1", floor: 1, building: 1, area: 10, pricePerMonth: 100 }],
        contracts: [
          {
            tenantRef: "ООО Икс",
            officeRef: "1-1-1",
            startDate: "2026-01-01",
            endDate: "2026-12-31",
            monthlyRate: 100,
          },
        ],
      },
      "nedelovoy"
    );

    const office = vi.mocked(prisma.office.upsert).mock.calls[0][0];
    expect(office.where).toMatchObject({
      parkSlug_building_floor_number: { parkSlug: "nedelovoy" },
    });
    expect(office.create).toMatchObject({ parkSlug: "nedelovoy" });
    expect(prisma.rentalContract.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ parkSlug: "nedelovoy" }),
    });
  });
});
