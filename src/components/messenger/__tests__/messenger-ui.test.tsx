// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatDto, MessageDto, ParticipantDto } from "@/lib/webapp/messenger-api";

const outbox = vi.hoisted(() => ({ enqueueMessage: vi.fn(), flushOutbox: vi.fn() }));
vi.mock("@/lib/webapp/chat-outbox", () => outbox);

import { ChatWindow } from "../ChatWindow";
import { NewChatDialog } from "../NewChatDialog";
import { OutboxNotice } from "../OutboxNotice";
import { ParticipantsDrawer } from "../ParticipantsDrawer";
import WebappMessengerClient from "@/app/webapp/messenger/WebappMessengerClient";

class FakeEventSource {
  static all: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.all.push(this);
  }
  close() {
    this.closed = true;
  }
  static emit(event: object) {
    act(() => {
      for (const es of this.all) if (!es.closed) es.onmessage?.({ data: JSON.stringify(event) });
    });
  }
}

type Reply = { status?: number; data?: unknown; message?: string } | Error;
let replies: Record<string, Reply>;
const calls: { method: string; path: string; body: Record<string, unknown> | undefined }[] = [];
const callsTo = (key: string) => calls.filter((c) => `${c.method} ${c.path}`.startsWith(key));

const message = (id: string, over: Partial<MessageDto> = {}): MessageDto => ({
  id,
  chatId: "c1",
  senderUserId: "u2",
  senderName: "Анна",
  senderImage: null,
  body: `текст ${id}`,
  clientId: null,
  editedAt: null,
  deletedAt: null,
  createdAt: new Date(Date.now() - 60_000).toISOString(),
  readByCount: 0,
  ...over,
});
const participant = (userId: string, name: string, role: "MEMBER" | "ADMIN" = "MEMBER"): ParticipantDto => ({
  userId,
  name,
  role,
  image: null,
  joinedAt: "2026-12-01T10:00:00.000Z",
  leftAt: null,
  unreadCount: 0,
  mutedUntil: null,
});
const chat = (over: Partial<ChatDto> = {}): ChatDto => ({
  id: "c1",
  kind: "DIRECT",
  title: null,
  createdByUserId: "me",
  lastMessageAt: "2026-12-01T10:00:00.000Z",
  archivedAt: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  unreadCount: 0,
  participants: [participant("me", "Я"), participant("u2", "Анна")],
  lastMessage: message("m1"),
  ...over,
});

beforeEach(() => {
  calls.length = 0;
  FakeEventSource.all = [];
  outbox.enqueueMessage.mockReset().mockResolvedValue(undefined);
  outbox.flushOutbox.mockReset().mockResolvedValue([]);
  replies = {
    "GET /chats/c1/messages": { data: [message("m1")] },
    "GET /chats/c1": { data: chat() },
    "GET /chats?": { data: { chats: [chat({ unreadCount: 2 })], nextCursor: null } },
    "POST /chats/c1/read": { data: { ok: true } },
    "POST /chats/c1/typing": { data: { ok: true } },
  };
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", async (url: string, init: { method?: string; body?: string } = {}) => {
    const path = url.replace("/api/messenger", "");
    const method = init.method ?? "GET";
    calls.push({ method, path, body: init.body ? JSON.parse(init.body) : undefined });
    const key = Object.keys(replies)
      .filter((k) => `${method} ${path}`.startsWith(k))
      .sort((a, b) => b.length - a.length)[0];
    const reply = key ? replies[key] : new Error(`нет ответа для ${method} ${path}`);
    if (reply instanceof Error) throw reply;
    const status = reply.status ?? 200;
    return new Response(
      JSON.stringify(
        status < 300
          ? { success: true, data: reply.data }
          : { success: false, error: { code: "X", message: reply.message } },
      ),
      { status },
    );
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const openChat = async (onRead?: (id: string) => void) => {
  render(<ChatWindow chatId="c1" currentUserId="me" currentUserName="Я" onRead={onRead} />);
  await screen.findByText("текст m1");
};
const type = (text: string) =>
  fireEvent.change(screen.getByLabelText("Сообщение"), { target: { value: text } });
const send = () => fireEvent.click(screen.getByText("Отправить"));

describe("ChatWindow", () => {
  it("показывает сообщения из ответа API и отмечает прочитанным последнее входящее", async () => {
    const onRead = vi.fn();
    await openChat(onRead);
    expect(await screen.findByText("Анна", { selector: ".font-semibold" })).toBeTruthy();
    await waitFor(() => expect(onRead).toHaveBeenCalledWith("c1"));
    expect(callsTo("POST /chats/c1/read")[0].body).toEqual({ upToMessageId: "m1" });
  });

  it("не загрузилось — причина и «Повторить» вместо пустой ленты", async () => {
    replies["GET /chats/c1/messages"] = { status: 403, message: "Доступ запрещён" };
    render(<ChatWindow chatId="c1" currentUserId="me" currentUserName="Я" />);
    expect((await screen.findByRole("alert")).textContent).toContain("Доступ запрещён");
    replies["GET /chats/c1/messages"] = { data: [message("m1")] };
    fireEvent.click(screen.getByText("Повторить"));
    await screen.findByText("текст m1");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("«прочитано» появляется, когда прочитал собеседник, а не при собственной загрузке", async () => {
    replies["GET /chats/c1/messages"] = {
      data: [message("m1"), message("zz", { senderUserId: "me", createdAt: new Date().toISOString() })],
    };
    await openChat();
    expect(screen.queryByLabelText("прочитано")).toBeNull();
    FakeEventSource.emit({ type: "read", chatId: "c1", userId: "me", upToMessageId: "zz" });
    expect(screen.queryByLabelText("прочитано")).toBeNull();
    FakeEventSource.emit({ type: "read", chatId: "c1", userId: "u2", upToMessageId: "zz" });
    expect(screen.getByLabelText("прочитано")).toBeTruthy();
  });

  it("отправленное показывается один раз: ответ и событие потока сливаются по clientId", async () => {
    await openChat();
    replies["POST /chats/c1/messages"] = new Error("ответ подставлен ниже");
    const original = globalThis.fetch;
    let saved: MessageDto | null = null;
    vi.stubGlobal("fetch", async (url: string, init: { method?: string; body?: string } = {}) => {
      if (init.method !== "POST" || !url.endsWith("/messages")) return original(url, init);
      const body = JSON.parse(init.body!);
      saved = message("m2", { senderUserId: "me", body: body.body, clientId: body.clientId });
      return new Response(JSON.stringify({ success: true, data: { message: saved, chat: {} } }));
    });
    type("Добрый день");
    send();
    await waitFor(() => expect(screen.queryByLabelText("ожидает отправки")).toBeNull());
    FakeEventSource.emit({ type: "message.created", chatId: "c1", message: saved! });
    expect(screen.getAllByText("Добрый день")).toHaveLength(1);
  });

  it("отказ сервера виден, текст возвращается в поле и в очередь не попадает", async () => {
    await openChat();
    replies["POST /chats/c1/messages"] = { status: 403, message: "Доступ запрещён" };
    type("Добрый день");
    send();
    expect((await screen.findByRole("alert")).textContent).toContain("Доступ запрещён");
    expect((screen.getByLabelText("Сообщение") as HTMLTextAreaElement).value).toBe("Добрый день");
    expect(screen.queryByLabelText("ожидает отправки")).toBeNull();
    expect(outbox.enqueueMessage).not.toHaveBeenCalled();
  });

  it("без связи сообщение встаёт в очередь с тем же clientId, с которым уходило", async () => {
    await openChat();
    replies["POST /chats/c1/messages"] = new TypeError("Failed to fetch");
    type("Добрый день");
    send();
    await waitFor(() => expect(outbox.enqueueMessage).toHaveBeenCalledTimes(1));
    expect(outbox.enqueueMessage).toHaveBeenCalledWith({
      id: callsTo("POST /chats/c1/messages")[0].body!.clientId,
      chatId: "c1",
      body: "Добрый день",
      userId: "me",
    });
    expect(screen.getByLabelText("ожидает отправки")).toBeTruthy();
  });

  it("правка подставляет ответ сервера; меню доступно с клавиатуры и закрывается по Escape", async () => {
    replies["GET /chats/c1/messages"] = { data: [message("m1", { senderUserId: "me" })] };
    replies["PATCH /chats/c1/messages/m1"] = {
      data: message("m1", { senderUserId: "me", body: "исправлено", editedAt: new Date().toISOString() }),
    };
    await openChat();
    const menu = screen.getByLabelText("Действия с сообщением");
    fireEvent.click(menu);
    expect(document.activeElement).toBe(screen.getByText("Редактировать"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(menu);

    fireEvent.click(menu);
    fireEvent.click(screen.getByText("Редактировать"));
    type("исправлено");
    fireEvent.click(screen.getByText("Сохранить"));
    expect(await screen.findByText("исправлено", { selector: "span" })).toBeTruthy();
  });

  it("неудачное удаление не выглядит удавшимся", async () => {
    replies["GET /chats/c1/messages"] = { data: [message("m1", { senderUserId: "me" })] };
    replies["DELETE /chats/c1/messages/m1"] = { status: 403, message: "Время вышло" };
    await openChat();
    fireEvent.click(screen.getByLabelText("Действия с сообщением"));
    fireEvent.click(screen.getByText("Удалить"));
    expect((await screen.findByRole("alert")).textContent).toContain("Время вышло");
    expect(screen.getByText("текст m1")).toBeTruthy();
  });

  it("после обрыва потока пропущенные сообщения дочитываются", async () => {
    await openChat();
    const [es] = FakeEventSource.all;
    expect(es.url).toBe("/api/webapp/events/stream?chats=c1");
    act(() => es.onopen?.());
    vi.useFakeTimers();
    act(() => es.onerror?.());
    act(() => void vi.advanceTimersByTime(1000));
    vi.useRealTimers();
    replies["GET /chats/c1/messages"] = {
      data: [message("m1"), message("m2", { createdAt: new Date().toISOString() })],
    };
    act(() => FakeEventSource.all[1].onopen?.());
    await screen.findByText("текст m2");
  });
});

describe("WebappMessengerClient — список чатов", () => {
  const renderClient = () => render(<WebappMessengerClient currentUserId="me" currentUserName="Я" />);

  it("показывает собеседника, последнее сообщение и поднимает счётчик по событию один раз", async () => {
    renderClient();
    await screen.findByText("текст m1");
    expect(screen.getByText("Анна")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    const created = { type: "message.created", chatId: "c1", message: message("m2") };
    FakeEventSource.emit(created);
    FakeEventSource.emit(created);
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("текст m2")).toBeTruthy();
  });

  it("поток открыт и при пустом списке; сообщение из нового чата обновляет список", async () => {
    replies["GET /chats?"] = { data: { chats: [], nextCursor: null } };
    renderClient();
    await screen.findByText("Чатов пока нет");
    expect(FakeEventSource.all).toHaveLength(1);
    replies["GET /chats?"] = { data: { chats: [chat()], nextCursor: null } };
    FakeEventSource.emit({ type: "message.created", chatId: "c1", message: message("m1") });
    await screen.findByText("Анна");
    expect(FakeEventSource.all).toHaveLength(1);
  });

  it("сбой загрузки не выдаётся за пустой список", async () => {
    replies["GET /chats?"] = { status: 500 };
    renderClient();
    expect((await screen.findByRole("alert")).textContent).toContain("Сервер временно недоступен");
    expect(screen.queryByText("Чатов пока нет")).toBeNull();
  });

  it("сотрудник видит в обращении имя клиента, удалённое сообщение подписано", async () => {
    replies["GET /chats?"] = {
      data: {
        chats: [
          chat({
            kind: "SUPPORT",
            participants: [participant("me", "Я", "ADMIN"), participant("u2", "Анна")],
            lastMessage: message("m1", { body: "", deletedAt: "2026-12-01T10:00:00.000Z" }),
          }),
        ],
        nextCursor: null,
      },
    };
    renderClient();
    expect(await screen.findByText("Анна · Поддержка")).toBeTruthy();
    expect(screen.getByText("Сообщение удалено")).toBeTruthy();
  });
});

describe("NewChatDialog", () => {
  const renderDialog = (onChatCreated = vi.fn(), onClose = vi.fn(), isAdmin = false) => {
    render(
      <NewChatDialog open onClose={onClose} onChatCreated={onChatCreated} isAdmin={isAdmin} currentUserId="me" />,
    );
    return { onChatCreated, onClose };
  };

  it("находит человека и открывает личный чат", async () => {
    replies["GET /users/search"] = { data: [{ id: "u2", name: "Анна", image: null }] };
    replies["POST /chats"] = { data: chat({ id: "c7" }) };
    const { onChatCreated } = renderDialog();
    fireEvent.click(screen.getByText("Личное"));
    fireEvent.change(screen.getByLabelText("Поиск пользователя"), { target: { value: "Анна" } });
    fireEvent.click(await screen.findByText("Анна"));
    await waitFor(() => expect(onChatCreated).toHaveBeenCalledWith("c7"));
    expect(callsTo("POST /chats")[0].body).toEqual({ kind: "DIRECT", otherUserId: "u2" });
  });

  it("отказ в личном чате и сбой создания обращения видны", async () => {
    replies["GET /users/search"] = { data: [{ id: "u2", name: "Анна", image: null }] };
    replies["POST /chats"] = { status: 403, message: "Нет общих связей с этим пользователем" };
    const { onChatCreated } = renderDialog();
    fireEvent.click(screen.getByText("Начать чат с поддержкой"));
    expect((await screen.findByRole("alert")).textContent).toContain("Нет общих связей");
    fireEvent.click(screen.getByText("Личное"));
    fireEvent.change(screen.getByLabelText("Поиск пользователя"), { target: { value: "Анна" } });
    fireEvent.click(await screen.findByText("Анна"));
    expect((await screen.findByRole("alert")).textContent).toContain("Нет общих связей");
    expect(onChatCreated).not.toHaveBeenCalled();
  });

  it("группу предлагает только администратору, Escape закрывает", () => {
    const { onClose } = renderDialog();
    expect(screen.queryByText("Группа")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    cleanup();
    renderDialog(vi.fn(), vi.fn(), true);
    expect(screen.getByText("Группа")).toBeTruthy();
  });
});

describe("ParticipantsDrawer", () => {
  const drawer = (open: boolean) => (
    <ParticipantsDrawer open={open} onClose={vi.fn()} chatId="c1" currentUserId="me" isAdmin chatKind="GROUP" />
  );

  it("показывает участников, отказ в удалении виден", async () => {
    replies["GET /chats/c1/participants"] = {
      data: [participant("me", "Я", "ADMIN"), participant("u2", "Анна")],
    };
    replies["DELETE /chats/c1/participants/u2"] = { status: 403, message: "Доступ запрещён" };
    render(drawer(true));
    fireEvent.click(await screen.findByLabelText("Удалить Анна"));
    expect((await screen.findByRole("alert")).textContent).toContain("Доступ запрещён");
    expect(screen.getByText("Анна")).toBeTruthy();
  });

  it("закрытая шторка недоступна с клавиатуры", () => {
    render(drawer(false));
    expect(document.querySelector("aside")!.hasAttribute("inert")).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe("OutboxNotice", () => {
  it("сообщает о непринятом сообщении и досылает при возврате сети", async () => {
    render(<OutboxNotice currentUserId="me" />);
    await waitFor(() => expect(outbox.flushOutbox).toHaveBeenCalledWith("me"));
    expect(screen.queryByRole("alert")).toBeNull();
    outbox.flushOutbox.mockResolvedValue([{ entry: { body: "Добрый день" }, reason: "Доступ запрещён" }]);
    act(() => void window.dispatchEvent(new Event("online")));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Добрый день");
    expect(alert.textContent).toContain("Доступ запрещён");
  });
});
