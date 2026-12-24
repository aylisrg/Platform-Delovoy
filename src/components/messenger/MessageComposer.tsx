"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  MessengerApiError,
  errorText,
  patchMessage,
  postMessage,
  postTyping,
  type MessageDto,
} from "@/lib/webapp/messenger-api";

/** pending — сообщение показано, но сервер его ещё не подтвердил. */
export type LocalMessage = MessageDto & { pending?: boolean };

type Props = {
  chatId: string;
  currentUserId: string;
  onMessageSent: (msg: LocalMessage) => void;
  /** Сервер отказал: сообщение надо убрать из ленты. */
  onMessageRejected: (clientId: string) => void;
  disabled?: boolean;
  editingMessage?: { id: string; body: string } | null;
  onCancelEdit?: () => void;
};

const TYPING_THROTTLE_MS = 3000;
const MAX_BODY_LENGTH = 4000;
const MAX_ROWS = 5;
const LINE_HEIGHT_PX = 20;

function generateClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function autosize(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  const maxHeight = LINE_HEIGHT_PX * MAX_ROWS + 16;
  el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
}

export function MessageComposer(props: Props): ReactNode {
  const {
    chatId,
    currentUserId,
    onMessageSent,
    onMessageRejected,
    disabled,
    editingMessage,
    onCancelEdit,
  } = props;
  const [body, setBody] = useState<string>("");
  const [sending, setSending] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastTypingAtRef = useRef<number>(0);

  useEffect(() => {
    if (editingMessage) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- поле заполняется текстом выбранного сообщения
      setBody(editingMessage.body);
      setError(null);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          autosize(textareaRef.current);
        }
      });
    }
  }, [editingMessage]);

  const sendTyping = (): void => {
    const now = Date.now();
    if (now - lastTypingAtRef.current < TYPING_THROTTLE_MS) return;
    lastTypingAtRef.current = now;
    postTyping(chatId).catch(() => {
      // swallow typing errors
    });
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>): void => {
    setBody(e.target.value);
    setError(null);
    autosize(e.target);
    if (e.target.value.length > 0) sendTyping();
  };

  const clearInput = (): void => {
    setBody("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  };

  const submitEdit = async (messageId: string, text: string): Promise<void> => {
    setSending(true);
    setError(null);
    try {
      onMessageSent(await patchMessage(chatId, messageId, text));
      clearInput();
      onCancelEdit?.();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSending(false);
    }
  };

  const reject = (clientId: string, text: string, reason: string): void => {
    onMessageRejected(clientId);
    setError(`Сообщение не отправлено: ${reason}`);
    // Пока ждали ответа, человек мог начать писать следующее — его не затираем.
    setBody((current) => (current.length === 0 ? text : current));
  };

  const submitNew = async (text: string): Promise<void> => {
    const clientId = generateClientId();
    const createdAt = new Date().toISOString();

    onMessageSent({
      id: `local-${clientId}`,
      chatId,
      body: text,
      senderUserId: currentUserId,
      senderName: null,
      senderImage: null,
      createdAt,
      editedAt: null,
      deletedAt: null,
      clientId,
      readByCount: 0,
      pending: true,
    });
    clearInput();
    setError(null);
    setSending(true);

    try {
      onMessageSent(await postMessage(chatId, text, clientId));
    } catch (err) {
      if (err instanceof MessengerApiError && !err.retryable) {
        reject(clientId, text, err.message);
        return;
      }
      try {
        // clientId тот же: ответ мог потеряться уже после сохранения на сервере,
        // и с новым id сообщение ушло бы дважды.
        const { enqueueMessage } = await import("@/lib/webapp/chat-outbox");
        await enqueueMessage({ id: clientId, chatId, body: text, userId: currentUserId });
        setError(`${errorText(err)}. Сообщение отправится само, когда связь вернётся`);
      } catch {
        reject(clientId, text, errorText(err));
      }
    } finally {
      setSending(false);
    }
  };

  const handleSend = (): void => {
    const text = body.trim();
    if (!text || sending || disabled) return;
    if (editingMessage) {
      void submitEdit(editingMessage.id, text);
    } else {
      void submitNew(text);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const canSend = body.trim().length > 0 && !sending && !disabled;

  return (
    <div className="border-t border-border bg-background p-2">
      {editingMessage && (
        <div className="mb-1 flex items-center justify-between rounded bg-muted px-2 py-1 text-xs">
          <span className="truncate text-muted-foreground">
            Редактирование: {editingMessage.body}
          </span>
          <button
            type="button"
            className="ml-2 text-muted-foreground hover:text-foreground"
            onClick={() => {
              clearInput();
              setError(null);
              onCancelEdit?.();
            }}
          >
            Отмена
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="mb-1 rounded bg-red-500/10 px-2 py-1 text-xs text-red-600">
          {error}
        </div>
      )}
      <div className="flex items-end gap-2">
        <textarea
          ref={textareaRef}
          value={body}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          rows={1}
          maxLength={MAX_BODY_LENGTH}
          aria-label="Сообщение"
          placeholder="Сообщение"
          className="flex-1 resize-none rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
        />
        <button
          type="button"
          onClick={handleSend}
          disabled={!canSend}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40"
        >
          {editingMessage ? "Сохранить" : "Отправить"}
        </button>
      </div>
    </div>
  );
}
