"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChatList } from "@/components/messenger/ChatList";
import { ChatWindow } from "@/components/messenger/ChatWindow";
import { NewChatDialog } from "@/components/messenger/NewChatDialog";
import { ParticipantsDrawer } from "@/components/messenger/ParticipantsDrawer";
import { OutboxNotice } from "@/components/messenger/OutboxNotice";
import { useChatList, type ListFilter } from "@/components/messenger/useChatList";
import { useChatStream, type StreamEvent } from "@/components/messenger/useChatStream";

type Props = {
  currentUserId: string;
  currentUserName: string | null;
  isAdmin: boolean;
  initialChatId?: string;
};

function EmptyChatIcon(): ReactNode {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.5}
      stroke="currentColor"
      className="w-16 h-16 mx-auto mb-4 opacity-20"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M8.625 12a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H8.25m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H12m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0h-.375m-13.5 3.01c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.184-4.183a1.14 1.14 0 0 1 .778-.332 48.294 48.294 0 0 0 5.83-.498c1.585-.233 2.708-1.626 2.708-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z"
      />
    </svg>
  );
}

export default function AdminMessengerClient({
  currentUserId,
  currentUserName,
  isAdmin,
  initialChatId,
}: Props): ReactNode {
  const [selectedChatId, setSelectedChatId] = useState<string | null>(initialChatId ?? null);
  const [search, setSearch] = useState<string>("");
  const [filter, setFilter] = useState<ListFilter>("ALL");
  const [newChatOpen, setNewChatOpen] = useState<boolean>(false);
  const [participantsOpen, setParticipantsOpen] = useState<boolean>(false);

  const {
    chats,
    loading,
    error,
    hasMore,
    loadMore,
    refresh,
    applyMessage,
    markChatRead,
  } = useChatList({
    currentUserId,
    search,
    filter,
  });

  const handleStreamEvent = useCallback(
    (event: StreamEvent): void => {
      if (event.type === "message.created") applyMessage(event.message);
    },
    [applyMessage],
  );

  // Без списка чатов: о новых сообщениях сервер сообщает по личному каналу и
  // каналам разделов, иначе новое обращение сюда бы не пришло.
  useChatStream({ chatIds: [], onEvent: handleStreamEvent, onReconnect: refresh });

  // Hotkeys
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const isMod = e.metaKey || e.ctrlKey;

      // Cmd/Ctrl+K — focus search
      if (isMod && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        const el = document.querySelector<HTMLInputElement>("[data-messenger-search]");
        el?.focus();
        return;
      }

      // Cmd/Ctrl+ArrowUp/Down — navigate chats
      if (isMod && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (chats.length === 0) return;
        e.preventDefault();
        const currentIdx = selectedChatId
          ? chats.findIndex((c) => c.id === selectedChatId)
          : -1;
        let nextIdx: number;
        if (e.key === "ArrowDown") {
          nextIdx = currentIdx < 0 ? 0 : Math.min(currentIdx + 1, chats.length - 1);
        } else {
          nextIdx = currentIdx <= 0 ? 0 : currentIdx - 1;
        }
        const next = chats[nextIdx];
        if (next) setSelectedChatId(next.id);
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chats, selectedChatId]);

  const selectedChat = selectedChatId
    ? chats.find((c) => c.id === selectedChatId) ?? null
    : null;

  return (
    <div className="relative flex h-full">
      <OutboxNotice currentUserId={currentUserId} />
      <div className="w-80 flex-shrink-0 border-r border-border flex flex-col bg-white">
        <ChatList
          chats={chats}
          selectedChatId={selectedChatId}
          onSelectChat={(id) => setSelectedChatId(id)}
          loading={loading}
          error={error}
          onRetry={refresh}
          hasMore={hasMore}
          onLoadMore={loadMore}
          currentUserId={currentUserId}
          search={search}
          onSearch={setSearch}
          filter={filter}
          onFilter={setFilter}
          onNewChat={() => setNewChatOpen(true)}
        />
      </div>

      <div className="flex-1 flex flex-col">
        {selectedChatId ? (
          <ChatWindow
            key={selectedChatId}
            chatId={selectedChatId}
            currentUserId={currentUserId}
            currentUserName={currentUserName}
            onRead={markChatRead}
            onOpenParticipants={() => setParticipantsOpen(true)}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center text-muted-foreground">
            <div className="text-center">
              <EmptyChatIcon />
              <p className="text-lg">Выберите чат</p>
            </div>
          </div>
        )}
      </div>

      <NewChatDialog
        open={newChatOpen}
        onClose={() => setNewChatOpen(false)}
        onChatCreated={(chatId) => {
          setNewChatOpen(false);
          setSelectedChatId(chatId);
          refresh();
        }}
        isAdmin={isAdmin}
        currentUserId={currentUserId}
      />

      {selectedChatId && (
        <ParticipantsDrawer
          open={participantsOpen}
          onClose={() => setParticipantsOpen(false)}
          chatId={selectedChatId}
          currentUserId={currentUserId}
          isAdmin={isAdmin}
          chatKind={selectedChat?.kind ?? null}
        />
      )}
    </div>
  );
}
