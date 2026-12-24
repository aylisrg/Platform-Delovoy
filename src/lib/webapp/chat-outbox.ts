import { MessengerApiError, errorText, postMessage } from "./messenger-api";

/** Сообщение, ждущее связи. id — тот же clientId, с которым его уже могли отправить. */
export type OutboxEntry = {
  id: string;
  chatId: string;
  body: string;
  /** Нет у записей, сделанных до того, как очередь стала помнить автора. */
  userId?: string;
  createdAt: number;
};

export type RejectedEntry = { entry: OutboxEntry; reason: string };

const DB_NAME = "chat-outbox";
const STORE_NAME = "outbox";
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open IDB"));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE_NAME, mode).objectStore(STORE_NAME));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("IDB request failed"));
    });
  } finally {
    db.close();
  }
}

/** Реджектится, если хранилище недоступно, — вызывающий обязан сказать об этом. */
export async function enqueueMessage(entry: Omit<OutboxEntry, "createdAt" | "userId"> & { userId: string }): Promise<void> {
  await withStore("readwrite", (store) => store.put({ ...entry, createdAt: Date.now() }));
}

const deleteEntry = (id: string) => withStore("readwrite", (store) => store.delete(id));

// Монтирование и событие online приходят почти одновременно.
let running: Promise<RejectedEntry[]> | null = null;

/**
 * Отправляет накопленное и возвращает то, что сервер не принял: повторять
 * отказ бессмысленно, поэтому запись снимается, а причину показывает экран.
 */
export function flushOutbox(userId: string): Promise<RejectedEntry[]> {
  running ??= flush(userId).finally(() => {
    running = null;
  });
  return running;
}

async function flush(userId: string): Promise<RejectedEntry[]> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return [];

  const entries = await withStore<OutboxEntry[]>("readonly", (store) => store.getAll());
  const rejected: RejectedEntry[] = [];
  for (const entry of entries.sort((a, b) => a.createdAt - b.createdAt)) {
    // На общем устройстве мог войти другой человек: чужое от его имени не шлём.
    if (entry.userId && entry.userId !== userId) continue;
    try {
      await postMessage(entry.chatId, entry.body, entry.id);
      await deleteEntry(entry.id);
    } catch (err) {
      // Связи всё ещё нет — порядок сообщений важнее, остальное подождёт.
      if (!(err instanceof MessengerApiError) || err.retryable) break;
      await deleteEntry(entry.id);
      // Без автора текст мог быть чужим — на экран его не выводим.
      if (entry.userId) rejected.push({ entry, reason: errorText(err) });
    }
  }
  return rejected;
}
