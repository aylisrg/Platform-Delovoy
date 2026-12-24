import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import sitemap, { SITEMAP_PATHS } from "../sitemap";

const root = process.cwd();
const robots = readFileSync(join(root, "public/robots.txt"), "utf8");
const disallowed = [...robots.matchAll(/^Disallow: (\S+)$/gm)].map((match) => match[1]);

describe("sitemap", () => {
  it("каждый адрес ведёт на существующую страницу", () => {
    for (const path of SITEMAP_PATHS) {
      const page = path === "" ? "src/app/page.tsx" : `src/app/(public)${path}/page.tsx`;
      expect(existsSync(join(root, page)), page).toBe(true);
    }
  });

  it("не зовёт робота туда, что закрыто в robots.txt", () => {
    for (const path of SITEMAP_PATHS) {
      expect(disallowed.some((prefix) => `${path}/`.startsWith(prefix)), path).toBe(false);
    }
  });

  it("не выдаёт время запроса за дату изменения", () => {
    expect(sitemap().every((entry) => entry.lastModified === undefined)).toBe(true);
    expect(sitemap().map((entry) => entry.url)).toContain("https://delovoy-park.ru/avtostoyanka");
  });
});

describe("заголовки next.config", () => {
  const load = async () => (await nextConfig.headers?.()) ?? [];

  it("Mini App открывается только внутри Telegram, остальной сайт — нигде", async () => {
    const rules = await load();
    const policy = (source: string) =>
      rules.find((rule) => rule.source === source)?.headers.find((header) => header.key === "Content-Security-Policy")?.value;
    expect(policy("/:path*")).toContain("frame-ancestors 'self';");
    expect(policy("/webapp/:path*")).toContain("frame-ancestors 'self' https://web.telegram.org");
    const frameRule = rules.find((rule) => rule.headers.some((header) => header.key === "X-Frame-Options"));
    expect(frameRule?.source).toContain("?!webapp");
  });

  it("личные страницы закрыты от индексации заголовком и не спрятаны от робота", async () => {
    const rule = (await load()).find((item) => item.headers.some((header) => header.key === "X-Robots-Tag"));
    for (const path of ["webapp", "payments", "track", "report", "auth"]) {
      expect(rule?.source).toContain(path);
      expect(disallowed).not.toContain(`/${path}/`);
    }
  });
});
