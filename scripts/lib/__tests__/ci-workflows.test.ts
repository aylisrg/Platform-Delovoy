import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const workflow = (name: string) => readFileSync(resolve(root, ".github/workflows", name), "utf8");

function scope(paths: string[]) {
  const result = spawnSync("bash", [resolve(root, "scripts/ci-scope.sh")], {
    encoding: "utf8",
    input: paths.length ? `${paths.join("\n")}\n` : "",
  });
  expect(result.status, result.stderr).toBe(0);
  return Object.fromEntries(result.stdout.trim().split("\n").map((line) => line.split("=")));
}

describe("ci-scope.sh", () => {
  it.each([
    [["docs/architecture/x.md", "docs/reviews/a/b.png"]],
    [["CLAUDE.md", "DEPLOYMENT.md"]],
    [[".claude/agents/qa-engineer.md", ".github/pull_request_template.md"]],
  ])("пропускает E2E и сборку, если изменены только документы: %j", (paths) => {
    expect(scope(paths)).toEqual({ code: "false", migrations: "false" });
  });

  it.each([
    "src/app/page.tsx",
    "Dockerfile",
    "e2e/cafe.spec.ts",
    ".github/workflows/deploy.yml",
    // Тексты оферт попадают в образ и в сидер — это не документация.
    "content/legal/privacy-policy/v2.md",
    "src/modules/cafe/README.md",
  ])("считает кодом %s, даже рядом с документами", (path) => {
    expect(scope(["docs/a.md", path])).toEqual({ code: "true", migrations: "false" });
  });

  it.each(["prisma/schema.prisma", "prisma/migrations/1/migration.sql", "package-lock.json", ".github/workflows/ci.yml"])(
    "сверяет миграции при изменении %s",
    (path) => expect(scope([path])).toEqual({ code: "true", migrations: "true" }),
  );

  it("включает все проверки, если список файлов получить не удалось", () => {
    expect(scope([])).toEqual({ code: "true", migrations: "true" });
  });
});

describe("ci.yml", () => {
  const ci = workflow("ci.yml");

  // Пропущенный job засчитывается branch protection как успешный. Если черновик
  // отчитается под обязательным именем, PR можно будет смержить без проверок.
  it.each(["Lint", "Test", "TypeScript Check", "Build Docker Image"])(
    "обязательная проверка «%s» в черновике отчитывается под другим именем",
    (name) => {
      expect(ci).toContain(
        `name: \${{ github.event.pull_request.draft && '${name} (черновик)' || '${name}' }}`,
      );
      expect(ci).not.toContain(`    name: ${name}\n`);
    },
  );

  it("запускается при переводе черновика в Ready и не собирает main повторно", () => {
    expect(ci).toContain("ready_for_review");
    expect(ci).not.toMatch(/^ {2}push:/m);
  });

  it("не пропускает сборку на уровне job: обязательное имя должно отчитаться", () => {
    const build = ci.slice(ci.indexOf("\n  build:\n"));
    expect(build).not.toMatch(/^ {4}if:/m);
  });
});

describe("deploy.yml", () => {
  const deploy = workflow("deploy.yml");

  it("выкатывает один раз на мерж: только push и ручной запуск", () => {
    expect(deploy).not.toMatch(/^ {2}workflow_run:/m);
    expect(deploy).toMatch(/^ {2}push:/m);
    expect(deploy).toMatch(/^ {2}workflow_dispatch:/m);
  });

  it("не теряет выкатку оферт и собственных изменений", () => {
    expect(deploy).not.toContain('"!**.md"');
    expect(deploy).toMatch(/"!\.github\/\*\*"\n\s+- "\.github\/workflows\/deploy\.yml"/);
  });
});
