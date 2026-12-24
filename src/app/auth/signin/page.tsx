"use client";

import { signIn } from "next-auth/react";
import Link from "next/link";
import { useState, useEffect, useCallback, useRef, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { TelegramSignInBlock } from "@/components/auth/telegram-polling";
import { safeCallbackUrl } from "@/lib/safe-callback-url";
import { SIGN_IN_RATE_LIMITED_TEXT, signInOutcome } from "@/lib/sign-in-result";

type AuthView = "main" | "email";
type EmailMode = "password" | "magic-link";
type EmailSubView = "form" | "magic-link-sent" | "auto-signing-in";

// Inner component that uses useSearchParams (requires Suspense boundary)
function SignInInner() {
  const searchParams = useSearchParams();
  const [view, setView] = useState<AuthView>("main");
  const [emailMode, setEmailMode] = useState<EmailMode>("password");
  const [emailSubView, setEmailSubView] = useState<EmailSubView>("form");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // PRD AC-14: hide Telegram primary button when the bot is not
  // configured for this deployment. We default to ENABLED so the button
  // is visible immediately on page load (no flash of email-only). The
  // server-side /api/auth/providers-status check tells us if it's
  // actually misconfigured — runtime check, not build-time, so changing
  // env on prod takes effect without a Docker rebuild.
  const [telegramEnabled, setTelegramEnabled] = useState(true);
  const [vkEnabled, setVkEnabled] = useState(false);

  // «Куда вернуть после логина». Ставится auth-гейтом (proxy.ts) при заходе
  // на закрытую страницу и ссылкой FOR TEAM (?callbackUrl=/for-team).
  // Без него email/magic-link уводили на дефолтный дашборд, теряя адрес,
  // ради которого пользователь и пошёл логиниться.
  const rawCallbackUrl = searchParams.get("callbackUrl");

  const redirectAfterLogin = useCallback(async () => {
    const target = safeCallbackUrl(
      rawCallbackUrl,
      typeof window === "undefined" ? null : window.location.origin,
    );
    if (target) {
      window.location.href = target;
      return;
    }
    const sessionRes = await fetch("/api/auth/session");
    const session = await sessionRes.json();
    const role = session?.user?.role;
    if (role === "SUPERADMIN" || role === "ADMIN" || role === "MANAGER") {
      window.location.href = "/admin/dashboard";
    } else {
      window.location.href = "/dashboard";
    }
  }, [rawCallbackUrl]);

  // Провайдеры с полным редиректом (Telegram, VK) возвращаются на
  // /auth/redirect — туда callbackUrl нужно пробросить вложенным параметром.
  const providerCallbackUrl = rawCallbackUrl
    ? `/auth/redirect?callbackUrl=${encodeURIComponent(rawCallbackUrl)}`
    : "/auth/redirect";

  // Ping server-side provider status on mount — also triggers admin alert
  // if Telegram (primary login channel) is misconfigured. We use the
  // response to gate the Telegram button (PRD AC-14).
  useEffect(() => {
    fetch("/api/auth/providers-status")
      .then((r) => r.json())
      .then((body) => {
        if (body?.success && body.data) {
          if (typeof body.data.telegram === "boolean") {
            setTelegramEnabled(body.data.telegram);
          }
          if (typeof body.data.vk === "boolean") {
            setVkEnabled(body.data.vk);
          }
        }
      })
      .catch(() => {
        // Network error: keep TG visible; clicking will surface a real error.
      });
  }, []);

  // Handle magic link redirect: ?magic=<one-time signin nonce>
  // (Previously this carried userId — that was the security hole. Now
  // it carries a Redis-backed nonce that the magic-link Credentials
  // provider consumes atomically.)
  const startedMagicNonce = useRef<string | null>(null);
  useEffect(() => {
    const magicNonce = searchParams.get("magic");
    // Nonce одноразовый: повторный запуск эффекта получил бы отказ и показал
    // «ссылка недействительна» поверх уже состоявшегося входа.
    if (!magicNonce || startedMagicNonce.current === magicNonce) return;
    startedMagicNonce.current = magicNonce;

    setView("email");
    setEmailSubView("auto-signing-in");

    signIn("magic-link", { nonce: magicNonce, redirect: false }).then(
      async (result) => {
        if (signInOutcome(result) === "ok") {
          await redirectAfterLogin();
        } else {
          setEmailSubView("form");
          setError("Ссылка недействительна или уже была использована");
        }
      }
    );
  }, [searchParams, redirectAfterLogin]);

  // Handle error params: verify-email redirect (link-*) and Auth.js errors
  // (pages.error in auth.config.ts — Configuration, AccessDenied, ...)
  useEffect(() => {
    const errorParam = searchParams.get("error");
    if (!errorParam) return;

    if (errorParam === "link-expired" || errorParam === "invalid-link") {
      setView("email");
      setEmailSubView("form");
      setError(
        errorParam === "link-expired"
          ? "Ссылка истекла. Запросите новую."
          : "Недействительная ссылка. Запросите новую."
      );
      return;
    }
    setError("Не удалось войти. Попробуйте ещё раз или выберите другой способ.");
  }, [searchParams]);

  const handlePasswordLogin = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    const result = await signIn("credentials", {
      email,
      password,
      redirect: false,
    });

    const outcome = signInOutcome(result);
    if (outcome === "ok") {
      await redirectAfterLogin();
      return;
    }

    setError(outcome === "rate-limited" ? SIGN_IN_RATE_LIMITED_TEXT : "Неверный email или пароль");
    setLoading(false);
  }, [email, password, redirectAfterLogin]);

  const handleMagicLinkRequest = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth/email/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Без этого вход по ссылке из письма терял адрес возврата и уводил
        // на дефолтный дашборд — в обход того, ради чего пользователь и
        // пошёл логиниться (нашёл qa-engineer на PR #916).
        body: JSON.stringify({ email, callbackUrl: rawCallbackUrl ?? undefined }),
      });
      const data = await res.json();

      if (!data.success) {
        setError(data.error?.message || "Не удалось отправить письмо");
        setLoading(false);
        return;
      }

      setEmailSubView("magic-link-sent");
    } catch {
      setError("Ошибка сети");
    } finally {
      setLoading(false);
    }
  }, [email, rawCallbackUrl]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950 px-4">
      <div className="w-full max-w-md">
        {/* Header */}
        <div className="mb-8 text-center">
          <h1 className="text-3xl font-bold text-white">Деловой Парк</h1>
          <p className="mt-2 text-sm text-zinc-400">
            Войдите для бронирования и доступа к сервисам
          </p>
        </div>

        {/* Card */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-8">

          {/* Main view — Telegram first when configured, else email primary */}
          {view === "main" && (
            <div className="space-y-5">
              {telegramEnabled ? (
                <>
                  {/* Telegram — primary, Wave 2 deep-link flow */}
                  <TelegramSignInBlock callbackUrl={providerCallbackUrl} />

                  {/* Divider — collapsed "Other ways" */}
                  <details className="group">
                    <summary className="cursor-pointer list-none text-center text-xs text-zinc-500 hover:text-zinc-300">
                      <span className="group-open:hidden">Другие способы</span>
                      <span className="hidden group-open:inline">Скрыть</span>
                    </summary>

                    <div className="mt-3 space-y-2.5">
                      {vkEnabled && (
                        <button
                          onClick={() => signIn("vk-id", { callbackUrl: providerCallbackUrl })}
                          disabled={loading}
                          className="flex w-full items-center justify-center gap-3 rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:opacity-50"
                        >
                          <VkIconSmall />
                          Войти через VK
                        </button>
                      )}
                      <button
                        onClick={() => { setView("email"); setEmailSubView("form"); setError(""); }}
                        disabled={loading}
                        className="flex w-full items-center justify-center gap-3 rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:opacity-50"
                      >
                        <MailIconSmall />
                        Войти по Email
                      </button>
                    </div>
                  </details>
                </>
              ) : (
                /* Telegram not configured — VK or email becomes primary */
                <div className="space-y-2.5">
                  {vkEnabled && (
                    <button
                      onClick={() => signIn("vk-id", { callbackUrl: providerCallbackUrl })}
                      disabled={loading}
                      className="flex w-full items-center justify-center gap-3 rounded-xl bg-[#0077FF] px-4 py-4 text-sm font-medium text-white transition-colors hover:bg-[#0066DD] disabled:opacity-50"
                    >
                      <VkIconSmall />
                      Войти через VK
                    </button>
                  )}
                  <button
                    onClick={() => { setView("email"); setEmailSubView("form"); setError(""); }}
                    disabled={loading}
                    className={`flex w-full items-center justify-center gap-3 rounded-xl px-4 py-4 text-sm font-medium text-white transition-colors disabled:opacity-50 ${vkEnabled ? "border border-zinc-700 bg-zinc-800 hover:bg-zinc-700" : "bg-blue-600 hover:bg-blue-700"}`}
                  >
                    <MailIconSmall />
                    Войти по Email
                  </button>
                </div>
              )}

              {error && <p className="text-center text-sm text-red-400">{error}</p>}

              <p className="pt-1 text-center text-xs text-zinc-500">
                При первом входе аккаунт создаётся автоматически
              </p>
            </div>
          )}

          {/* Email flow */}
          {view === "email" && (
            <div className="space-y-4">
              {emailSubView !== "auto-signing-in" && (
                <button
                  onClick={() => { setView("main"); setEmailSubView("form"); setError(""); }}
                  className="text-sm text-blue-400 hover:text-blue-300 transition-colors"
                >
                  ← Назад
                </button>
              )}

              {/* Form sub-view */}
              {emailSubView === "form" && (
                <div className="space-y-4">
                  {/* Mode toggle — explicit choice between password and magic-link */}
                  <div role="tablist" className="grid grid-cols-2 gap-1 rounded-xl bg-zinc-800 p-1">
                    <button
                      role="tab"
                      aria-selected={emailMode === "password"}
                      type="button"
                      onClick={() => { setEmailMode("password"); setError(""); }}
                      className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                        emailMode === "password"
                          ? "bg-zinc-700 text-white"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      С паролем
                    </button>
                    <button
                      role="tab"
                      aria-selected={emailMode === "magic-link"}
                      type="button"
                      onClick={() => { setEmailMode("magic-link"); setError(""); setPassword(""); }}
                      className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                        emailMode === "magic-link"
                          ? "bg-zinc-700 text-white"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      Ссылка на почту
                    </button>
                  </div>

                  <form
                    onSubmit={emailMode === "password" ? handlePasswordLogin : handleMagicLinkRequest}
                    className="space-y-4"
                  >
                    <div>
                      <label htmlFor="email" className="block text-sm font-medium text-zinc-300">
                        Email
                      </label>
                      <input
                        id="email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        autoComplete="email"
                        className="mt-1 block w-full rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-3 text-sm text-white placeholder-zinc-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                        placeholder="you@example.com"
                      />
                    </div>

                    {emailMode === "password" && (
                      <div>
                        <label htmlFor="password" className="block text-sm font-medium text-zinc-300">
                          Пароль
                        </label>
                        <input
                          id="password"
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          required
                          autoComplete="current-password"
                          className="mt-1 block w-full rounded-xl border border-zinc-700 bg-zinc-800 px-4 py-3 text-sm text-white placeholder-zinc-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                          placeholder="••••••••"
                        />
                      </div>
                    )}

                    {error && <p className="text-sm text-red-400">{error}</p>}

                    <button
                      type="submit"
                      disabled={loading || !email || (emailMode === "password" && !password)}
                      className="w-full rounded-xl bg-blue-600 px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                    >
                      {loading
                        ? "Отправка..."
                        : emailMode === "password"
                          ? "Войти"
                          : "Отправить ссылку"}
                    </button>

                    {emailMode === "magic-link" && (
                      <p className="text-center text-xs text-zinc-500">
                        Пришлём одноразовую ссылку для входа. Если аккаунта нет — создадим при переходе.
                      </p>
                    )}
                  </form>
                </div>
              )}

              {/* Magic link sent sub-view */}
              {emailSubView === "magic-link-sent" && (
                <div className="space-y-4 text-center">
                  <div className="flex justify-center">
                    <div className="flex h-14 w-14 items-center justify-center rounded-full bg-blue-600/10">
                      <MailIcon />
                    </div>
                  </div>
                  <div>
                    <p className="text-base font-medium text-white">Проверьте почту</p>
                    <p className="mt-1 text-sm text-zinc-400">
                      Отправили письмо на{" "}
                      <span className="text-white font-medium">{email}</span>
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                      Перейдите по ссылке в письме — ссылка действительна 15 минут
                      {password && ". Откройте её в этом же браузере, иначе пароль не сохранится"}
                    </p>
                  </div>
                  <button
                    onClick={() => { setEmailSubView("form"); setError(""); }}
                    className="text-sm text-blue-400 hover:text-blue-300 transition-colors"
                  >
                    Изменить email или отправить повторно
                  </button>
                </div>
              )}

              {/* Auto-signing-in sub-view */}
              {emailSubView === "auto-signing-in" && (
                <div className="space-y-4 text-center py-4">
                  <div className="flex justify-center">
                    <div className="h-8 w-8 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
                  </div>
                  <p className="text-sm text-zinc-400">Выполняется вход...</p>
                </div>
              )}
            </div>
          )}

        </div>

        {/* Footer link */}
        <div className="mt-6 text-center">
          <Link href="/" className="text-sm text-zinc-400 transition-colors hover:text-white">
            ← На главную
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function SignInPage() {
  return (
    <Suspense fallback={
      <div className="flex min-h-screen items-center justify-center bg-zinc-950">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
      </div>
    }>
      <SignInInner />
    </Suspense>
  );
}

// --- SVG Icons ---

function MailIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="M2 7l10 7 10-7" />
    </svg>
  );
}

function MailIconSmall() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
      <rect width="24" height="24" rx="4" fill="#3b82f6" />
      <rect x="4" y="6" width="16" height="12" rx="1.5" stroke="white" strokeWidth="1.5" fill="none" />
      <path d="M4 8l8 5 8-5" stroke="white" strokeWidth="1.5" strokeLinecap="round" fill="none" />
    </svg>
  );
}

function VkIconSmall() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
      <rect width="24" height="24" rx="4" fill="#0077FF" />
      <path
        d="M12.6 16.5H11.3C11.3 16.5 8 16.6 5.1 13.6C2 10.4 2.2 7.5 2.2 7.5H5.5C5.5 7.5 5.6 9.7 7.5 11.7C7.9 12.1 8.3 12.4 8.6 12.7V7.5H11.7V11.9C12.2 11.7 12.8 11.1 13.3 10C13.8 9 13.9 7.5 13.9 7.5H17C17 7.5 16.9 9.4 15.9 11C15.5 11.7 14.9 12.4 14.2 12.9L17.8 16.5H14.3L12.1 14.2L12.6 16.5Z"
        fill="white"
      />
    </svg>
  );
}

