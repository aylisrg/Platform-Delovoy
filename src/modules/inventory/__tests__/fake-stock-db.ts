/**
 * Складские таблицы в памяти для тестов остатка. Проверяем итог (сколько
 * осталось в партиях и в карточке), а не список вызовов Prisma.
 *
 * Модель блокировок: `SELECT … FOR UPDATE` держит строки до конца транзакции,
 * остальные запросы друг друга не ждут — как READ COMMITTED в PostgreSQL.
 * Отката нет: после ошибки в транзакции состояние не проверяем.
 */
type Row = Record<string, unknown> & { id: string };
type Where = Record<string, unknown>;

const TABLES = [
  "inventorySku",
  "inventoryTransaction",
  "stockBatch",
  "stockMovement",
  "stockReceipt",
  "stockReceiptItem",
  "stockReceiptCorrection",
  "inventoryAudit",
  "inventoryAuditCount",
  "writeOff",
  "menuItem",
  "user",
] as const;
type Table = (typeof TABLES)[number];

const DEFAULTS: Partial<Record<Table, Record<string, unknown>>> = {
  inventorySku: { isActive: true, lowStockThreshold: 0, price: 100 },
  inventoryTransaction: { isVoided: false },
  stockBatch: { isExhausted: false, expiresAt: null, costPerUnit: null, receiptTxId: null },
  stockMovement: { batchId: null },
  stockReceipt: { confirmedAt: null, invoiceNumber: null, moduleSlug: null },
  stockReceiptItem: { batchId: null },
  inventoryAudit: { status: "IN_PROGRESS" },
};

const plain = (v: unknown) => (v instanceof Date ? v.getTime() : v);

function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (cond === undefined) return true;
    if (key === "OR") return (cond as Where[]).some((w) => matches(row, w));
    const value = row[key] ?? null;
    if (cond === null || typeof cond !== "object" || cond instanceof Date) return plain(value) === plain(cond);
    return Object.entries(cond as Where).every(([op, arg]) => {
      if (op === "in") return (arg as unknown[]).includes(value);
      if (op === "not") return plain(value) !== plain(arg);
      if (op === "gt") return (plain(value) as number) > (plain(arg) as number);
      // Составной ключ вида { auditId_skuId: { auditId, skuId } }.
      return (row[op] ?? null) === arg;
    });
  });
}

const sleep = () => new Promise((resolve) => setTimeout(resolve, 0));

export function createFakeStockDb() {
  const tables = Object.fromEntries(TABLES.map((t) => [t, [] as Row[]])) as Record<Table, Row[]>;
  const locks = new Map<string, Promise<void>>();
  let seq = 0;

  function model(table: Table) {
    const rows = tables[table];
    const find = (where?: Where) => rows.filter((r) => matches(r, where));
    const view = (row: Row, include?: Record<string, unknown>) => ({
      ...row,
      ...(include?.items ? { items: tables.stockReceiptItem.filter((i) => i.receiptId === row.id).map((i) => ({ ...i })) } : {}),
      ...(include?.corrections
        ? { corrections: tables.stockReceiptCorrection.filter((c) => c.receiptId === row.id).map((c) => ({ ...c })) }
        : {}),
      ...(include?.counts ? { counts: tables.inventoryAuditCount.filter((c) => c.auditId === row.id) } : {}),
    });
    const apply = (row: Row, data: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(data)) {
        const step = value as { increment?: number; decrement?: number } | null;
        if (step && typeof step === "object" && (step.increment !== undefined || step.decrement !== undefined)) {
          row[key] = (row[key] as number) + (step.increment ?? 0) - (step.decrement ?? 0);
        } else if (value !== undefined) row[key] = value;
      }
      return { ...row };
    };
    const insert = (data: Record<string, unknown>) => {
      const row = { id: `${table}-${++seq}`, createdAt: new Date(seq), ...DEFAULTS[table], ...data } as Row;
      rows.push(row);
      return { ...row };
    };
    return {
      findMany: async (a: { where?: Where; include?: Record<string, unknown> } = {}) => {
        await sleep();
        const found = find(a.where).map((r) => view(r, a.include));
        return table === "stockBatch"
          ? found.sort((x, y) => batchOrder(x) - batchOrder(y))
          : found;
      },
      findFirst: async (a: { where?: Where }) => (await sleep(), find(a.where)[0] ? { ...find(a.where)[0] } : null),
      findUnique: async (a: { where: Where; include?: Record<string, unknown> }) => {
        await sleep();
        const row = find(a.where)[0];
        return row ? view(row, a.include) : null;
      },
      create: async (a: { data: Record<string, unknown> }) => (await sleep(), insert(a.data)),
      update: async (a: { where: Where; data: Record<string, unknown> }) => (await sleep(), apply(find(a.where)[0], a.data)),
      updateMany: async (a: { where: Where; data: Record<string, unknown> }) => {
        await sleep();
        const found = find(a.where);
        found.forEach((r) => apply(r, a.data));
        return { count: found.length };
      },
      upsert: async (a: { where: Where; create: Record<string, unknown>; update: Record<string, unknown> }) => {
        await sleep();
        const row = find(a.where)[0];
        return row ? apply(row, a.update) : insert(a.create);
      },
      delete: async (a: { where: Where }) => (await sleep(), rows.splice(rows.indexOf(find(a.where)[0]), 1)[0]),
      deleteMany: async (a: { where?: Where }) => {
        await sleep();
        const gone = find(a.where);
        gone.forEach((r) => rows.splice(rows.indexOf(r), 1));
        return { count: gone.length };
      },
      aggregate: async (a: { where?: Where }) => {
        await sleep();
        const found = find(a.where);
        return {
          _sum: { remainingQty: found.length ? found.reduce((s, r) => s + (r.remainingQty as number), 0) : null },
          _count: found.length,
        };
      },
    };
  }

  const models = Object.fromEntries(TABLES.map((t) => [t, model(t)])) as Record<Table, ReturnType<typeof model>>;

  async function $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const held: Array<() => void> = [];
    const mine = new Set<string>();
    const $queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join(" ");
      if (!sql.includes("FOR UPDATE")) throw new Error(`Неожиданный запрос: ${sql}`);
      const ids = values.flatMap((v) => (v as { values?: string[] })?.values ?? [v as string]).sort();
      if (sql.includes('FROM "StockBatch"')) {
        const batches = await models.stockBatch.findMany({
          where: { skuId: ids[0], isExhausted: false, remainingQty: { gt: 0 } },
        });
        return batches.map((b) => ({ id: b.id, remainingQty: (b as Row).remainingQty }));
      }
      for (const id of ids) {
        if (mine.has(id)) continue;
        while (locks.has(id)) await locks.get(id);
        let release = () => {};
        locks.set(id, new Promise<void>((resolve) => (release = resolve)));
        mine.add(id);
        held.push(() => {
          locks.delete(id);
          release();
        });
      }
      return [];
    };
    try {
      return await fn({ ...models, $queryRaw });
    } finally {
      held.forEach((release) => release());
    }
  }

  /** Товар с одной партией. `inBatches` отличается от остатка у старых товаров с расхождением. */
  function addSku(id: string, stock: number, inBatches = stock) {
    tables.inventorySku.push({ id, name: id, ...DEFAULTS.inventorySku, stockQuantity: stock });
    if (inBatches > 0) {
      tables.stockBatch.push({
        id: `${id}-batch`,
        ...DEFAULTS.stockBatch,
        skuId: id,
        initialQty: inBatches,
        remainingQty: inBatches,
        receiptDate: new Date(0),
      });
    }
  }

  /** [остаток в карточке, сумма партий] — должны совпадать. */
  function stock(id: string): [number, number] {
    const sku = tables.inventorySku.find((s) => s.id === id)!;
    const inBatches = tables.stockBatch
      .filter((b) => b.skuId === id && !b.isExhausted)
      .reduce((sum, b) => sum + (b.remainingQty as number), 0);
    return [sku.stockQuantity as number, inBatches];
  }

  /** Журнал по товару: «тип изменение→остаток». */
  function journal(id: string) {
    return tables.stockMovement
      .filter((m) => m.skuId === id)
      .map((m) => `${m.type} ${m.delta}→${m.balanceAfter}`);
  }

  function reset() {
    TABLES.forEach((t) => tables[t].splice(0));
    locks.clear();
  }

  return { prisma: { ...models, $transaction }, tables, addSku, stock, journal, reset };
}

function batchOrder(row: Record<string, unknown>) {
  const expires = row.expiresAt instanceof Date ? row.expiresAt.getTime() : 1e15;
  return expires + (row.receiptDate as Date).getTime() / 1e15;
}
