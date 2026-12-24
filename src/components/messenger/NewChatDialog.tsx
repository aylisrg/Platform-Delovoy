"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useModalFocus } from "@/hooks/use-modal-focus";
import {
  createChat,
  errorText,
  searchUsers,
  type FoundUser as SearchUser,
} from "@/lib/webapp/messenger-api";

type Props = {
  open: boolean;
  onClose: () => void;
  onChatCreated: (chatId: string) => void;
  isAdmin: boolean;
  currentUserId: string;
};

type Tab = "SUPPORT" | "DIRECT" | "GROUP";

const SEARCH_DEBOUNCE_MS = 300;
const HASH_COLORS = [
  "bg-blue-500",
  "bg-green-500",
  "bg-purple-500",
  "bg-orange-500",
  "bg-pink-500",
  "bg-cyan-500",
  "bg-amber-500",
  "bg-red-500",
];

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function hashColor(s: string): string {
  return HASH_COLORS[hashString(s) % HASH_COLORS.length]!;
}

function getInitials(name: string | null): string {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 1).toUpperCase();
  return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
}

function UserAvatar({ user }: { user: SearchUser }): ReactNode {
  if (user.image) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={user.image} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />;
  }
  return (
    <div
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-medium text-white ${hashColor(user.id)}`}
      aria-hidden="true"
    >
      {getInitials(user.name)}
    </div>
  );
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState<T>(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}

export function NewChatDialog(props: Props): ReactNode {
  const { open, onClose, onChatCreated, isAdmin, currentUserId } = props;
  const [tab, setTab] = useState<Tab>("SUPPORT");
  const dialogRef = useModalFocus<HTMLDivElement>(open, onClose);
  const [supportError, setSupportError] = useState<string | null>(null);

  // Direct tab state
  const [directQuery, setDirectQuery] = useState<string>("");
  const debouncedDirect = useDebouncedValue(directQuery, SEARCH_DEBOUNCE_MS);
  const [directResults, setDirectResults] = useState<SearchUser[]>([]);
  const [directSearching, setDirectSearching] = useState<boolean>(false);
  const [directError, setDirectError] = useState<string | null>(null);
  const [creating, setCreating] = useState<boolean>(false);

  // Group tab state
  const [groupTitle, setGroupTitle] = useState<string>("");
  const [groupQuery, setGroupQuery] = useState<string>("");
  const debouncedGroup = useDebouncedValue(groupQuery, SEARCH_DEBOUNCE_MS);
  const [groupResults, setGroupResults] = useState<SearchUser[]>([]);
  const [groupSelected, setGroupSelected] = useState<SearchUser[]>([]);
  const [groupSearching, setGroupSearching] = useState<boolean>(false);
  const [groupError, setGroupError] = useState<string | null>(null);

  // Reset state when opening
  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- каждое открытие начинается с чистой формы
    setTab("SUPPORT");
    setSupportError(null);
    setDirectQuery("");
    setDirectResults([]);
    setDirectError(null);
    setGroupTitle("");
    setGroupQuery("");
    setGroupResults([]);
    setGroupSelected([]);
    setGroupError(null);
  }, [open]);

  // Search users for direct tab
  useEffect(() => {
    if (!open || tab !== "DIRECT") return;
    if (debouncedDirect.trim().length === 0) {
      setDirectResults([]);
      return;
    }
    const ctrl = new AbortController();
    setDirectSearching(true);
    setDirectError(null);
    searchUsers(debouncedDirect.trim(), ctrl.signal)
      .then((users) => {
        if (!ctrl.signal.aborted) setDirectResults(users.filter((u) => u.id !== currentUserId));
      })
      .catch((err: unknown) => {
        if (!ctrl.signal.aborted) setDirectError(errorText(err));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setDirectSearching(false);
      });
    return () => ctrl.abort();
  }, [debouncedDirect, open, tab, currentUserId]);

  // Search users for group tab
  useEffect(() => {
    if (!open || tab !== "GROUP") return;
    if (debouncedGroup.trim().length === 0) {
      setGroupResults([]);
      return;
    }
    const ctrl = new AbortController();
    setGroupSearching(true);
    setGroupError(null);
    searchUsers(debouncedGroup.trim(), ctrl.signal)
      .then((users) => {
        if (!ctrl.signal.aborted) setGroupResults(users.filter((u) => u.id !== currentUserId));
      })
      .catch((err: unknown) => {
        if (!ctrl.signal.aborted) setGroupError(errorText(err));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setGroupSearching(false);
      });
    return () => ctrl.abort();
  }, [debouncedGroup, open, tab, currentUserId]);

  const create = useCallback(
    async (
      input: Parameters<typeof createChat>[0],
      setError: (message: string | null) => void,
    ): Promise<void> => {
      setError(null);
      setCreating(true);
      try {
        const chat = await createChat(input);
        onChatCreated(chat.id);
      } catch (err) {
        setError(errorText(err));
      } finally {
        setCreating(false);
      }
    },
    [onChatCreated],
  );

  const createGroupChat = async (): Promise<void> => {
    if (groupTitle.trim().length === 0) {
      setGroupError("Введите название группы");
      return;
    }
    if (groupSelected.length === 0) {
      setGroupError("Выберите хотя бы одного участника");
      return;
    }
    await create(
      {
        kind: "GROUP",
        title: groupTitle.trim(),
        participantUserIds: groupSelected.map((u) => u.id),
      },
      setGroupError,
    );
  };

  const toggleGroupParticipant = (user: SearchUser): void => {
    setGroupSelected((prev) => {
      if (prev.some((u) => u.id === user.id)) {
        return prev.filter((u) => u.id !== user.id);
      }
      return [...prev, user];
    });
  };

  if (!open) return null;

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "SUPPORT", label: "Поддержка" },
    { id: "DIRECT", label: "Личное" },
  ];
  if (isAdmin) tabs.push({ id: "GROUP", label: "Группа" });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-chat-dialog-title"
    >
      <div
        ref={dialogRef}
        className="w-full max-w-md rounded-xl bg-background p-6 shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 id="new-chat-dialog-title" className="text-lg font-semibold">
            Новый чат
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Закрыть"
          >
            ✕
          </button>
        </div>

        <div className="mb-4 flex gap-1 border-b border-border">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`px-3 py-2 text-sm font-medium transition-colors ${
                tab === t.id
                  ? "border-b-2 border-primary text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === "SUPPORT" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Создайте чат с командой поддержки. Мы ответим в течение рабочего дня.
            </p>
            <button
              type="button"
              onClick={() => void create({ kind: "SUPPORT" }, setSupportError)}
              disabled={creating}
              className="w-full rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              Начать чат с поддержкой
            </button>
            {supportError && (
              <div role="alert" className="rounded bg-red-500/10 px-3 py-2 text-xs text-red-600">
                {supportError}
              </div>
            )}
          </div>
        )}

        {tab === "DIRECT" && (
          <div className="space-y-3">
            <input
              type="search"
              value={directQuery}
              onChange={(e) => setDirectQuery(e.target.value)}
              aria-label="Поиск пользователя"
              placeholder="Поиск пользователя"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            />
            {directError && (
              <div role="alert" className="rounded bg-red-500/10 px-3 py-2 text-xs text-red-600">
                {directError}
              </div>
            )}
            <div className="max-h-72 overflow-y-auto">
              {directSearching && directResults.length === 0 ? (
                <div className="py-4 text-center text-sm text-muted-foreground">
                  Поиск…
                </div>
              ) : directResults.length === 0 && debouncedDirect.length > 0 && !directError ? (
                <div className="py-4 text-center text-sm text-muted-foreground">
                  Никого не найдено
                </div>
              ) : (
                <ul className="flex flex-col">
                  {directResults.map((user) => (
                    <li key={user.id}>
                      <button
                        type="button"
                        disabled={creating}
                        onClick={() =>
                          void create({ kind: "DIRECT", otherUserId: user.id }, setDirectError)
                        }
                        className="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-muted disabled:opacity-50"
                      >
                        <UserAvatar user={user} />
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">
                          {user.name ?? "Без имени"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {tab === "GROUP" && isAdmin && (
          <div className="space-y-3">
            <input
              type="text"
              value={groupTitle}
              onChange={(e) => setGroupTitle(e.target.value)}
              aria-label="Название группы"
              placeholder="Название группы"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            />

            {groupSelected.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {groupSelected.map((user) => (
                  <span
                    key={user.id}
                    className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs"
                  >
                    {user.name ?? "Без имени"}
                    <button
                      type="button"
                      onClick={() => toggleGroupParticipant(user)}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label={`Убрать ${user.name ?? "пользователя"}`}
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            )}

            <input
              type="search"
              value={groupQuery}
              onChange={(e) => setGroupQuery(e.target.value)}
              aria-label="Поиск участников"
              placeholder="Поиск участников"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            />

            <div className="max-h-52 overflow-y-auto">
              {groupSearching && groupResults.length === 0 ? (
                <div className="py-4 text-center text-sm text-muted-foreground">
                  Поиск…
                </div>
              ) : groupResults.length === 0 && debouncedGroup.length > 0 && !groupError ? (
                <div className="py-4 text-center text-sm text-muted-foreground">
                  Никого не найдено
                </div>
              ) : (
                <ul className="flex flex-col">
                  {groupResults.map((user) => {
                    const selected = groupSelected.some((u) => u.id === user.id);
                    return (
                      <li key={user.id}>
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => toggleGroupParticipant(user)}
                          className={`flex w-full items-center gap-3 rounded-lg p-2 text-left ${
                            selected ? "bg-accent" : "hover:bg-muted"
                          }`}
                        >
                          <UserAvatar user={user} />
                          <span className="min-w-0 flex-1 truncate text-sm font-medium">
                            {user.name ?? "Без имени"}
                          </span>
                          {selected && (
                            <span className="text-sm text-primary" aria-hidden="true">
                              ✓
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {groupError && (
              <div role="alert" className="rounded bg-red-500/10 px-3 py-2 text-xs text-red-600">
                {groupError}
              </div>
            )}

            <button
              type="button"
              onClick={() => void createGroupChat()}
              disabled={creating}
              className="w-full rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              Создать группу
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
