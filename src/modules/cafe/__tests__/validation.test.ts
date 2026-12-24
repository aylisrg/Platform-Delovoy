import { describe, it, expect } from "vitest";
import {
  createMenuItemSchema,
  updateMenuItemSchema,
  createOrderSchema,
  orderFilterSchema,
  checkoutSchema,
  receiptEmailSchema,
  statsQuerySchema,
} from "@/modules/cafe/validation";

describe("createMenuItemSchema", () => {
  it("accepts valid input", () => {
    const result = createMenuItemSchema.safeParse({
      category: "Напитки",
      name: "Кофе Латте",
      price: 250,
    });
    expect(result.success).toBe(true);
  });

  it("accepts all optional fields", () => {
    const result = createMenuItemSchema.safeParse({
      category: "Пицца",
      name: "Маргарита",
      description: "Классическая пицца",
      price: 650,
      imageUrl: "https://example.com/pizza.jpg",
      sortOrder: 1,
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty category", () => {
    const result = createMenuItemSchema.safeParse({
      category: "",
      name: "Кофе",
      price: 100,
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty name", () => {
    const result = createMenuItemSchema.safeParse({
      category: "Напитки",
      name: "",
      price: 100,
    });
    expect(result.success).toBe(false);
  });

  it("цена — не точнее копейки", () => {
    const parse = (price: number) =>
      createMenuItemSchema.safeParse({ category: "Кофе", name: "Латте", price }).success;
    for (const price of [250, 149.9, 8.2, 0.29, 1.005 * 100, 19999.99]) expect(parse(price), String(price)).toBe(true);
    for (const price of [149.999, 0.001, 33.333]) expect(parse(price), String(price)).toBe(false);
  });

  it("rejects zero price", () => {
    const result = createMenuItemSchema.safeParse({
      category: "Напитки",
      name: "Вода",
      price: 0,
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative price", () => {
    const result = createMenuItemSchema.safeParse({
      category: "Напитки",
      name: "Вода",
      price: -50,
    });
    expect(result.success).toBe(false);
  });

  it("rejects invalid imageUrl", () => {
    const result = createMenuItemSchema.safeParse({
      category: "Напитки",
      name: "Вода",
      price: 50,
      imageUrl: "not-a-url",
    });
    expect(result.success).toBe(false);
  });
});

describe("updateMenuItemSchema", () => {
  it("accepts partial update (only isAvailable)", () => {
    const result = updateMenuItemSchema.safeParse({ isAvailable: false });
    expect(result.success).toBe(true);
  });

  it("accepts empty object (all optional)", () => {
    const result = updateMenuItemSchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it("rejects negative price in update", () => {
    const result = updateMenuItemSchema.safeParse({ price: -1 });
    expect(result.success).toBe(false);
  });
});

describe("createOrderSchema", () => {
  it("accepts valid order with one item", () => {
    const result = createOrderSchema.safeParse({
      items: [{ menuItemId: "item-1", quantity: 2 }],
    });
    expect(result.success).toBe(true);
  });

  it("accepts order with deliveryTo and comment", () => {
    const result = createOrderSchema.safeParse({
      items: [{ menuItemId: "item-1", quantity: 1 }],
      deliveryTo: "305",
      comment: "Без острого",
    });
    expect(result.success).toBe(true);
  });

  it("ограничивает количество и число позиций — тем же, что даёт набрать корзина", () => {
    const line = (quantity: number) => ({ menuItemId: "item-1", quantity });
    expect(createOrderSchema.safeParse({ items: [line(99)] }).success).toBe(true);
    expect(createOrderSchema.safeParse({ items: [line(100)] }).success).toBe(false);
    expect(createOrderSchema.safeParse({ items: Array(100).fill(line(1)) }).success).toBe(true);
    expect(createOrderSchema.safeParse({ items: Array(101).fill(line(1)) }).success).toBe(false);
  });

  it("слишком длинные адрес и комментарий: понятное сообщение по-русски", () => {
    const items = [{ menuItemId: "item-1", quantity: 1 }];
    const office = createOrderSchema.safeParse({ items, deliveryTo: "x".repeat(51) });
    const comment = createOrderSchema.safeParse({ items, comment: "x".repeat(501) });
    expect(office.error?.issues[0].message).toContain("не длиннее 50");
    expect(comment.error?.issues[0].message).toContain("не длиннее 500");
  });

  it("rejects empty items array", () => {
    const result = createOrderSchema.safeParse({ items: [] });
    expect(result.success).toBe(false);
  });

  it("rejects zero quantity", () => {
    const result = createOrderSchema.safeParse({
      items: [{ menuItemId: "item-1", quantity: 0 }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative quantity", () => {
    const result = createOrderSchema.safeParse({
      items: [{ menuItemId: "item-1", quantity: -1 }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects missing items field", () => {
    const result = createOrderSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

describe("orderFilterSchema", () => {
  it("accepts empty filter", () => {
    const result = orderFilterSchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it("accepts valid status filter", () => {
    const result = orderFilterSchema.safeParse({ status: "NEW" });
    expect(result.success).toBe(true);
  });

  it("accepts valid date range", () => {
    const result = orderFilterSchema.safeParse({
      dateFrom: "2026-01-01",
      dateTo: "2026-12-31",
    });
    expect(result.success).toBe(true);
  });

  it("rejects invalid status", () => {
    const result = orderFilterSchema.safeParse({ status: "INVALID" });
    expect(result.success).toBe(false);
  });

  it("rejects wrong date format", () => {
    const result = orderFilterSchema.safeParse({ dateFrom: "01-01-2026" });
    expect(result.success).toBe(false);
  });
});

// Той же схемой форма чекаута проверяет ввод до отправки, поэтому её поведение
// зафиксировано отдельно от checkoutSchema.
describe("receiptEmailSchema", () => {
  it("принимает валидный адрес", () => {
    expect(receiptEmailSchema.safeParse("guest@example.ru").success).toBe(true);
  });

  it("отклоняет строку без @ — типичная опечатка гостя", () => {
    expect(receiptEmailSchema.safeParse("Иван").success).toBe(false);
    expect(receiptEmailSchema.safeParse("").success).toBe(false);
    expect(receiptEmailSchema.safeParse("+79991234567").success).toBe(false);
  });

  it("режет адрес длиннее 200 символов", () => {
    const long = `${"a".repeat(200)}@example.ru`;
    expect(receiptEmailSchema.safeParse(long).success).toBe(false);
  });
});

describe("checkoutSchema", () => {
  const items = [{ menuItemId: "item-1", quantity: 1 }];

  it("минимальный чекаут — только корзина", () => {
    expect(checkoutSchema.safeParse({ items }).success).toBe(true);
  });

  it("принимает email для чека", () => {
    expect(
      checkoutSchema.safeParse({ items, customerEmail: "a@b.ru" }).success
    ).toBe(true);
  });

  it("отклоняет некорректный email", () => {
    expect(checkoutSchema.safeParse({ items, customerEmail: "не-почта" }).success).toBe(false);
  });

  // «Чеки от ЮKassa» доставляют чек только на почту, поэтому телефон в чекаут
  // не принимается: принятый, он дал бы оплаченный заказ без доставленного чека.
  it("телефон не попадает в чекаут — только email", () => {
    const result = checkoutSchema.safeParse({
      items,
      customerPhone: "+7 (916) 123-45-67",
    });
    expect(result.success).toBe(true);
    expect(result.success && "customerPhone" in result.data).toBe(false);
  });

  it("не принимает bookingId (публичный чекаут не привязывается к броням)", () => {
    const result = checkoutSchema.safeParse({ items, bookingId: "clzzzzzzzzzzzzzzzzzzzzzzz" });
    // omit просто выбрасывает ключ — парс проходит, но поля нет
    expect(result.success).toBe(true);
    if (result.success) {
      expect("bookingId" in result.data).toBe(false);
    }
  });

  it("пустая корзина отклоняется", () => {
    expect(checkoutSchema.safeParse({ items: [] }).success).toBe(false);
  });
});

describe("statsQuerySchema", () => {
  it("валидный период", () => {
    expect(
      statsQuerySchema.safeParse({ dateFrom: "2026-07-01", dateTo: "2026-07-22" }).success
    ).toBe(true);
  });

  it("dateFrom позже dateTo — ошибка", () => {
    expect(
      statsQuerySchema.safeParse({ dateFrom: "2026-07-22", dateTo: "2026-07-01" }).success
    ).toBe(false);
  });

  it("неверный формат даты — ошибка", () => {
    expect(statsQuerySchema.safeParse({ dateFrom: "22.07.2026", dateTo: "2026-07-22" }).success).toBe(false);
    expect(statsQuerySchema.safeParse({ dateFrom: "2026-07-01" }).success).toBe(false);
  });
});

describe("imageUrl (внешний URL или served-путь)", () => {
  it("принимает served-путь загруженного фото", () => {
    const result = updateMenuItemSchema.safeParse({
      imageUrl: "/api/cafe/menu/images/item-1-1721600000000.webp",
    });
    expect(result.success).toBe(true);
  });

  it("отклоняет чужие относительные пути", () => {
    expect(updateMenuItemSchema.safeParse({ imageUrl: "/etc/passwd" }).success).toBe(false);
    expect(
      updateMenuItemSchema.safeParse({ imageUrl: "/api/cafe/menu/images/../../secret" }).success
    ).toBe(false);
  });
});
