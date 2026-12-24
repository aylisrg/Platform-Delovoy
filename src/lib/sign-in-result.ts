import type { SignInResponse } from "next-auth/react";

/** Код ошибки входа, когда исчерпан лимит попыток (см. password-authorize.ts). */
export const SIGN_IN_RATE_LIMITED = "rate_limited";

export type SignInOutcome = "ok" | "rate-limited" | "failed";

/**
 * Разбор ответа `signIn(..., { redirect: false })`.
 *
 * `result.ok` — это HTTP-статус, а не результат входа: на неверный пароль
 * next-auth отвечает 200 с `error: "CredentialsSignin"`. Проверка одного `ok`
 * принимала отказ за успешный вход.
 */
export function signInOutcome(result: SignInResponse | undefined): SignInOutcome {
  if (result?.ok && !result.error) return "ok";
  return result?.code === SIGN_IN_RATE_LIMITED ? "rate-limited" : "failed";
}

export const SIGN_IN_RATE_LIMITED_TEXT =
  "Слишком много попыток входа. Подождите несколько минут или войдите по ссылке из письма.";
