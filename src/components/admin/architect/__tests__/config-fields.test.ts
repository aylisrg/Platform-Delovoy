import { describe, expect, it } from "vitest";
import { fromFields, toFields, type ConfigField } from "../config-fields";

const field = (patch: Partial<ConfigField>): ConfigField => ({ id: "1", key: "k", kind: "string", text: "", ...patch });

describe("редактор конфига модуля", () => {
  it("сохраняет типы, если ничего не менять", () => {
    const config = {
      openHour: 10,
      onlineBookingEnabled: false,
      phone: "8000",
      telephony: { displayPhone: "+7", lines: [1, 2] },
      empty: null,
      blank: "",
    };
    expect(fromFields(toFields(config))).toEqual({ ok: true, config });
  });

  it("правка числа и флага остаётся числом и флагом", () => {
    expect(
      fromFields([field({ key: "a", kind: "number", text: " 1,5 " }), field({ key: "b", kind: "boolean", text: "true" })])
    ).toEqual({ ok: true, config: { a: 1.5, b: true } });
  });

  it.each([
    ["пустое число", [field({ kind: "number", text: " " })], "«k»: нужно число"],
    ["текст вместо числа", [field({ kind: "number", text: "10 ч" })], "«k»: нужно число"],
    ["битый JSON", [field({ kind: "json", text: "{a:1}" })], "«k»: некорректный JSON"],
    ["пустой ключ", [field({ key: " " })], "У параметра не указан ключ"],
    ["повтор ключа", [field({}), field({ key: "k " })], "Ключ «k» указан дважды"],
  ])("не даёт сохранить: %s", (_name, fields, error) => {
    expect(fromFields(fields)).toEqual({ ok: false, error });
  });
});
