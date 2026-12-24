-- Обезличивание копии прод-базы. Запускается только из scripts/sanitize-dump.sh
-- на временной базе: psql -v ON_ERROR_STOP=1 --single-transaction.
--
-- Каждая текстовая и JSON-колонка должна быть названа ровно в одном из трёх
-- списков ниже. Не названа — скрипт падает и дамп не выходит: молчаливый пропуск
-- новой колонки опаснее упавшей команды. Полноту списков относительно
-- schema.prisma проверяет scripts/lib/__tests__/sanitize-dump.test.ts.
\set QUIET on
SET client_min_messages = warning;

-- 1. Таблицы, которые очищаются целиком: журналы, доставка, токены, звонки.
CREATE TEMP TABLE wipe (tbl text PRIMARY KEY);
COPY wipe FROM STDIN;
Account
AuditLog
AvitoCallEvent
AvitoMessage
AvitoReview
BackupLog
BroadcastCampaign
CallLog
DeletionLog
EmailLog
InAppNotification
MergeCandidate
NotificationDeliverySkip
NotificationLink
NotificationLog
NovofonCall
OutgoingNotification
ProductEvent
RentalChangeLog
SavedTaskView
Session
SmsLog
SystemEvent
TelegramBotContact
TelegramLinkToken
UserNotificationChannel
VerificationToken
WebPushSubscription
\.

-- 2. Маски: таблица|колонка|SQL-выражение.
CREATE TEMP TABLE mask (tbl text, col text, expr text, PRIMARY KEY (tbl, col));
COPY mask FROM STDIN WITH (DELIMITER '|');
AvitoIntegration|avitoUserId|NULL
AvitoIntegration|accountName|NULL
AvitoIntegration|webhookSecret|NULL
AvitoItem|lastSyncError|NULL
Booking|clientName|CASE WHEN "clientName" IS NOT NULL THEN concat('Dev Client ', right(id, 6)) END
Booking|clientPhone|CASE WHEN "clientPhone" IS NOT NULL THEN '+79000000000' END
Booking|clientTelegram|NULL
Booking|cancelReason|CASE WHEN "cancelReason" IS NOT NULL THEN '[redacted]' END
Booking|googleEventId|NULL
Booking|metadata|pg_temp.redact("metadata")
Booking|acceptedIp|NULL
Booking|acceptedUserAgent|NULL
Booking|manageTokenHash|NULL
Chat|title|NULL
ChatMessage|body|'[redacted]'
Expense|name|concat('Expense ', right(id, 6))
Expense|description|NULL
FeedbackComment|text|'[redacted]'
FeedbackItem|description|'[redacted]'
FeedbackItem|screenshotPath|NULL
FeedbackItem|pageUrl|'/'
FinancialTransaction|performedByName|'Dev Staff'
FinancialTransaction|description|'[redacted]'
FinancialTransaction|metadata|pg_temp.redact("metadata")
InventoryAudit|notes|NULL
InventoryTransaction|note|NULL
ManagerTask|title|concat('Task ', right(id, 6))
ManagerTask|description|NULL
ManagerTask|resolution|NULL
ManagerTask|resolutionNote|NULL
Module|config|pg_temp.redact("config")
Office|metadata|pg_temp.redact("metadata")
Office|comment|NULL
Order|deliveryTo|CASE WHEN "deliveryTo" IS NOT NULL THEN '[redacted]' END
Order|comment|NULL
Park|config|pg_temp.redact("config")
Payment|providerPaymentId|CASE WHEN "providerPaymentId" IS NOT NULL THEN concat('dev_', id) END
Payment|confirmationUrl|NULL
Payment|description|'[redacted]'
Payment|idempotenceKey|concat('dev_', id)
Payment|customerEmail|NULL
Payment|customerPhone|NULL
Payment|metadata|pg_temp.redact("metadata")
PaymentRefund|providerRefundId|CASE WHEN "providerRefundId" IS NOT NULL THEN concat('dev_', id) END
PaymentRefund|idempotenceKey|concat('dev_', id)
PaymentRefund|reason|'[redacted]'
RecurringExpense|name|concat('Recurring ', right(id, 6))
RecurringExpense|description|NULL
RecurringExpense|serviceUrl|NULL
RentalContract|contractNumber|CASE WHEN "contractNumber" IS NOT NULL THEN concat('DEV-', right(id, 6)) END
RentalContract|documentUrl|NULL
RentalContract|notes|NULL
RentalDeal|contactName|concat('Dev Contact ', right(id, 6))
RentalDeal|phone|'+79000000000'
RentalDeal|email|NULL
RentalDeal|companyName|NULL
RentalDeal|requirements|NULL
RentalDeal|nextAction|NULL
RentalDeal|lostReason|NULL
RentalDeal|adminNotes|NULL
RentalInquiry|name|concat('Dev Contact ', right(id, 6))
RentalInquiry|phone|'+79000000000'
RentalInquiry|email|NULL
RentalInquiry|companyName|NULL
RentalInquiry|message|NULL
RentalInquiry|adminNotes|NULL
RentalNotificationSettings|fromEmail|'dev@example.com'
RentalNotificationSettings|fromName|'Dev'
RentalNotificationSettings|bankDetails|NULL
RentalNotificationSettings|managerName|NULL
RentalNotificationSettings|managerPhone|NULL
RentalNotificationSettings|escalationTelegramChatId|NULL
RentalPayment|amountAdjustmentReason|NULL
Resource|googleCalendarId|NULL
ShiftHandover|openedByName|'Dev Staff'
ShiftHandover|closedByName|CASE WHEN "closedByName" IS NOT NULL THEN 'Dev Staff' END
ShiftHandover|notes|NULL
ShiftHandover|handedOverByName|CASE WHEN "handedOverByName" IS NOT NULL THEN 'Dev Staff' END
ShiftHandover|handedOverTo|NULL
ShiftHandover|handoverNote|NULL
StockMovement|note|NULL
StockReceipt|invoiceNumber|NULL
StockReceipt|notes|NULL
StockReceipt|problemNote|NULL
StockReceiptCorrection|reason|NULL
StockReceiptCorrection|itemsBefore|pg_temp.redact("itemsBefore")
StockReceiptCorrection|itemsAfter|pg_temp.redact("itemsAfter")
Subscription|notes|NULL
Subscription|cancelReason|NULL
SubscriptionTransaction|reason|NULL
SubscriptionTransaction|performedByName|'Dev Staff'
Supplier|name|concat('Supplier ', right(id, 6))
Supplier|contactName|NULL
Supplier|phone|NULL
Supplier|email|NULL
Supplier|inn|NULL
Supplier|notes|NULL
Task|title|concat('Task ', right(id, 6))
Task|description|NULL
Task|externalContact|NULL
TaskComment|externalAuthor|NULL
TaskComment|body|'[redacted]'
TaskComment|attachments|NULL
TaskComment|emailMessageId|NULL
TaskEvent|metadata|pg_temp.redact("metadata")
Tenant|companyName|concat('Company ', right(id, 6))
Tenant|contactName|NULL
Tenant|phone|CASE WHEN "phone" IS NOT NULL THEN '+79000000000' END
Tenant|phonesExtra|NULL
Tenant|email|CASE WHEN "email" IS NOT NULL THEN concat(lower(id), '@example.com') END
Tenant|emailsExtra|NULL
Tenant|inn|NULL
Tenant|legalAddress|NULL
Tenant|notes|NULL
User|email|concat(lower(id), '@dev.local')
User|phone|NULL
User|name|concat('Dev User ', right(id, 6))
User|passwordHash|NULL
User|image|NULL
User|telegramId|NULL
User|vkId|NULL
User|gender|NULL
User|tags|'{}'
User|notes|NULL
User|phoneNormalized|NULL
User|emailNormalized|concat(lower(id), '@dev.local')
WriteOff|note|NULL
\.

-- 3. Проверено: справочники, коды, внутренние ссылки. Остаются как есть.
-- Первичные и внешние ключи перечислять не нужно.
CREATE TEMP TABLE keep_raw (tbl text, cols text);
COPY keep_raw FROM STDIN WITH (DELIMITER '|');
AdminPermission|section
AvitoItem|avitoItemId title url moduleSlug category
AvitoItemStatsSnapshot|period
Booking|moduleSlug resourceId managerId offerContentHash
ChatMessage|clientId
ChatParticipant|lastReadMessageId
EmailTemplate|moduleSlug key name subject bodyHtml bodyText variables parkSlug
Expense|currency createdById
FeedbackComment|authorId
FinancialTransaction|moduleSlug bookingId performedById
InventoryAudit|startedById completedById
InventorySku|name category unit
InventoryTransaction|bookingId moduleSlug performedById
ManagerTask|moduleSlug contractId tenantId paymentId assignedToId createdById resolvedById parkSlug
MenuItem|moduleSlug category name description imageUrl
Module|slug name description
ModuleNotificationRecipient|createdByUserId
NotificationEventPreference|eventType channelKinds quietHoursFrom quietHoursTo timezone updatedByUserId updatedVia
NotificationGlobalPreference|timezone quietHoursFrom quietHoursTo
OfferVersion|documentKey slug title body contentHash
Office|number parkSlug
Order|moduleSlug
OrderItem|menuItemId name
Park|slug name description contactPhone contactEmail legalAddress
Payment|provider currency subjectId moduleSlug userId createdById paymentMethodType cancellationReason
PaymentRefund|status createdById
RecurringExpense|currency createdById
ReleaseAnnouncement|version commitSha releaseNotes source
RentalContract|currency parkSlug
RentalDeal|desiredArea budget inquiryId tenantId contractId parkSlug
RentalInquiry|convertedToId parkSlug
RentalNotificationSettings|updatedById parkSlug
RentalPayment|currency markedPaidById
Resource|moduleSlug name description metadata
ShiftHandover|moduleSlug date openedById closedById handedOverById
StockBatch|receiptItemId
StockMovement|referenceId reversalOf performedById
StockReceipt|performedById moduleSlug confirmedById problemReportedById correctedById
StockReceiptCorrection|correctedById
StockReceiptItem|batchId
Subscription|moduleSlug cancelledById createdById
SubscriptionTransaction|bookingId performedById
Task|publicId labels
TaskAssignee|assignedById
TaskBoard|slug name description
TaskCategory|slug name description color defaultBoardId defaultResponsibleUserId keywords
TaskColumn|name color
TaskComment|inReplyToCommentId
TaskSubscription|boardId categoryId eventKinds
User|source mergedIntoUserId
WriteOff|batchId performedById
\.

CREATE TEMP VIEW text_columns AS
SELECT c.table_name::text AS tbl, c.column_name::text AS col, c.data_type::text AS typ
FROM information_schema.columns c
JOIN information_schema.tables t USING (table_schema, table_name)
WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
  AND c.table_name <> '_prisma_migrations'
  AND c.data_type IN ('text', 'character varying', 'character', 'json', 'jsonb', 'ARRAY', 'bytea', 'xml', 'inet');

-- Полнота списков.
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(format('%s.%s', tbl, col), ', ' ORDER BY tbl, col) INTO missing
  FROM text_columns tc
  WHERE NOT EXISTS (SELECT 1 FROM wipe w WHERE w.tbl = tc.tbl)
    AND NOT EXISTS (SELECT 1 FROM mask m WHERE m.tbl = tc.tbl AND m.col = tc.col)
    AND NOT EXISTS (SELECT 1 FROM keep_raw k WHERE k.tbl = tc.tbl AND tc.col = ANY (string_to_array(k.cols, ' ')))
    AND NOT EXISTS (
      SELECT 1 FROM information_schema.key_column_usage u
      JOIN information_schema.table_constraints c USING (constraint_schema, constraint_name)
      WHERE u.table_schema = 'public' AND u.table_name = tc.tbl AND u.column_name = tc.col
        AND c.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY'));
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Колонки не отнесены ни к маскам, ни к проверенным (sanitize-dump.sql): %', missing;
  END IF;
END $$;

-- JSON: сохраняем форму и цифры, строки — только по списку ключей либо если это
-- число, дата, время или внутренний id. Ключи с секретами и адресатами удаляются:
-- с ними staging писал бы в настоящие чаты.
CREATE FUNCTION pg_temp.redact(j jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s text;
BEGIN
  CASE jsonb_typeof(j)
    WHEN 'object' THEN
      RETURN (SELECT coalesce(jsonb_object_agg(e.key,
          CASE WHEN jsonb_typeof(e.value) = 'string' AND e.key = ANY (ARRAY[
              'skuId', 'skuName', 'menuItemId', 'moduleSlug', 'paymentPurpose', 'paymentMethod',
              'noShowReason', 'category', 'currency', 'timezone', 'publicPhone'])
            THEN e.value ELSE pg_temp.redact(e.value) END), '{}'::jsonb)
        FROM jsonb_each(j) e
        WHERE e.key !~* 'telegram|token|secret|password|chat|recipient|email|phone|contact|comment|name$'
          OR e.key IN ('skuName', 'publicPhone'));
    WHEN 'array' THEN
      RETURN (SELECT coalesce(jsonb_agg(pg_temp.redact(e.value)), '[]'::jsonb) FROM jsonb_array_elements(j) e);
    WHEN 'string' THEN
      s := j #>> '{}';
      IF s ~ '^-?\d{1,7}([.,]\d+)?$' OR s ~ '^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$'
         OR s ~ '^\d{2}:\d{2}$' OR s ~ '^c[a-z0-9]{24}$' THEN RETURN j; END IF;
      RETURN '"[redacted]"'::jsonb;
    WHEN 'number' THEN
      RETURN CASE WHEN abs((j #>> '{}')::numeric) < 100000000 THEN j ELSE '0'::jsonb END;
    ELSE RETURN j;
  END CASE;
END $$;

-- Опознаваемые кусочки текста: e-mail, телефон (последние 10 цифр), «Имя Фамилия»,
-- длинные числа (id в мессенджерах) и длинные строки без пробелов (токены, хеши).
CREATE FUNCTION pg_temp.contacts(t text) RETURNS TABLE (kind text, val text) LANGUAGE sql IMMUTABLE AS $$
  SELECT 'email', m[1] FROM regexp_matches(lower(t), '([a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)', 'g') m
  UNION ALL
  SELECT 'phone', concat(m[1], m[2], m[3], m[4]) FROM regexp_matches(t,
    '(?:^|\D)(?:\+?[78][\s(-]*)?(\d{3})[\s)-]*(\d{3})[\s-]*(\d{2})[\s-]*(\d{2})(?!\d)', 'g') m
$$;
CREATE FUNCTION pg_temp.ids(t text) RETURNS TABLE (kind text, val text) LANGUAGE sql IMMUTABLE AS $$
  SELECT 'id', m[1] FROM regexp_matches(t, '(?:^|\D)(\d{7,15})(?!\d)', 'g') m
  UNION ALL
  SELECT 'secret', m[1] FROM regexp_matches(t, '([A-Za-z0-9+/_.$-]{24,})', 'g') m
$$;
-- Буквы перечислены явно, а регистр не приводится: [:alpha:] и lower() не знают
-- кириллицы, если временная база создана с локалью C.
CREATE FUNCTION pg_temp.fullnames(t text) RETURNS TABLE (kind text, val text) LANGUAGE sql IMMUTABLE AS $$
  SELECT 'name', prev || ' ' || word FROM (
    SELECT word, lag(word) OVER (ORDER BY n) AS prev
    FROM regexp_split_to_table(t, '[^A-Za-zА-Яа-яЁё]+') WITH ORDINALITY AS w(word, n) WHERE word <> ''
  ) p WHERE length(prev) >= 3 AND length(word) >= 3
$$;

-- 4. Запоминаем исходные значения — по ним проверим результат.
CREATE TEMP TABLE original (kind text, val text);
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tc.tbl, tc.col, m.tbl IS NOT NULL AS masked FROM text_columns tc
           LEFT JOIN mask m USING (tbl, col)
           WHERE m.tbl IS NOT NULL OR tc.tbl IN (SELECT tbl FROM wipe) LOOP
    EXECUTE format('INSERT INTO original SELECT DISTINCT f.* FROM public.%I s, pg_temp.contacts(s.%I::text) f WHERE s.%2$I IS NOT NULL', r.tbl, r.col);
    -- Имена — из колонок имён, id и токены — из колонок, где лежат именно они.
    IF r.masked AND r.col ~* '(contact|client|user|opened|closed|handed|performed|manager).*(name|to)$|^name$' AND r.tbl NOT IN ('Expense', 'RecurringExpense', 'Supplier') THEN
      EXECUTE format('INSERT INTO original SELECT DISTINCT f.* FROM public.%I s, pg_temp.fullnames(s.%I::text) f WHERE s.%2$I IS NOT NULL', r.tbl, r.col);
    END IF;
    IF r.col ~* 'telegramid|vkid|chatid|avitouserid|provideraccountid|token|secret|hash|address|endpoint|^inn$|calendarid|config' THEN
      EXECUTE format('INSERT INTO original SELECT DISTINCT f.* FROM public.%I s, pg_temp.ids(s.%I::text) f WHERE s.%2$I IS NOT NULL', r.tbl, r.col);
    END IF;
  END LOOP;
  -- Публичные контакты парка — не персональные данные, даже если ими же
  -- подписан чей-то аккаунт.
  DELETE FROM original o USING (
    SELECT f.* FROM public."Park" p, pg_temp.contacts(p::text) f
    UNION SELECT f.* FROM public."OfferVersion" v, pg_temp.contacts(v.body) f
    UNION SELECT f.* FROM public."Module" m, pg_temp.contacts(m.config->>'publicPhone') f
  ) pub WHERE pub.kind = o.kind AND pub.val = o.val;
  -- Собственные заглушки: уже обезличенный дамп можно прогнать ещё раз.
  DELETE FROM original WHERE val LIKE '%@dev.local' OR val LIKE '%@example.com'
    OR val = '9000000000' OR val ~ '^(Dev|Client|Contact|User) ';
END $$;

-- 5. Маскировка. TRUNCATE без CASCADE: если на журнал сошлётся живая таблица,
-- скрипт упадёт, а не сотрёт её молча.
DO $$
DECLARE r record; list text;
BEGIN
  SELECT string_agg(format('public.%I', w.tbl), ', ') INTO list FROM wipe w
  WHERE to_regclass(format('public.%I', w.tbl)) IS NOT NULL;
  EXECUTE 'TRUNCATE TABLE ' || list;
  FOR r IN SELECT m.tbl, string_agg(format('%I = %s', m.col, m.expr), ', ') AS sets
           FROM mask m JOIN text_columns tc USING (tbl, col) GROUP BY m.tbl LOOP
    EXECUTE format('UPDATE public.%I SET %s', r.tbl, r.sets);
  END LOOP;
  -- Дата рождения лежит не в текстовой колонке.
  UPDATE public."User" SET birthday = NULL WHERE birthday IS NOT NULL;
END $$;

-- 6. Ни одно исходное значение не должно остаться ни в одной колонке.
CREATE INDEX ON original (val, kind);
ANALYZE original;
DO $$
DECLARE r record; n bigint; found text := '';
BEGIN
  FOR r IN SELECT tbl, col FROM text_columns WHERE tbl NOT IN (SELECT tbl FROM wipe) LOOP
    EXECUTE format('SELECT count(*) FROM public.%I s WHERE s.%I IS NOT NULL AND EXISTS (
        SELECT 1 FROM (SELECT * FROM pg_temp.contacts(s.%2$I::text) UNION ALL SELECT * FROM pg_temp.ids(s.%2$I::text)
                       UNION ALL SELECT * FROM pg_temp.fullnames(s.%2$I::text)) f
        JOIN original o ON o.val = f.val AND o.kind = f.kind)', r.tbl, r.col) INTO n;
    IF n > 0 THEN found := found || format(' %s.%s (строк: %s)', r.tbl, r.col, n); END IF;
  END LOOP;
  IF found <> '' THEN
    RAISE EXCEPTION 'После маскировки остались исходные персональные данные:%', found;
  END IF;
END $$;

\echo 'verified: no original contacts, names, ids or tokens left'
