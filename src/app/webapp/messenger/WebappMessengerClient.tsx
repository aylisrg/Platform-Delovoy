"use client";

/**
 * Webapp messenger — mobile-first fullscreen, two-column on md+.
 *
 * Контракт (см. PRD «webapp messenger pages»):
 *  - на мобиле виден ИЛИ список чатов, ИЛИ окно чата (переключается `view`)
 *  - на md+ обе колонки одновременно
 *  - кнопка «Назад» в чате на мобиле возвращает к списку
 *  - при mount/online/SW-нотификации `chat-sync-flush` — отправляем outbox
 *    (`OutboxNotice`)
 *  - SSE `message.created` — пробрасываем в `chatList.applyMessage`
 */

import type * as React from "react";
import { useCallback, useEffect, useState } from "react";
import { ChatList } from "@/components/messenger/ChatList";
import { ChatWindow } from "@/components/messenger/ChatWindow";
import { NewChatDialog } from "@/components/messenger/NewChatDialog";
import { ParticipantsDrawer } from "@/components/messenger/ParticipantsDrawer";
import { OutboxNotice } from "@/components/messenger/OutboxNotice";
import {
  useChatList,
  type ListFilter,
} from "@/components/messenger/useChatList";
import {
  useChatStream,
  type StreamEvent,
} from "@/components/messenger/useChatStream";

type Props = {
  currentUserId: string;
  currentUserName: string | null;
  initialChatId?: string;
};

export default function WebappMessengerClient({
  currentUserId,
  currentUserName,
  initialChatId,
}: Props): React.JSX.Element {
  const [selectedChatId, setSelectedChatId] = useState<string | null>(
    initialChatId ?? null,
  );
  const [view, setView] = useState<"list" | "chat">(
    initialChatId ? "chat" : "list",
  );
  const [search, setSearch] = useState<string>("");
  const [filter, setFilter] = useState<ListFilter>("ALL");
  const [newChatOpen, setNewChatOpen] = useState<boolean>(false);
  const [participantsOpen, setParticipantsOpen] = useState<boolean>(false);

  const chatList = useChatList({ currentUserId, search, filter });
  const { applyMessage } = chatList;

  const handleStreamEvent = useCallback(
    (event: StreamEvent): void => {
      if (event.type === "message.created") applyMessage(event.message);
    },
    [applyMessage],
  );

  // Без списка чатов: новые сообщения приходят по личному каналу, в том числе
  // из чата, которого в списке ещё нет.
  useChatStream({
    chatIds: [],
    onEvent: handleStreamEvent,
    onReconnect: chatList.refresh,
  });

  // Escape — назад к списку (на мобиле). Открытые диалоги и меню забирают его
  // себе и помечают событие обработанным.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && !e.defaultPrevented) setView("list");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const selectedChatKind =
    chatList.chats.find((c) => c.id === selectedChatId)?.kind ?? null;

  return (
    <div className="flex h-[calc(100vh-72px)] overflow-hidden relative">
      <OutboxNotice currentUserId={currentUserId} />
      {/* Sidebar */}
      <div
        className={`w-full md:w-80 flex-shrink-0 md:border-r border-border flex-col bg-white ${
          view === "chat" ? "hidden md:flex" : "flex"
        }`}
      >
        <ChatList
          chats={chatList.chats}
          selectedChatId={selectedChatId}
          onSelectChat={(id) => {
            setSelectedChatId(id);
            setView("chat");
          }}
          loading={chatList.loading}
          error={chatList.error}
          onRetry={chatList.refresh}
          hasMore={chatList.hasMore}
          onLoadMore={chatList.loadMore}
          currentUserId={currentUserId}
          search={search}
          onSearch={setSearch}
          filter={filter}
          onFilter={setFilter}
          onNewChat={() => setNewChatOpen(true)}
        />
      </div>

      {/* Chat window */}
      <div
        className={`flex-1 flex-col ${
          view === "list" ? "hidden md:flex" : "flex"
        }`}
      >
        {selectedChatId ? (
          <ChatWindow
            key={selectedChatId}
            chatId={selectedChatId}
            currentUserId={currentUserId}
            currentUserName={currentUserName}
            onRead={chatList.markChatRead}
            onBack={() => setView("list")}
            onOpenParticipants={() => setParticipantsOpen(true)}
          />
        ) : (
          <div className="hidden md:flex flex-1 items-center justify-center text-muted-foreground">
            <p>Выберите чат</p>
          </div>
        )}
      </div>

      <NewChatDialog
        open={newChatOpen}
        onClose={() => setNewChatOpen(false)}
        onChatCreated={(chatId) => {
          setNewChatOpen(false);
          setSelectedChatId(chatId);
          setView("chat");
          chatList.refresh();
        }}
        isAdmin={false}
        currentUserId={currentUserId}
      />

      {selectedChatId ? (
        <ParticipantsDrawer
          open={participantsOpen}
          onClose={() => setParticipantsOpen(false)}
          chatId={selectedChatId}
          currentUserId={currentUserId}
          isAdmin={false}
          chatKind={selectedChatKind}
        />
      ) : null}
    </div>
  );
}
