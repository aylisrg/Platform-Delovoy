"use client";

import { newField, type ConfigField, type FieldKind } from "./config-fields";

type Props = {
  fields: ConfigField[];
  onChange: (fields: ConfigField[]) => void;
};

const KIND_LABELS: Record<FieldKind, string> = {
  string: "Текст",
  number: "Число",
  boolean: "Да/нет",
  json: "JSON",
};

const INPUT_CLASS =
  "rounded border border-zinc-300 px-2 py-1 text-xs font-mono text-zinc-700 focus:outline-none focus:ring-1 focus:ring-blue-400";

export function ConfigEditor({ fields, onChange }: Props) {
  function update(id: string, patch: Partial<ConfigField>) {
    onChange(fields.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }

  return (
    <div className="space-y-2">
      {fields.length === 0 && (
        <p className="text-sm text-zinc-400">Конфиг пуст. Добавьте параметры ниже.</p>
      )}
      {fields.map((field) => (
        <div key={field.id} className="flex items-center gap-2">
          <input
            type="text"
            value={field.key}
            onChange={(e) => update(field.id, { key: e.target.value })}
            className={`w-36 ${INPUT_CLASS}`}
            placeholder="ключ"
            aria-label="Ключ"
          />
          <select
            value={field.kind}
            onChange={(e) => update(field.id, { kind: e.target.value as FieldKind })}
            className={INPUT_CLASS}
            aria-label="Тип значения"
          >
            {Object.entries(KIND_LABELS).map(([kind, label]) => (
              <option key={kind} value={kind}>
                {label}
              </option>
            ))}
          </select>
          {field.kind === "boolean" ? (
            <select
              value={field.text === "true" ? "true" : "false"}
              onChange={(e) => update(field.id, { text: e.target.value })}
              className={`flex-1 ${INPUT_CLASS}`}
              aria-label="Значение"
            >
              <option value="true">Да</option>
              <option value="false">Нет</option>
            </select>
          ) : (
            <input
              type="text"
              value={field.text}
              onChange={(e) => update(field.id, { text: e.target.value })}
              className={`flex-1 ${INPUT_CLASS}`}
              placeholder="значение"
              aria-label="Значение"
            />
          )}
          <button
            type="button"
            onClick={() => onChange(fields.filter((f) => f.id !== field.id))}
            className="text-zinc-400 hover:text-red-500 text-xs px-1"
            aria-label="Удалить"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...fields, newField()])}
        className="mt-1 text-xs text-blue-600 hover:underline"
      >
        + Добавить параметр
      </button>
    </div>
  );
}
