import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enqueueMessage, flushOutbox } from "../chat-outbox";

/** Ровно те методы IndexedDB, которыми пользуется outbox. */
const rows = new Map<string, { id: string }>();
function request<T>(result: T) {
  const req = { result, onsuccess: null as (() => void) | null, onerror: null };
  queueMicrotask(() => req.onsuccess?.());
  return req;
}
const db = {
  transaction: () => ({
    objectStore: () => ({
      put: (v: { id: string }) => request(rows.set(v.id, v)),
      delete: (id: string) => request(rows.delete(id)),
      getAll: () => request([...rows.values()]),
    }),
  }),
  close: () => undefined,
};

const reply = (status: number, message = "отказ") =>
  new Response(
    JSON.stringify(
      status < 300
        ? { success: true, data: { message: { id: "m" }, chat: {} } }
        : { success: false, error: { code: "X", message } },
    ),
    { status },
  );
const sent: { path: string; body: { body: string; clientId: string } }[] = [];
let respond: (body: string) => Response | Promise<Response>;

const entry = (id: string, userId = "me") => ({ id, chatId: "c1", body: `текст ${id}`, userId });

beforeEach(() => {
  rows.clear();
  sent.length = 0;
  respond = () => reply(201);
  vi.stubGlobal("indexedDB", { open: () => request(db) });
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("fetch", async (path: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    sent.push({ path, body });
    return respond(body.body);
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("flushOutbox", () => {
  it("досылает с исходным clientId, чтобы сервер узнал повтор", async () => {
    await enqueueMessage(entry("k1"));
    expect(await flushOutbox("me")).toEqual([]);
    expect(sent).toEqual([
      { path: "/api/messenger/chats/c1/messages", body: { body: "текст k1", clientId: "k1" } },
    ]);
    expect(rows.size).toBe(0);
  });

  it("чужие сообщения на общем устройстве не отправляет", async () => {
    await enqueueMessage(entry("k1", "другой"));
    await flushOutbox("me");
    expect(sent).toEqual([]);
    expect(rows.size).toBe(1);
  });

  it("запись прошлой версии без автора уходит, а при отказе её текст не показываем", async () => {
    rows.set("k1", { ...entry("k1"), userId: undefined } as never);
    rows.set("k2", { ...entry("k2"), userId: undefined } as never);
    respond = (body) => (body === "текст k1" ? reply(403) : reply(201));
    expect(await flushOutbox("me")).toEqual([]);
    expect(sent).toHaveLength(2);
    expect(rows.size).toBe(0);
  });

  it("окончательный отказ снимает запись и называет причину, остальные уходят", async () => {
    await enqueueMessage(entry("k1"));
    await enqueueMessage(entry("k2"));
    respond = (body) => (body === "текст k1" ? reply(403, "Доступ запрещён") : reply(201));
    const rejected = await flushOutbox("me");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ entry: { id: "k1" }, reason: "Доступ запрещён" });
    expect(sent).toHaveLength(2);
    expect(rows.size).toBe(0);
  });

  it.each([
    ["лимит запросов", () => reply(429)],
    ["сбой сервера", () => reply(500)],
    ["нет сети", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("%s: сообщение остаётся в очереди, порядок сохраняется", async (_name, fail) => {
    await enqueueMessage(entry("k1"));
    await enqueueMessage(entry("k2"));
    respond = fail;
    expect(await flushOutbox("me")).toEqual([]);
    expect(sent).toHaveLength(1);
    expect([...rows.keys()]).toEqual(["k1", "k2"]);
  });

  it("одновременные вызовы не отправляют дважды", async () => {
    await enqueueMessage(entry("k1"));
    await Promise.all([flushOutbox("me"), flushOutbox("me")]);
    expect(sent).toHaveLength(1);
  });
});
