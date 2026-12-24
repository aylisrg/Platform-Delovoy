import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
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

  // Разовая активация применена 24.12.2026. Хук сверял vhost с файлом в репозитории
  // и ронял деплой при любой правке infra/nginx.
  it("не содержит разовых скриптов: релиз Плей Парка, часы беседок", () => {
    expect(deploy).not.toMatch(/PS_PARK_RELEASE|activate-ps-park-release/);
    expect(deploy).not.toContain("set-gazebo-working-hours");
  });

  it("видит теги и историю там, где по ним строится текст релиза", () => {
    const job = deploy.slice(deploy.indexOf("\n  deploy:\n"));
    const checkout = job.slice(job.indexOf("actions/checkout@"), job.indexOf("- name:"));
    expect(job).toContain("git describe --tags");
    expect(checkout).toContain("fetch-depth: 0");
  });

  it("создаёт каталог загрузок для uid 1001 и монтирует его в оба слота", () => {
    expect(deploy).toMatch(/install -d -o 1001 -g 1001 [^\n]*\/var\/www\/delovoy\/uploads/);
    const compose = readFileSync(resolve(root, "docker-compose.prod.yml"), "utf8");
    expect(compose.match(/- \/var\/www\/delovoy\/uploads:\/data\/uploads/g)).toHaveLength(2);
  });
});

describe("ops-workflow-ы", () => {
  const names = readdirSync(resolve(root, ".github/workflows")).filter((name) => name.endsWith(".yml"));
  const MASK = /\| sh (\/opt\/delovoy-park\/)?scripts\/mask-logs\.sh/;

  // Репозиторий публичный: лог Actions читает кто угодно.
  it.each(names)("%s не печатает сырые логи и crontab", (name) => {
    const raw = workflow(name)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => !line.startsWith("#"))
      .filter(
        (line) =>
          /docker (compose )?logs\b/.test(line) ||
          /tail .*\/var\/log\/nginx\//.test(line) ||
          /cat \/etc\/cron\.d/.test(line) ||
          /^crontab -l/.test(line),
      )
      .filter((line) => !MASK.test(line));
    expect(raw).toEqual([]);
  });

  it("скрипт маскировки доставляется на сервер", () => {
    for (const name of ["deploy.yml", "ops-nginx.yml", "site-watchdog.yml"]) {
      expect(workflow(name)).toMatch(/source: "[^"]*scripts\/mask-logs\.sh/);
    }
  });

  it("timeweb-provision не создаёт и не печатает приватный ключ", () => {
    // Подсказка с командой для владельца допустима, запуск — нет.
    expect(workflow("timeweb-provision.yml")).not.toMatch(/^\s*ssh-keygen/m);
    expect(workflow("timeweb-provision.yml")).not.toContain("cat /tmp/deploy_key");
  });

  it.each(["run-seed.yml", "yookassa-smoke.yml", "ops-env.yml"])("%s работает с активным слотом", (name) => {
    expect(workflow(name)).toContain("ACTIVE_SLOT");
    expect(workflow(name)).not.toMatch(/docker compose exec -T app\b/);
  });

  it("firewall-list не присваивает служебную переменную GROUPS", () => {
    expect(workflow("timeweb-manage.yml")).not.toMatch(/^\s*GROUPS=/m);
  });

  it("ops-nginx пересоздаёт edge: его конфиг примонтирован файлом", () => {
    expect(workflow("ops-nginx.yml")).toMatch(/up -d [^\n]*--force-recreate edge/);
  });

  it("staging: порт не пересекается со слотами прода, база сбрасывается двумя командами", () => {
    const files = ["docker-compose.staging.yml", "scripts/nginx-staging.conf", "scripts/setup-staging.sh"]
      .map((file) => readFileSync(resolve(root, file), "utf8"))
      .concat(workflow("deploy-staging.yml"));
    for (const text of files) expect(text).not.toMatch(/127\.0\.0\.1:300[01]\b/);
    expect(workflow("deploy-staging.yml")).not.toMatch(/DROP DATABASE[^"]*;[^"]*CREATE DATABASE/);
  });
});

describe("infra/nginx/delovoy-park.conf", () => {
  const vhost = readFileSync(resolve(root, "infra/nginx/delovoy-park.conf"), "utf8");

  it("сжимает статику, но не поток событий", () => {
    const types = vhost.match(/gzip_types([\s\S]*?);/)?.[1] ?? "";
    for (const type of ["text/css", "application/javascript", "application/json", "image/svg+xml"]) {
      expect(types).toContain(type);
    }
    expect(types).not.toContain("event-stream");
    expect(vhost).toMatch(/gzip_vary on;\s+gzip_proxied any;/);
  });

  it("разрешает встраивать Mini App и запрещает остальное", () => {
    expect(vhost).toContain("add_header X-Frame-Options $delovoy_frame_options always;");
    expect(vhost).toMatch(/"~\^\/webapp\(\/\|\$\)"\s+"";\s+default\s+"SAMEORIGIN";/);
  });
});
