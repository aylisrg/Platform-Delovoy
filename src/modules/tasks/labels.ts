export const PRIORITY_LABELS: Record<string, string> = {
  NONE: "Без приоритета",
  LOW: "Низкий",
  MEDIUM: "Средний",
  HIGH: "Высокий",
  CRITICAL: "Критичный",
};
export const SOURCE_LABELS: Record<string, string> = {
  MANUAL: "Создана сотрудником",
  TELEGRAM: "Telegram",
  EMAIL: "Электронная почта",
  WEB: "Сайт",
  API: "Интеграция",
};
export const ASSIGNEE_LABELS: Record<string, string> = {
  RESPONSIBLE: "Ответственный",
  COLLABORATOR: "Соисполнитель",
  WATCHER: "Наблюдатель",
};
export const EVENT_LABELS: Record<string, string> = {
  CREATED: "Задача создана",
  TITLE_CHANGED: "Изменён заголовок",
  DESCRIPTION_CHANGED: "Изменено описание",
  COLUMN_CHANGED: "Изменён статус",
  PRIORITY_CHANGED: "Изменён приоритет",
  CATEGORY_CHANGED: "Изменена категория",
  DUE_AT_CHANGED: "Изменён срок",
  DUE_CHANGED: "Изменён срок",
  LABELS_CHANGED: "Изменены метки",
  LABEL_ADDED: "Добавлена метка",
  LABEL_REMOVED: "Удалена метка",
  COLUMN_REORDERED: "Изменён порядок в колонке",
  STATUS_CHANGED: "Изменён статус",
  REPORTER_LINKED: "Привязан автор обращения",
  ATTACHMENT_ADDED: "Добавлено вложение",
  ASSIGNEE_ADDED: "Добавлен участник",
  ASSIGNEE_REMOVED: "Удалён участник",
  ASSIGNEE_ROLE_CHANGED: "Изменена роль участника",
  COMMENT_ADDED: "Добавлен комментарий",
  DELETED: "Задача удалена",
};
