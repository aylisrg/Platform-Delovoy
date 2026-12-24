export type FieldKind = "string" | "number" | "boolean" | "json";

export type ConfigField = {
  /** Постоянный: по ключу поле теряло бы фокус на каждой букве переименования. */
  id: string;
  key: string;
  kind: FieldKind;
  text: string;
};

let nextId = 0;

export function newField(): ConfigField {
  return { id: `f${nextId++}`, key: "", kind: "string", text: "" };
}

export function toFields(config: Record<string, unknown>): ConfigField[] {
  return Object.entries(config).map(([key, value]) => {
    const type = typeof value;
    const kind: FieldKind = type === "string" || type === "number" || type === "boolean" ? type : "json";
    return { ...newField(), key, kind, text: kind === "json" ? JSON.stringify(value) : String(value) };
  });
}

/**
 * Собирает конфиг, сохраняя тип каждого значения. Модули читают числа и флаги
 * по типу: `"10"` вместо `10` молча включало бы значение по умолчанию.
 */
export function fromFields(
  fields: ConfigField[]
): { ok: true; config: Record<string, unknown> } | { ok: false; error: string } {
  const config: Record<string, unknown> = {};
  for (const field of fields) {
    const key = field.key.trim();
    if (!key) return { ok: false, error: "У параметра не указан ключ" };
    if (Object.hasOwn(config, key)) return { ok: false, error: `Ключ «${key}» указан дважды` };

    if (field.kind === "string") {
      config[key] = field.text;
    } else if (field.kind === "boolean") {
      config[key] = field.text === "true";
    } else if (field.kind === "number") {
      const value = Number(field.text.trim().replace(",", "."));
      if (field.text.trim() === "" || !Number.isFinite(value)) {
        return { ok: false, error: `«${key}»: нужно число` };
      }
      config[key] = value;
    } else {
      try {
        config[key] = JSON.parse(field.text);
      } catch {
        return { ok: false, error: `«${key}»: некорректный JSON` };
      }
    }
  }
  return { ok: true, config };
}
