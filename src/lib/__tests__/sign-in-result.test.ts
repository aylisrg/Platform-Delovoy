import { describe, expect, it } from "vitest";
import { signInOutcome } from "../sign-in-result";

const response = (over: Record<string, unknown>) =>
  ({ error: undefined, code: undefined, status: 200, ok: true, url: "/", ...over }) as never;

describe("signInOutcome", () => {
  it("неверный пароль — это 200 и ok: true с error, а не успех", () => {
    expect(signInOutcome(response({ error: "CredentialsSignin", code: "credentials" }))).toBe("failed");
  });

  it("различает успех, лимит попыток и сбой запроса", () => {
    expect(signInOutcome(response({}))).toBe("ok");
    expect(signInOutcome(response({ error: "CredentialsSignin", code: "rate_limited" }))).toBe("rate-limited");
    expect(signInOutcome(response({ ok: false, status: 500 }))).toBe("failed");
    expect(signInOutcome(undefined)).toBe("failed");
  });
});
