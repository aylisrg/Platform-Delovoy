import { describe, expect, it } from "vitest";
import { buildAuditCounts } from "../audit-counts";

const cola = { id: "cola", name: "Кола", stockQuantity: 10 };

describe("buildAuditCounts", () => {
  it("нетронутая строка — свежий остаток, введённая — как введена", () => {
    const chips = { id: "chips", name: "Чипсы", stockQuantity: 4 };
    expect(buildAuditCounts([cola, chips], { chips: "3" }, [])).toEqual({
      counts: [
        { skuId: "cola", actualQty: 10 },
        { skuId: "chips", actualQty: 3 },
      ],
      invalid: [],
    });
  });

  it("сохранённые и не изменённые подсчёты повторно не шлёт", () => {
    const afterSale = { ...cola, stockQuantity: 7 };
    const saved = [{ skuId: "cola", actualQty: 12 }];
    expect(buildAuditCounts([afterSale], { cola: "12" }, saved).counts).toEqual([]);
    expect(buildAuditCounts([afterSale], {}, saved).counts).toEqual([]);
    expect(buildAuditCounts([afterSale], { cola: "11" }, saved).counts).toEqual([{ skuId: "cola", actualQty: 11 }]);
  });

  it("пустое, дробное и отрицательное поле не превращает в число", () => {
    for (const value of ["", " ", "2.5", "-1"]) {
      expect(buildAuditCounts([cola], { cola: value }, [])).toEqual({ counts: [], invalid: ["Кола"] });
    }
    expect(buildAuditCounts([cola], { cola: "0" }, []).counts).toEqual([{ skuId: "cola", actualQty: 0 }]);
  });

  it("товар без остатка попадает в подсчёт, только если его ввели", () => {
    const empty = { ...cola, stockQuantity: 0 };
    expect(buildAuditCounts([empty], {}, []).counts).toEqual([]);
    expect(buildAuditCounts([empty], { cola: "2" }, []).counts).toEqual([{ skuId: "cola", actualQty: 2 }]);
  });
});
