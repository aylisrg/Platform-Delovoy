/**
 * Минимальный in-memory эмулятор подмножества PrismaClient API,
 * необходимого для тестов сидеров. Покрывает:
 *
 *   - findUnique по уникальным полям
 *   - findFirst / findMany по where
 *   - upsert (create or update по where)
 *   - update по id
 *   - create
 *
 * Эмуляция уважает unique-constraints: повторный create с тем же ключом
 * бросает ошибку (имитирует Prisma P2002), что и нужно тестам идемпотентности.
 *
 * Используется только в тестах. Реальные сидеры работают с настоящим PrismaClient.
 */
import type { PrismaClient } from "@prisma/client";

type Row = Record<string, unknown> & { id: string };

let cuidCounter = 0;
function cuid(): string {
  cuidCounter += 1;
  return `c_${cuidCounter.toString().padStart(8, "0")}`;
}

type WhereCondition = Record<string, unknown>;

function matches(row: Row, where: WhereCondition): boolean {
  for (const [k, v] of Object.entries(where)) {
    if (v === undefined) continue;
    if (k === "deletedAt" && v === null) {
      if (row.deletedAt !== null && row.deletedAt !== undefined) return false;
      continue;
    }
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      // Prisma's `{ field: { in: [...] } }` filter.
      if ("in" in obj && Array.isArray(obj.in) && Object.keys(obj).length === 1) {
        if (!(obj.in as unknown[]).includes(row[k])) return false;
        continue;
      }
      // Prisma's `{ field: { not: value } }` filter.
      if ("not" in obj && Object.keys(obj).length === 1) {
        if (row[k] === obj.not) return false;
        continue;
      }
      // Composite-key shortcut: { building_floor_number: { ... } }
      const allMatch = Object.entries(obj).every(
        ([ck, cv]) => row[ck] === cv,
      );
      if (allMatch) continue;
      return false;
    }
    if (row[k] !== v) return false;
  }
  return true;
}

interface ModelStore {
  rows: Row[];
  uniqueKeys: string[][]; // each entry — unique constraint (single or composite)
}

function violatesUnique(store: ModelStore, candidate: Row, ignoreId?: string) {
  for (const keyset of store.uniqueKeys) {
    // Skip if any key in this constraint is null/undefined in candidate
    const candidateValues = keyset.map((k) => candidate[k]);
    if (candidateValues.some((v) => v === null || v === undefined)) continue;
    const conflict = store.rows.find((r) => {
      if (ignoreId && r.id === ignoreId) return false;
      return keyset.every((k) => r[k] === candidate[k]);
    });
    if (conflict) return true;
  }
  return false;
}

interface ModelDelegate {
  findUnique: (args: { where: WhereCondition }) => Promise<Row | null>;
  findFirst: (args: { where: WhereCondition }) => Promise<Row | null>;
  findMany: (args?: { where?: WhereCondition }) => Promise<Row[]>;
  create: (args: { data: Record<string, unknown> }) => Promise<Row>;
  update: (args: {
    where: WhereCondition;
    data: Record<string, unknown>;
  }) => Promise<Row>;
  upsert: (args: {
    where: WhereCondition;
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  }) => Promise<Row>;
  updateMany: (args: {
    where: WhereCondition;
    data: Record<string, unknown>;
  }) => Promise<{ count: number }>;
  count: (args?: { where?: WhereCondition }) => Promise<number>;
  __store: ModelStore;
}

function makeDelegate(uniqueKeys: string[][]): ModelDelegate {
  const store: ModelStore = { rows: [], uniqueKeys };

  const flattenWhere = (where: WhereCondition): WhereCondition => {
    // Normalize composite where like { building_floor_number: {...} } → flat keys.
    const out: WhereCondition = {};
    for (const [k, v] of Object.entries(where)) {
      if (typeof v === "object" && v !== null && !Array.isArray(v)) {
        // Scalar filters must survive normalization; only composite unique
        // selectors are flattened. The legal seed retires old slugs via not.
        if ("not" in v || "in" in v) {
          out[k] = v;
          continue;
        }
        for (const [ck, cv] of Object.entries(v as Record<string, unknown>)) {
          out[ck] = cv;
        }
      } else {
        out[k] = v;
      }
    }
    return out;
  };

  return {
    __store: store,
    async findUnique({ where }) {
      const flat = flattenWhere(where);
      return store.rows.find((r) => matches(r, flat)) ?? null;
    },
    async findFirst({ where }) {
      return store.rows.find((r) => matches(r, where)) ?? null;
    },
    async findMany(args) {
      const where = args?.where;
      // Копия массива: вызывающий код часто сортирует результат на месте.
      if (!where) return [...store.rows];
      return store.rows.filter((r) => matches(r, where));
    },
    async create({ data }) {
      const row: Row = {
        id: (data.id as string | undefined) ?? cuid(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      if (violatesUnique(store, row)) {
        throw new Error(
          `Unique constraint violation in create on keys ${JSON.stringify(store.uniqueKeys)}`,
        );
      }
      store.rows.push(row);
      return row;
    },
    async update({ where, data }) {
      const flat = flattenWhere(where);
      const idx = store.rows.findIndex((r) => matches(r, flat));
      if (idx === -1) throw new Error("Record not found for update");
      const merged: Row = {
        ...store.rows[idx],
        ...data,
        id: store.rows[idx].id,
        updatedAt: new Date(),
      };
      if (violatesUnique(store, merged, store.rows[idx].id)) {
        throw new Error("Unique constraint violation in update");
      }
      store.rows[idx] = merged;
      return merged;
    },
    async upsert({ where, create, update }) {
      const flat = flattenWhere(where);
      const existing = store.rows.find((r) => matches(r, flat));
      if (existing) {
        return this.update({ where: flat, data: update });
      }
      return this.create({ data: { ...flat, ...create } });
    },
    async updateMany({ where, data }) {
      const flat = flattenWhere(where);
      let count = 0;
      store.rows = store.rows.map((r) => {
        if (!matches(r, flat)) return r;
        count += 1;
        return { ...r, ...data } as Row;
      });
      return { count };
    },
    async count(args) {
      const where = args?.where;
      return where ? store.rows.filter((r) => matches(r, where)).length : store.rows.length;
    },
  };
}

export interface FakePrisma {
  user: ModelDelegate;
  module: ModelDelegate;
  resource: ModelDelegate;
  menuItem: ModelDelegate;
  office: ModelDelegate;
  recurringExpense: ModelDelegate;
  taskBoard: ModelDelegate;
  taskColumn: ModelDelegate;
  taskCategory: ModelDelegate;
  moduleAssignment: ModelDelegate;
  adminPermission: ModelDelegate;
  offerVersion: ModelDelegate;
  $transaction: <T>(fn: (tx: PrismaClient) => Promise<T>) => Promise<T>;
}

export function createFakePrisma(): FakePrisma {
  const fake: FakePrisma = {
    user: makeDelegate([["telegramId"], ["email"]]),
    module: makeDelegate([["slug"]]),
    resource: makeDelegate([]), // no DB-level unique
    menuItem: makeDelegate([]),
    office: makeDelegate([["parkSlug", "building", "floor", "number"]]),
    recurringExpense: makeDelegate([]),
    taskBoard: makeDelegate([["slug"]]),
    taskColumn: makeDelegate([["boardId", "sortOrder"]]),
    taskCategory: makeDelegate([["slug"]]),
    moduleAssignment: makeDelegate([["userId", "moduleId"]]),
    adminPermission: makeDelegate([["userId", "section"]]),
    offerVersion: makeDelegate([
      ["documentKey", "number"],
      ["documentKey", "slug"],
    ]),
    // Откат не эмулируется — проверяется на настоящей БД.
    $transaction: (fn) => fn(asPrisma(fake)),
  };
  return fake;
}

/** Cast helper — fake-prisma exposes only the subset used by seeders. */
export function asPrisma(fake: FakePrisma): PrismaClient {
  return fake as unknown as PrismaClient;
}
