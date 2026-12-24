"use client";

import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

type Field = {
  key: string;
  label: string;
  type: "number";
  min?: number;
  max?: number;
};

type ModuleSettingsProps = {
  moduleSlug: string;
  fields: Field[];
};

export function ModuleSettings({ moduleSlug, fields }: ModuleSettingsProps) {
  /** Значения как в полях ввода: очищенное поле — пустая строка, а не NaN. */
  const [values, setValues] = useState<Record<string, string>>({});
  /** Что пришло с сервера: пустое поле, которое и было пустым, — не ошибка. */
  const [loaded, setLoaded] = useState<Record<string, string> | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Только поля этой формы. Ответ содержит весь конфиг модуля, и раньше он
   * целиком уходил обратно при сохранении: форма, открытая до выключения
   * онлайн-брони, включала её снова.
   */
  function pickFields(config: Record<string, unknown>): Record<string, string> {
    return Object.fromEntries(
      fields.map(({ key }) => [key, typeof config[key] === "number" ? String(config[key]) : ""])
    );
  }

  async function loadSettings() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/${moduleSlug}/settings`);
      const json = await res.json();
      if (!json.success) throw new Error("Settings unavailable");
      const picked = pickFields(json.data as Record<string, unknown>);
      setValues(picked);
      setLoaded(picked);
    } catch {
      setLoaded(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadSettings();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSave() {
    setError(null);
    setSaved(false);

    const body: Record<string, number> = {};
    for (const field of fields) {
      const raw = (values[field.key] ?? "").trim();
      if (raw === "" && !loaded?.[field.key]) continue;
      const value = Number(raw);
      if (raw === "" || !Number.isInteger(value)) {
        setError(`Укажите целое число в поле «${field.label}»`);
        return;
      }
      body[field.key] = value;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/${moduleSlug}/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (json.success) {
        setLoaded(values);
        setSaved(true);
        setTimeout(() => setSaved(false), 3000);
      } else {
        setError(json.error?.message ?? "Ошибка сохранения");
      }
    } catch {
      setError("Не удалось сохранить");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="py-8 text-center text-sm text-zinc-400 animate-pulse">Загрузка настроек...</div>;
  }

  // Пустая форма после сбоя выглядела бы как «настройки не заданы».
  if (!loaded) {
    return (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        <p>Не удалось загрузить настройки модуля.</p>
        <button type="button" onClick={loadSettings} className="mt-2 underline">Повторить загрузку</button>
      </div>
    );
  }

  return (
    <Card>
      <CardHeader>
        <h2 className="font-semibold text-zinc-900">Настройки модуля</h2>
        <p className="text-xs text-zinc-400 mt-1">
          Изменения сохраняются в конфигурации модуля и логируются в аудит
        </p>
      </CardHeader>
      <CardContent>
        <div className="space-y-4 max-w-md">
          {fields.map((field) => (
            <div key={field.key}>
              <label
                htmlFor={`setting-${field.key}`}
                className="block text-sm font-medium text-zinc-700 mb-1"
              >
                {field.label}
              </label>
              <input
                id={`setting-${field.key}`}
                type="number"
                value={values[field.key] ?? ""}
                min={field.min}
                max={field.max}
                onChange={(e) => setValues({ ...values, [field.key]: e.target.value })}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          ))}

          {error && (
            <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          {saved && (
            <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-sm text-emerald-700">
              Настройки сохранены
            </div>
          )}

          <Button onClick={handleSave} disabled={saving}>
            {saving ? "Сохранение..." : "Сохранить"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
