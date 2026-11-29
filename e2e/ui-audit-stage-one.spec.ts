import { test, expect } from "@playwright/test";
import { loginAs } from "./helpers/auth";

test.beforeEach(async ({ page }) => {
  await page.route(/https:\/\/mc\.yandex\./, (route) => route.abort());
});

test("главная и каталог согласованы, ссылки ведут к существующим действиям", async ({ page }) => {
  await page.goto("/");
  const homeCount = await page.locator("#offices").getByText(/Свободных помещений:/).innerText();
  await page.locator("#offices").getByRole("link", { name: "Посмотреть помещения и цены" }).click();
  await expect(page.getByTestId("occupancy-banner")).toContainText(homeCount);
  await expect(page.getByText("0 ₽", { exact: true })).toHaveCount(0);
  for (const [path, label, target] of [
    ["/rental", "Оставить заявку", "inquiry-form"],
    ["/cafe", "Корзина", "cart"],
    ["/avtostoyanka", "Как добраться", "directions"],
  ]) {
    await page.goto(path);
    await page.locator("header").first().getByRole("link", { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`#${target}$`));
    await expect(page.locator(`#${target}`)).toHaveCount(1);
  }
  await expect(page.getByRole("link", { name: "Построить маршрут", exact: true }).last()).toHaveAttribute("href", /yandex\.ru\/maps\/.*mode=routes/);
  if (await page.getByRole("link", { name: /Позвонить/ }).count() === 0) {
    await expect(page.getByText(/Охрана на въезде подскажет/)).toBeVisible();
    await expect(page.getByText(/Позвоните — подскажем/)).toHaveCount(0);
  }
});

for (const timezoneId of ["Asia/Dubai", "America/Los_Angeles"]) {
  test(`дата Плей Парка совпадает с выбранной в ${timezoneId}`, async ({ browser }) => {
    const context = await browser.newContext({ timezoneId });
    const page = await context.newPage();
    await page.route("**/api/ps-park/availability?**", (route) => route.fulfill({ json: { success: true, data: [] } }));
    const sessionReady = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/session");
    await page.goto("/ps-park");
    await sessionReady;
    // Next streaming can briefly retain a hidden copy of the server fragment.
    const grid = page.getByTestId("availability-grid").filter({ visible: true });
    await expect(grid).toHaveCount(1);
    await grid.getByLabel("Дата бронирования").fill("2030-03-10");
    await expect(grid.getByText("10-03-2030", { exact: true })).toBeVisible();
    await grid.getByRole("button", { name: "Следующий день" }).click();
    await expect(grid.getByLabel("Дата бронирования")).toHaveValue("2030-03-11");
    await expect(grid.getByText("11-03-2030", { exact: true })).toBeVisible();
    await context.close();
  });
}

test("вкладки аренды доступны на узких экранах, ссылки на несуществующие категории нет", async ({ page }) => {
  await loginAs(page, "admin@local", "admin");
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/admin/rental");
    const tabs = page.getByRole("group", { name: "Разделы аренды" });
    const contracts = tabs.getByRole("button", { name: "Договоры" });
    await contracts.scrollIntoViewIfNeeded();
    await expect(contracts).toBeInViewport();
    await contracts.click();
    await expect(contracts).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  }
  await page.goto("/admin/tasks");
  await expect(page.locator('a[href="/admin/tasks/categories"]')).toHaveCount(0);
});

test("менеджер не получает недоступные быстрые ссылки на дашборде", async ({ page }) => {
  await loginAs(page, "manager@local", "manager");
  await page.goto("/admin/dashboard");
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
  for (const section of ["architect", "modules", "monitoring", "users", "cafe"]) {
    await expect(page.locator(`main a[href="/admin/${section}"]`)).toHaveCount(0);
  }
  await expect(page.locator('main a[href="/admin/ps-park"]').first()).toBeVisible();
});
