"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MessageBubble } from "@/components/messenger/MessageBubble";
import { MessageComposer, type LocalMessage } from "@/components/messenger/MessageComposer";
import { TypingIndicator } from "@/components/messenger/TypingIndicator";
import { useChatStream, type StreamEvent } from "@/components/messenger/useChatStream";
import {
  deleteMessage,
  errorText,
  fetchChat,
  fetchMessages,
  getChatTitle,
  postRead,
} from "@/lib/webapp/messenger-api";

type Props = {
  chatId: string;
  currentUserId: string;
  currentUserName: string | null;
  /** Входящие в этом чате прочитаны — списку пора снять счётчик. */
  onRead?: (chatId: string) => void;
  onBack?: () => void;
  onOpenParticipants?: () => void;
};

type TypingUser = { userId: string; userName: string | null; expiresAt: number };

const TYPING_TTL_MS = 5000;
const NEAR_BOTTOM_PX = 100;
const MONTHS_RU = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];

/** Добавляет сообщения, заменяя уже показанные (в том числе свои неподтверждённые). */
function mergeMessages(prev: LocalMessage[], incoming: LocalMessage[]): LocalMessage[] {
  const next = [...prev];
  for (const msg of incoming) {
    const idx = next.findIndex(
      (m) => m.id === msg.id || (msg.clientId !== null && m.clientId === msg.clientId),
    );
    if (idx === -1) next.push(msg);
    else next[idx] = msg;
  }
  return next.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDateDivider(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  const sameDay = (a: Date, b: Date): boolean =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  if (sameDay(d, today)) return "Сегодня";
  if (sameDay(d, yesterday)) return "Вчера";
  return `${d.getDate()} ${MONTHS_RU[d.getMonth()]} ${d.getFullYear()}`;
}

function DateDivider({ iso }: { iso: string }): ReactNode {
  return (
    <div className="my-2 flex items-center justify-center">
      <span className="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">
        {formatDateDivider(iso)}
      </span>
    </div>
  );
}

function BackIcon(): ReactNode {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5"
      aria-hidden="true"
    >
      <path d="M19 12H5" />
      <path d="m12 19-7-7 7-7" />
    </svg>
  );
}

function GroupIcon(): ReactNode {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-5 w-5"
      aria-hidden="true"
    >
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

/** Состояние живёт в пределах одного чата: родитель обязан передать key={chatId}. */
export function ChatWindow(props: Props): ReactNode {
  const { chatId, currentUserId, currentUserName, onRead, onBack, onOpenParticipants } = props;

  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [typingUsers, setTypingUsers] = useState<TypingUser[]>([]);
  const [editingMessage, setEditingMessage] = useState<{ id: string; body: string } | null>(null);
  const [readUpTo, setReadUpTo] = useState<string | null>(null);
  const [chatTitle, setChatTitle] = useState<string>("Чат");

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const topSentinelRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const wasNearBottomRef = useRef<boolean>(true);
  const loadingOlderRef = useRef<boolean>(false);
  const prevScrollHeightRef = useRef<number>(0);
  const lastMarkedRef = useRef<string | null>(null);
  const loadedRef = useRef<boolean>(false);
  const scrolledRef = useRef<boolean>(false);
  const messagesRef = useRef<LocalMessage[]>(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Последние сообщения: первая загрузка и дочитывание после обрыва потока.
  const loadLatest = useCallback(
    async (isStale: () => boolean = () => false): Promise<void> => {
      try {
        const page = await fetchMessages(chatId);
        if (isStale()) return;
        const first = !loadedRef.current;
        loadedRef.current = true;
        // За время обрыва могло прийти больше страницы: старый хвост с дырой
        // посередине не склеиваем, его дочитает прокрутка вверх.
        const known = new Set(messagesRef.current.map((m) => m.id));
        const gap =
          !first && page.nextCursor !== null && !page.messages.some((m) => known.has(m.id));
        setMessages((prev) =>
          mergeMessages(gap ? prev.filter((m) => m.pending) : prev, page.messages),
        );
        if (first || gap) setCursor(page.nextCursor);
        setLoadError(null);
      } catch (err) {
        if (!isStale()) setLoadError(errorText(err));
      } finally {
        if (!isStale()) setLoading(false);
      }
    },
    [chatId],
  );

  useEffect(() => {
    let cancelled = false;
    void loadLatest(() => cancelled);
    fetchChat(chatId)
      .then((chat) => {
        if (!cancelled) setChatTitle(getChatTitle(chat, currentUserId));
      })
      .catch(() => {
        // останется заголовок по умолчанию, об ошибке скажет лента сообщений
      });
    return () => {
      cancelled = true;
    };
  }, [chatId, currentUserId, loadLatest]);

  // Отмечаем прочитанным только то, что человек видит: вкладка могла быть в фоне.
  const lastIncomingId = messages.findLast((m) => m.senderUserId !== currentUserId)?.id ?? null;
  const onReadRef = useRef(onRead);
  useEffect(() => {
    onReadRef.current = onRead;
  });
  useEffect(() => {
    if (lastIncomingId === null) return;
    const markRead = (): void => {
      if (document.visibilityState !== "visible" || lastMarkedRef.current === lastIncomingId) return;
      lastMarkedRef.current = lastIncomingId;
      postRead(chatId, lastIncomingId)
        .then(() => onReadRef.current?.(chatId))
        .catch(() => {
          lastMarkedRef.current = null; // повторим при следующем показе вкладки
        });
    };
    markRead();
    document.addEventListener("visibilitychange", markRead);
    return () => document.removeEventListener("visibilitychange", markRead);
  }, [chatId, lastIncomingId]);

  // Load older messages
  const loadOlder = useCallback(async (): Promise<void> => {
    if (loadingOlderRef.current || cursor === null) return;
    loadingOlderRef.current = true;
    const container = scrollRef.current;
    prevScrollHeightRef.current = container ? container.scrollHeight : 0;
    try {
      const page = await fetchMessages(chatId, cursor);
      setMessages((prev) => mergeMessages(prev, page.messages));
      setCursor(page.nextCursor);
      requestAnimationFrame(() => {
        if (container) {
          const diff = container.scrollHeight - prevScrollHeightRef.current;
          container.scrollTop = container.scrollTop + diff;
        }
        loadingOlderRef.current = false;
      });
    } catch (err) {
      setActionError(errorText(err));
      loadingOlderRef.current = false;
    }
  }, [chatId, cursor]);

  // IntersectionObserver on top sentinel for infinite scroll up
  useEffect(() => {
    const sentinel = topSentinelRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            void loadOlder();
          }
        }
      },
      { root, rootMargin: "100px 0px 0px 0px", threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadOlder]);

  // Track scroll position to know if user is near bottom
  const handleScroll = useCallback((): void => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    wasNearBottomRef.current = distanceFromBottom <= NEAR_BOTTOM_PX;
  }, []);

  // Auto-scroll on new messages
  useEffect(() => {
    if (!wasNearBottomRef.current || messages.length === 0) return;
    // При открытии прыгаем сразу: плавная прокрутка задела бы верх ленты и
    // запустила подгрузку старых сообщений.
    bottomRef.current?.scrollIntoView({
      behavior: scrolledRef.current ? "smooth" : "auto",
      block: "end",
    });
    scrolledRef.current = true;
  }, [messages]);

  // Prune expired typing users
  useEffect(() => {
    if (typingUsers.length === 0) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setTypingUsers((prev) => prev.filter((u) => u.expiresAt > now));
    }, 1000);
    return () => clearInterval(timer);
  }, [typingUsers.length]);

  // SSE event handler
  const handleEvent = useCallback(
    (event: StreamEvent): void => {
      if (event.type === "ping") return;
      if ("chatId" in event && event.chatId !== chatId) return;

      if (event.type === "message.created") {
        const incoming = event.message;
        setMessages((prev) => mergeMessages(prev, [incoming]));
        setTypingUsers((prev) => prev.filter((u) => u.userId !== incoming.senderUserId));
        return;
      }

      if (event.type === "message.edited") {
        const updated = event.message;
        setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
        return;
      }

      if (event.type === "message.deleted") {
        const id = event.messageId;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === id ? { ...m, deletedAt: new Date().toISOString() } : m,
          ),
        );
        return;
      }

      if (event.type === "typing") {
        if (event.userId === currentUserId) return;
        const expiresAt = Date.now() + TYPING_TTL_MS;
        setTypingUsers((prev) => {
          const idx = prev.findIndex((u) => u.userId === event.userId);
          const next: TypingUser = {
            userId: event.userId,
            userName: event.userName,
            expiresAt,
          };
          if (idx === -1) return [...prev, next];
          return prev.map((u, i) => (i === idx ? next : u));
        });
        return;
      }

      if (event.type === "read") {
        if (event.userId !== currentUserId) {
          setReadUpTo(event.upToMessageId);
        }
        return;
      }
    },
    [chatId, currentUserId],
  );

  useChatStream({
    chatIds: [chatId],
    onEvent: handleEvent,
    onReconnect: () => void loadLatest(),
  });

  const handleMessageSent = useCallback((msg: LocalMessage): void => {
    setMessages((prev) => mergeMessages(prev, [msg]));
    wasNearBottomRef.current = true;
  }, []);

  const handleMessageRejected = useCallback((clientId: string): void => {
    setMessages((prev) => prev.filter((m) => !(m.pending && m.clientId === clientId)));
  }, []);

  const handleDeleteMessage = useCallback(
    async (messageId: string): Promise<void> => {
      setActionError(null);
      try {
        await deleteMessage(chatId, messageId);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId ? { ...m, deletedAt: new Date().toISOString() } : m,
          ),
        );
      } catch (err) {
        setActionError(errorText(err));
      }
    },
    [chatId],
  );

  const groupedRendering = useMemo(() => {
    const items: ReactNode[] = [];
    const readIdx = readUpTo === null ? -1 : messages.findIndex((m) => m.id === readUpTo);
    let lastDayKey: string | null = null;
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]!;
      const dk = dayKey(msg.createdAt);
      if (dk !== lastDayKey) {
        items.push(<DateDivider key={`d-${dk}-${msg.id}`} iso={msg.createdAt} />);
        lastDayKey = dk;
      }
      const isMine = msg.senderUserId === currentUserId;
      const prev = i > 0 ? messages[i - 1]! : null;
      const showAvatar = !isMine && (prev === null || prev.senderUserId !== msg.senderUserId);
      const canChange = isMine && !msg.pending;
      items.push(
        <MessageBubble
          key={msg.id}
          message={msg}
          isMine={isMine}
          showAvatar={showAvatar}
          read={msg.readByCount > 0 || i <= readIdx}
          delivered={!msg.pending}
          onEdit={
            canChange
              ? () => setEditingMessage({ id: msg.id, body: msg.body })
              : undefined
          }
          onDelete={canChange ? () => void handleDeleteMessage(msg.id) : undefined}
        />,
      );
    }
    return items;
  }, [messages, currentUserId, readUpTo, handleDeleteMessage]);

  return (
    <div className="flex h-full flex-1 flex-col bg-background">
      <div className="flex items-center gap-3 border-b border-border px-3 py-3">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="rounded-full p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"
            aria-label="Назад"
          >
            <BackIcon />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{chatTitle}</div>
          {currentUserName && (
            <div className="truncate text-xs text-muted-foreground">
              {currentUserName}
            </div>
          )}
        </div>
        {onOpenParticipants && (
          <button
            type="button"
            onClick={onOpenParticipants}
            className="rounded-full p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Участники"
          >
            <GroupIcon />
          </button>
        )}
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto py-2"
      >
        <div ref={topSentinelRef} className="h-1" />
        {loading && messages.length === 0 ? (
          <div className="flex justify-center py-6">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted border-t-primary" />
          </div>
        ) : (
          <div className="flex flex-col gap-1">{groupedRendering}</div>
        )}
        {loadError && (
          <div role="alert" className="px-4 py-4 text-center text-sm text-red-600">
            {loadError}{" "}
            <button type="button" className="underline" onClick={() => void loadLatest()}>
              Повторить
            </button>
          </div>
        )}
        <TypingIndicator
          typingUsers={typingUsers.map((u) => ({
            userId: u.userId,
            userName: u.userName,
          }))}
        />
        <div ref={bottomRef} />
      </div>

      {actionError && (
        <div role="alert" className="bg-red-500/10 px-3 py-1 text-xs text-red-600">
          {actionError}
        </div>
      )}
      <MessageComposer
        chatId={chatId}
        currentUserId={currentUserId}
        onMessageSent={handleMessageSent}
        onMessageRejected={handleMessageRejected}
        editingMessage={editingMessage}
        onCancelEdit={() => setEditingMessage(null)}
      />
    </div>
  );
}
