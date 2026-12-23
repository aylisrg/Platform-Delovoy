// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import * as og from "../opengraph-image";

afterEach(() => vi.unstubAllGlobals());

describe("opengraph-image", () => {
  it("не edge: там нет node:crypto из instrumentation.ts, и роут отвечал 500", () => {
    expect((og as { runtime?: string }).runtime).not.toBe("edge");
  });

  it("рендерит PNG без обращения к сети — кириллица из своего шрифта (#495)", async () => {
    const external: string[] = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      // WASM самого рендерера встроен как data:, это не сеть.
      if (url.startsWith("data:")) return realFetch(input, init);
      external.push(url);
      throw new Error("network is not allowed");
    });

    const res = await og.default();
    const png = Buffer.from(await res.arrayBuffer());

    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(external).toEqual([]);
  });
});
