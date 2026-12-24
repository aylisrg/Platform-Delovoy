import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const sql = readFileSync(resolve(root, "scripts/sanitize-dump.sql"), "utf8");
const shell = readFileSync(resolve(root, "scripts/sanitize-dump.sh"), "utf8");
const schema = readFileSync(resolve(root, "prisma/schema.prisma"), "utf8");

/** Строки встроенного `COPY <name> FROM STDIN … \.` */
function copyBlock(name: string): string[] {
  const match = sql.match(new RegExp(`COPY ${name} FROM STDIN[^\\n]*\\n([\\s\\S]*?)\\n\\\\\\.`));
  expect(match, `нет списка ${name}`).not.toBeNull();
  return match![1].split("\n");
}

const wipe = new Set(copyBlock("wipe"));
const mask = new Set(copyBlock("mask").map((line) => line.split("|").slice(0, 2).join(".")));
const keep = new Set(
  copyBlock("keep_raw").flatMap((line) => {
    const [table, columns] = line.split("|");
    return columns.split(" ").map((column) => `${table}.${column}`);
  }),
);

const enums = [...schema.matchAll(/^enum (\w+) \{/gm)].map(([, name]) => name);
// Массив enum-ов в information_schema — такой же ARRAY, как String[].
const textType = new RegExp(
  `^ {2}(\\w+)\\s+(?:(?:String|Json|Bytes)(?:\\[\\]|\\?)?|(?:${enums.join("|")})\\[\\])(?=\\s|$)(.*)$`,
  "gm",
);

/** Текстовые и JSON-колонки схемы: ключевые (id, FK) отдельно от остальных. */
const columns = [...schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)].flatMap(([, table, body]) => {
  const foreignKeys = new Set(
    [...body.matchAll(/fields: \[([^\]]+)\]/g)].flatMap(([, list]) => list.split(",").map((f) => f.trim())),
  );
  const compositeId = body.match(/@@id\(\[([^\]]+)\]\)/)?.[1].split(",").map((f) => f.trim()) ?? [];
  return [...body.matchAll(textType)].map(([, name, rest]) => ({
    table,
    id: `${table}.${name}`,
    key: foreignKeys.has(name) || compositeId.includes(name) || /@id\b/.test(rest),
  }));
});

describe("sanitize-dump.sql", () => {
  // Ровно так скрипт и сломался: маски ссылались на колонки, которых в схеме нет,
  // а новые колонки с телефонами и именами в них не попали.
  it("каждая текстовая колонка схемы замаскирована, очищена или проверена", () => {
    const missing = columns
      .filter(({ table, id, key }) => !key && !wipe.has(table) && !mask.has(id) && !keep.has(id))
      .map(({ id }) => id);
    expect(missing).toEqual([]);
  });

  it("в списках нет таблиц и колонок, которых нет в схеме", () => {
    const known = new Set(columns.map(({ id }) => id));
    const tables = new Set([...schema.matchAll(/^model (\w+) \{/gm)].map(([, name]) => name));
    expect([...mask, ...keep].filter((id) => !known.has(id))).toEqual([]);
    expect([...wipe].filter((table) => !tables.has(table))).toEqual([]);
  });

  it("колонка не может быть одновременно замаскированной и сохранённой", () => {
    expect([...mask].filter((id) => keep.has(id) || wipe.has(id.split(".")[0]))).toEqual([]);
  });

  it("ошибка SQL останавливает скрипт, временная база удаляется при любом исходе", () => {
    expect(shell).toMatch(/ON_ERROR_STOP=1 --single-transaction \\\n\s+-f .*sanitize-dump\.sql/);
    expect(shell).toContain("trap drop_tmp_db EXIT");
  });
});
