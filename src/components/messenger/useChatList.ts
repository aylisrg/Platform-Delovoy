"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, fetchChats, type ChatDto, type MessageDto } from "@/lib/webapp/messenger-api";

export type ChatPreview = ChatDto;

export type ListFilter = "ALL" | "UNREAD" | "SUPPORT" | "DIRECT" | "GROUP";

type Options = {
  currentUserId: string;
  search?: string;
  filter?: ListFilter;
};

type Result = {
  chats: ChatPreview[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore: () => void;
  refresh: () => void;
  /** Новое сообщение из realtime-потока. */
  applyMessage: (message: MessageDto) => void;
  /** Чат открыт и прочитан — снять счётчик. */
  markChatRead: (chatId: string) => void;
};

const SEARCH_DEBOUNCE_MS = 300;

function sortByLastMessage(list: ChatPreview[]): ChatPreview[] {
  return [...list].sort((a, b) => {
    const av = a.lastMessageAt ? Date.parse(a.lastMessageAt) : 0;
    const bv = b.lastMessageAt ? Date.parse(b.lastMessageAt) : 0;
    return bv - av;
  });
}

export function useChatList({ currentUserId, search = "", filter = "ALL" }: Options): Result {
  const [chats, setChats] = useState<ChatPreview[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [debouncedSearch, setDebouncedSearch] = useState<string>(search);
  const [reloadKey, setReloadKey] = useState<number>(0);

  const abortRef = useRef<AbortController | null>(null);
  const chatsRef = useRef<ChatPreview[]>(chats);
  useEffect(() => {
    chatsRef.current = chats;
  }, [chats]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [search]);

  const fetchPage = useCallback(
    async (nextCursor: string | null, replace: boolean): Promise<void> => {
      if (abortRef.current) abortRef.current.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setLoading(true);
      setError(null);

      try {
        const page = await fetchChats(
          {
            search: debouncedSearch,
            kind: filter === "ALL" || filter === "UNREAD" ? undefined : filter,
            hasUnread: filter === "UNREAD",
            cursor: nextCursor ?? undefined,
          },
          ctrl.signal,
        );
        if (ctrl.signal.aborted) return;
        // Сервер отдаёт и обращения, где уже ответил другой сотрудник.
        const incoming =
          filter === "UNREAD" ? page.chats.filter((c) => c.unreadCount > 0) : page.chats;
        setChats((prev) => {
          if (replace) return sortByLastMessage(incoming);
          const map = new Map<string, ChatPreview>();
          for (const c of prev) map.set(c.id, c);
          for (const c of incoming) map.set(c.id, c);
          return sortByLastMessage(Array.from(map.values()));
        });
        setCursor(page.nextCursor);
        setLoading(false);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setError(errorText(err));
        setLoading(false);
      }
    },
    [debouncedSearch, filter],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- загрузка первой страницы
    void fetchPage(null, true);
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, [fetchPage, reloadKey]);

  const loadMore = useCallback((): void => {
    if (cursor === null || loading) return;
    void fetchPage(cursor, false);
  }, [loading, cursor, fetchPage]);

  const refresh = useCallback((): void => {
    setReloadKey((k) => k + 1);
  }, []);

  const applyMessage = useCallback(
    (message: MessageDto): void => {
      if (!chatsRef.current.some((c) => c.id === message.chatId)) {
        // Чат ещё не в списке (новое обращение) — берём его с сервера.
        refresh();
        return;
      }
      setChats((prev) =>
        sortByLastMessage(
          prev.map((c) => {
            // Одно сообщение может прийти двумя каналами: личным и раздела.
            if (c.id !== message.chatId || c.lastMessage?.id === message.id) return c;
            return {
              ...c,
              lastMessageAt: message.createdAt,
              lastMessage: message,
              unreadCount:
                message.senderUserId === currentUserId ? c.unreadCount : c.unreadCount + 1,
            };
          }),
        ),
      );
    },
    [currentUserId, refresh],
  );

  const markChatRead = useCallback((chatId: string): void => {
    setChats((prev) => prev.map((c) => (c.id === chatId ? { ...c, unreadCount: 0 } : c)));
  }, []);

  return {
    chats,
    loading,
    error,
    hasMore: cursor !== null,
    loadMore,
    refresh,
    applyMessage,
    markChatRead,
  };
}
