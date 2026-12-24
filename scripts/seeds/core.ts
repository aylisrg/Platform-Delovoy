/**
 * Core seed — справочные данные платформы:
 *   - SUPERADMIN (Telegram-based)
 *   - Module rows (cafe, ps-park, gazebos, parking, rental, inventory, management)
 *   - Resources: gazebos (5), PS tables (4)
 *   - MenuItem (меню кафе с настенного прайса — scripts/lib/cafe-menu.ts)
 *   - Office (5 demo offices)
 *   - RecurringExpense (3 IT-инфраструктура заглушек с amount=0)
 *
 * Идемпотентность: все upsert по уникальным ключам из ADR-0001 §"Идемпотентность".
 *   - update-блоки НЕ перезаписывают `isActive`, `createdAt`, `config`.
 *   - Resource, MenuItem, Office и RecurringExpense создаются только в пустую
 *     таблицу модуля (seedIfEmpty): дальше ими распоряжается админка.
 *   - Никаких `prisma.$connect/$disconnect`, никаких `process.exit`.
 *
 * НЕ содержит PII.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { CAFE_MENU } from "../lib/cafe-menu";
import { getSeededSuperadminTelegramId } from "../../src/lib/seeded-superadmin";

/**
 * Начальные записи справочника — только если в нём ещё ничего нет. Сверка по
 * имени на каждом деплое возвращала то, что в админке переименовали или удалили:
 * дубль беседки, офис «101» после переименования, удалённый расход.
 * `count` обязан учитывать и выключенные, и удалённые записи. Одна транзакция:
 * половина справочника после сбоя уже не дозаполнилась бы.
 */
async function seedIfEmpty<T>(
  prisma: PrismaClient,
  count: number,
  rows: T[],
  create: (tx: Prisma.TransactionClient, row: T) => Promise<unknown>,
): Promise<number> {
  if (count > 0) return 0;
  await prisma.$transaction(async (tx) => {
    for (const row of rows) await create(tx, row);
  });
  return rows.length;
}

export async function seedCore(prisma: PrismaClient): Promise<void> {
  const startedAt = new Date().toISOString();
  console.log(`[${startedAt}] 🌱 seedCore: started`);

  // === SYSTEM user (anchor for FK references in AuditLog from anonymous flows) ===
  // Required by /api/tasks/report (AC-013) and other public endpoints that need
  // to write AuditLog rows without an authenticated session. AuditLog.userId
  // has a non-nullable FK to User, so a real row with id="system" must exist.
  // Idempotent upsert by primary key; role left as USER, name "System".
  await prisma.user.upsert({
    where: { id: "system" },
    create: {
      id: "system",
      name: "System",
      role: "USER",
    },
    update: {},
  });

  // === SUPERADMIN (Telegram login) ===
  // Same lookup the app uses to warn about excluding / block merging this
  // account (src/lib/seeded-superadmin.ts).
  const superadminTelegramId = getSeededSuperadminTelegramId();
  const superadminName = process.env.SUPERADMIN_NAME ?? "Elliott";

  // Migrate legacy email admin → Telegram-based admin (one-time migration safe to re-run).
  const legacyAdmin = await prisma.user.findUnique({
    where: { email: "admin@delovoy-park.ru" },
  });

  if (legacyAdmin) {
    const admin = await prisma.user.update({
      where: { id: legacyAdmin.id },
      data: {
        telegramId: superadminTelegramId,
        name: superadminName,
        role: "SUPERADMIN",
        email: null,
        passwordHash: null,
      },
    });
    console.log(
      `  ✓ Migrated legacy admin → telegramId=${admin.telegramId} (${admin.name})`,
    );
  } else {
    const admin = await prisma.user.upsert({
      where: { telegramId: superadminTelegramId },
      // role-only update: name мог быть изменён вручную, не перетираем.
      update: { role: "SUPERADMIN" },
      create: {
        telegramId: superadminTelegramId,
        name: superadminName,
        role: "SUPERADMIN",
      },
    });
    console.log(
      `  ✓ Admin user: telegramId=${admin.telegramId} (${admin.name})`,
    );
  }

  // === MODULES ===
  const modules: Array<{
    slug: string;
    name: string;
    description: string;
  }> = [
    {
      slug: "cafe",
      name: "Кафе",
      description: "Кафе бизнес-парка — меню, заказы, доставка в офис",
    },
    {
      slug: "ps-park",
      name: "Плей Парк",
      description: "Бронирование столов PlayStation, напитки и пицца",
    },
    {
      slug: "gazebos",
      name: "Барбекю Парк",
      description: "Бронирование беседок на территории парка",
    },
    {
      slug: "parking",
      name: "Парковка",
      description:
        "Информация о парковке, в будущем — управление шлагбаумом",
    },
    {
      slug: "rental",
      name: "Аренда офисов",
      description:
        "Каталог офисов, CRM арендаторов, управление договорами",
    },
    {
      slug: "inventory",
      name: "Инвентарь",
      description: "Учёт товаров: напитки, еда, аксессуары",
    },
    {
      slug: "management",
      name: "Управленка",
      description: "Управленческий учёт расходов",
    },
    {
      slug: "nedelovoy",
      name: "НеДеловой",
      description: "Управление бизнес-парком НеДеловой: офисы, арендаторы, договоры",
    },
    {
      slug: "sauna",
      name: "Бани",
      description: "Бронирование бань (в разработке)",
    },
    {
      slug: "messenger",
      name: "Мессенджер",
      description: "Внутренние чаты: USER↔Администрация, USER↔USER (при наличии связи), групповые чаты",
    },
    {
      slug: "payments",
      name: "Платежи",
      description: "Онлайн-оплата через ЮKassa: платежи, возвраты, сверка",
    },
  ];

  for (const mod of modules) {
    await prisma.module.upsert({
      where: { slug: mod.slug },
      // ВАЖНО: НЕ перезаписываем isActive/createdAt/config — менеджер мог
      // выключить модуль через UI или подкрутить config; seed их обратно
      // включит/затрёт. Обновляем только описательные поля.
      update: { name: mod.name, description: mod.description },
      create: mod,
    });
  }
  console.log(`  ✓ Modules: ${modules.length} (${modules.map((m) => m.slug).join(", ")})`);

  // === RESOURCES: Барбекю Парк (5 шт) ===
  // У Resource нет составного unique → matchBy (moduleSlug, name).
  // Значения соответствуют официальному прайс-листу (Приложение к договору
  // аренды беседки). Полная матрица час/день × Пн-Чт/Пт-Вс лежит в
  // metadata.priceList — из неё публичная страница строит таблицу цен, а
  // pricePerHour = будний час («от X ₽/час»). Это только начальные значения
  // при первом создании: повторный сидинг сохраняет правки из админки.
  const workingHours = { from: "11:00", to: "22:30" };
  const gazebos = [
    {
      moduleSlug: "gazebos",
      name: "Беседка №1",
      description: "Большая беседка с отоплением, до 20 человек",
      capacity: 20,
      pricePerHour: 1100,
      metadata: {
        priceList: { weekdayHour: 1100, weekdayDay: 11000, weekendHour: 1500, weekendDay: 14000 },
        workingHours,
        features: [],
      },
    },
    {
      moduleSlug: "gazebos",
      name: "Беседка №2",
      description: "Беседка с отоплением, до 12 человек",
      capacity: 12,
      pricePerHour: 800,
      metadata: {
        priceList: { weekdayHour: 800, weekdayDay: 7000, weekendHour: 1100, weekendDay: 10000 },
        workingHours,
        features: [],
      },
    },
    {
      moduleSlug: "gazebos",
      name: "Беседка №3",
      description: "Беседка с отоплением, до 12 человек",
      capacity: 12,
      pricePerHour: 800,
      metadata: {
        priceList: { weekdayHour: 800, weekdayDay: 7000, weekendHour: 1100, weekendDay: 10000 },
        workingHours,
        features: [],
      },
    },
    {
      moduleSlug: "gazebos",
      name: "Беседка №4",
      description: "Беседка с отоплением, до 12 человек",
      capacity: 12,
      pricePerHour: 800,
      metadata: {
        priceList: { weekdayHour: 800, weekdayDay: 7000, weekendHour: 1100, weekendDay: 10000 },
        workingHours,
        features: [],
      },
    },
    {
      moduleSlug: "gazebos",
      name: "Беседка №5",
      description: "Большая беседка с отоплением, интернетом и ТВ, до 30 человек",
      capacity: 30,
      pricePerHour: 1400,
      metadata: {
        priceList: { weekdayHour: 1400, weekdayDay: 13000, weekendHour: 2000, weekendDay: 16000 },
        workingHours,
        features: ["интернет", "ТВ"],
      },
    },
  ];

  const gazebosCreated = await seedIfEmpty(
    prisma,
    await prisma.resource.count({ where: { moduleSlug: "gazebos" } }),
    gazebos,
    (tx, data) => tx.resource.create({ data }),
  );
  console.log(`  ✓ Gazebo resources: ${gazebosCreated} new`);

  // === RESOURCES: PlayStation столы (4 шт) ===
  const psTables = [
    {
      moduleSlug: "ps-park",
      name: "Стол PlayStation 1",
      description: 'PS5, 2 геймпада, монитор 55"',
      capacity: 4,
      pricePerHour: 800,
    },
    {
      moduleSlug: "ps-park",
      name: "Стол PlayStation 2",
      description: 'PS5, 2 геймпада, монитор 55"',
      capacity: 4,
      pricePerHour: 800,
    },
    {
      moduleSlug: "ps-park",
      name: "Стол PlayStation 3",
      description: 'PS5, 4 геймпада, монитор 65"',
      capacity: 6,
      pricePerHour: 1200,
    },
    {
      moduleSlug: "ps-park",
      name: "Стол PlayStation 4",
      description: 'PS5, 2 геймпада, монитор 55"',
      capacity: 4,
      pricePerHour: 800,
    },
  ];

  const psTablesCreated = await seedIfEmpty(
    prisma,
    await prisma.resource.count({ where: { moduleSlug: "ps-park" } }),
    psTables,
    (tx, data) => tx.resource.create({ data }),
  );
  console.log(`  ✓ Плей Парк tables: ${psTablesCreated} new`);

  // === MENU ITEMS: Кафе ===
  // Прайс с настенных лайтбоксов — scripts/lib/cafe-menu.ts.
  const menuCreated = await seedIfEmpty(
    prisma,
    await prisma.menuItem.count({ where: { moduleSlug: "cafe" } }),
    CAFE_MENU,
    (tx, item) => tx.menuItem.create({ data: { ...item, moduleSlug: "cafe" } }),
  );
  console.log(`  ✓ Menu items: ${menuCreated} new`);

  // === OFFICES (демо) ===
  const offices = [
    { number: "101", floor: 1, building: 1, area: 25, pricePerMonth: 35000 },
    { number: "102", floor: 1, building: 1, area: 40, pricePerMonth: 55000 },
    { number: "201", floor: 2, building: 1, area: 30, pricePerMonth: 42000 },
    { number: "202", floor: 2, building: 1, area: 50, pricePerMonth: 70000 },
    { number: "301", floor: 3, building: 1, area: 35, pricePerMonth: 48000 },
  ];

  const officesCreated = await seedIfEmpty(
    prisma,
    await prisma.office.count({ where: { parkSlug: "delovoy" } }),
    offices,
    (tx, office) => tx.office.create({ data: { ...office, parkSlug: "delovoy" } }),
  );
  console.log(`  ✓ Offices: ${officesCreated} new`);

  // === RECURRING EXPENSES (заглушки для IT-инфраструктуры) ===
  // Суммы менеджер обновляет вручную.
  const admin = await prisma.user.findFirst({
    where: { role: "SUPERADMIN" },
  });
  const adminId = admin?.id ?? "system";

  const initialRecurring = [
    {
      name: "Timeweb VPS",
      description: "Хостинг на Timeweb Cloud — ОБНОВИТЕ СУММУ!",
      category: "IT_INFRASTRUCTURE" as const,
      frequency: "MONTHLY" as const,
      amount: 0,
      startDate: new Date("2026-04-17"),
      nextBillingDate: new Date("2026-05-17"),
    },
    {
      name: "Домен delovoy-park.ru",
      description: "Регистрация домена — ОБНОВИТЕ СУММУ И ДАТУ!",
      category: "IT_INFRASTRUCTURE" as const,
      frequency: "YEARLY" as const,
      amount: 0,
      startDate: new Date("2026-04-17"),
      nextBillingDate: new Date("2027-04-17"),
    },
    {
      name: "GitHub",
      description:
        "GitHub Team/Pro — ОБНОВИТЕ СУММУ! Если Free, деактивируйте.",
      category: "IT_INFRASTRUCTURE" as const,
      frequency: "MONTHLY" as const,
      amount: 0,
      startDate: new Date("2026-04-17"),
      nextBillingDate: new Date("2026-05-17"),
    },
  ];

  const recurringCreated = await seedIfEmpty(
    prisma,
    await prisma.recurringExpense.count(),
    initialRecurring,
    (tx, expense) => tx.recurringExpense.create({ data: { ...expense, createdById: adminId } }),
  );
  console.log(`  ✓ Recurring expenses: ${recurringCreated} new`);

  console.log(`[${new Date().toISOString()}] ✅ seedCore: done`);
}
