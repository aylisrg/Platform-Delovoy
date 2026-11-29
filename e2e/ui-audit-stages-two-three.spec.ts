import { expect, test } from "@playwright/test";
import { loginAs } from "./helpers/auth";

test.beforeEach(async ({ page }) => {
  await page.route(/https:\/\/mc\.yandex\./, (route) => route.abort());
});

test("кафе: корзина, доставка, ошибка и сохранение заказа на 320px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.route("**/api/cafe/checkout", (route) =>
    route.fulfill({
      status: 503,
      json: { success: false, error: { message: "Тест: временно недоступно" } },
    }),
  );
  await page.goto("/cafe");
  await page
    .getByRole("button", { name: /^В корзину:/ })
    .first()
    .click();
  await page.getByRole("button", { name: /Корзина ·/ }).click();
  const cart = page.getByRole("dialog", { name: "Корзина" });
  await expect(cart).toBeVisible();
  await cart.getByLabel("Доставка в офис").check();
  await cart.getByLabel("Корпус и номер офиса").fill("Корпус 2, офис 201");
  const order = cart.getByRole("button", { name: /Оформить заказ|Оплатить/ });
  const email = cart.getByLabel("Email для чека");
  if (await email.count()) await email.fill("audit@example.test");
  await order.click();
  await expect(cart.getByRole("alert")).toContainText(
    "Тест: временно недоступно",
  );
  await expect(cart.getByLabel("Корпус и номер офиса")).toHaveValue(
    "Корпус 2, офис 201",
  );
  await cart.getByRole("button", { name: "Закрыть", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("button", { name: /Корзина · 1 ·/ }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("аренда: вкладки и фильтры возвращаются после Back и перезагрузки", async ({
  page,
}) => {
  await loginAs(page, "admin@local", "admin");
  await page.goto("/admin/rental");
  const tabs = page.getByRole("group", { name: "Разделы аренды" });
  await tabs.getByRole("button", { name: "Помещения" }).click();
  await expect(page).toHaveURL(/tab=offices/);
  await tabs.getByRole("button", { name: "Договоры" }).click();
  await page.goBack();
  await expect(tabs.getByRole("button", { name: "Помещения" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.reload();
  await expect(tabs.getByRole("button", { name: "Помещения" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("избранное едино для мобильного и настольного меню", async ({ page }) => {
  await loginAs(page, "admin@local", "admin");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/dashboard");
  await page
    .getByRole("button", { name: "В избранное: Кафе", exact: true })
    .click();
  await page.setViewportSize({ width: 320, height: 800 });
  await page.getByRole("button", { name: "Открыть меню" }).click();
  const menu = page.getByRole("dialog", { name: "Меню", exact: true });
  await expect(
    menu.getByRole("heading", { name: "Избранное", exact: true }),
  ).toBeVisible();
  await expect(
    menu.getByRole("button", { name: "Избранное: Кафе", exact: true }).first(),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    menu.getByRole("link", { name: "Мой профиль" }),
  ).toBeInViewport();
  await expect(
    menu.getByRole("button", { name: "Выйти", exact: true }),
  ).toBeInViewport();
});

test("возврат: сумма, ошибка и причина остаются в диалоге", async ({
  page,
}) => {
  await loginAs(page, "admin@local", "admin");
  await page.setViewportSize({ width: 320, height: 800 });
  await page.route(/\/api\/payments\?/, (route) =>
    route.fulfill({
      json: {
        success: true,
        data: [
          {
            id: "ui-refund",
            amount: "1000",
            refundedAmount: "200",
            status: "PARTIALLY_REFUNDED",
            description: "Тестовый платёж",
            moduleSlug: "gazebos",
            createdAt: "2026-11-29T12:00:00Z",
            refunds: [],
          },
        ],
        meta: { total: 1 },
      },
    }),
  );
  let requests = 0;
  await page.route("**/api/payments/ui-refund/refund", (route) => {
    requests++;
    return route.fulfill({
      status: 503,
      json: { success: false, error: { message: "Тест: возврат недоступен" } },
    });
  });
  await page.goto("/admin/payments?status=PARTIALLY_REFUNDED");
  await page.getByRole("button", { name: "Вернуть", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Возврат платежа" });
  await dialog.getByLabel("Причина возврата").fill("Повторная оплата");
  await dialog.getByRole("button", { name: /Вернуть 800/ }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "Тест: возврат недоступен",
  );
  await expect(dialog.getByLabel("Причина возврата")).toHaveValue(
    "Повторная оплата",
  );
  expect(requests).toBe(1);
});

test("новая задача сохраняет заполненную форму при ошибке", async ({
  page,
}) => {
  await loginAs(page, "admin@local", "admin");
  await page.route("**/api/tasks", async (route) => {
    if (route.request().method() === "POST")
      return route.fulfill({
        status: 503,
        json: {
          success: false,
          error: { message: "Тест: создание недоступно" },
        },
      });
    return route.continue();
  });
  await page.goto("/admin/tasks");
  await page
    .getByRole("button", { name: "+ Новая задача", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Новая задача" });
  await dialog.getByLabel("Название задачи").fill("Проверить освещение");
  await dialog.getByRole("button", { name: "Создать задачу" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "Тест: создание недоступно",
  );
  await expect(dialog.getByLabel("Название задачи")).toHaveValue(
    "Проверить освещение",
  );
});

test("Mini App: четыре вкладки, услуги и понятный вход гостю", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/webapp/services");
  const tabs = page.locator(".webapp-tabbar");
  await expect(tabs.getByRole("link")).toHaveCount(4);
  await expect(
    tabs.getByRole("link", { name: "Услуги", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "Автостоянка" })).toHaveAttribute(
    "href",
    "/avtostoyanka",
  );
  await expect(
    page.getByRole("link", { name: "Открыть бота в Telegram" }),
  ).toBeVisible();
  expect(
    await page.locator('meta[name="viewport"]').getAttribute("content"),
  ).not.toContain("user-scalable=no");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

for (const moduleSlug of ["gazebos", "ps-park"]) {
  test(`${moduleSlug}: дата восстанавливается через Back и при смене ширины`, async ({
    page,
  }) => {
    await loginAs(page, "admin@local", "admin");
    await page.goto(`/admin/${moduleSlug}?date=2030-03-10`);
    const date = page.getByLabel("Дата бронирования").filter({ visible: true });
    await expect(date).toHaveValue("2030-03-10");
    await page
      .getByRole("button", { name: "Следующий день" })
      .filter({ visible: true })
      .click();
    await expect(date).toHaveValue("2030-03-11");
    await page.goBack();
    await expect(date).toHaveValue("2030-03-10");
    await page.setViewportSize({ width: 320, height: 800 });
    await expect(date).toHaveValue("2030-03-10");
    await page.reload();
    await expect(date).toHaveValue("2030-03-10");
  });
}

test("платежи: Back восстанавливает прокрутку после загрузки списка", async ({
  page,
}) => {
  await loginAs(page, "admin@local", "admin");
  await page.route(/\/api\/payments\?/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fulfill({
      json: {
        success: true,
        data: Array.from({ length: 25 }, (_, i) => ({
          id: `scroll-${i}`,
          amount: "1000",
          refundedAmount: "0",
          status: "SUCCEEDED",
          description: `Платёж ${i}`,
          moduleSlug: "gazebos",
          createdAt: "2026-11-29T12:00:00Z",
          refunds: [],
        })),
        meta: { total: 25 },
      },
    });
  });
  await page.goto("/admin/payments?status=SUCCEEDED");
  await expect(page.getByText("Платёж 24", { exact: true })).toBeVisible();
  const scroller = page.locator("[data-admin-scroll]");
  await scroller.evaluate((el) => {
    el.scrollTop = 550;
  });
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(550);
  await page
    .locator("aside")
    .getByRole("link", { name: /Рабочий день/ })
    .click();
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
  await page.goBack();
  await expect(page.getByText("Платёж 24", { exact: true })).toBeVisible();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(550);
});
