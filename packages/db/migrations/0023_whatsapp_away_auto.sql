-- DoubleTick's away message ("Thank you for reaching out…", sent automatically outside working hours)
-- was stored as an agent's reply, so chats moved to Replied and the first-response time looked like a
-- few seconds. Mark it as automated (kind "auto"), as whatsapp/doubletickSync.ts now does for new ones:
-- the outgoing message DoubleTick follows within 10 seconds with its "Away message sent" note.
UPDATE "wa_messages" m SET "kind" = 'auto', "sender_name" = 'Automated'
WHERE m."conversation_id" LIKE 'dt-%'
  AND m."sender_type" = 'operator'
  AND m."kind" = 'text'
  AND m."sent_by_user_id" IS NULL
  AND EXISTS (
    SELECT 1 FROM "wa_messages" s
    WHERE s."conversation_id" = m."conversation_id"
      AND s."sender_type" = 'system'
      AND s."text" LIKE 'Away message sent%'
      AND s."time_ms" BETWEEN m."time_ms" AND m."time_ms" + 10000
  );
--> statement-breakpoint
-- Recompute the inbox fields of those chats, by the same rules as recompute() in whatsapp/sync.ts.
WITH affected AS (
  SELECT DISTINCT "conversation_id" AS id FROM "wa_messages"
  WHERE "conversation_id" LIKE 'dt-%' AND "kind" = 'auto' AND "sender_name" = 'Automated'
),
"real" AS (
  SELECT "conversation_id", "time_ms", "sent_at", "sender_type", "kind", "text" FROM "wa_messages"
  WHERE "conversation_id" IN (SELECT id FROM affected)
    AND "kind" IN ('text', 'file') AND "sender_type" IN ('visitor', 'operator', 'bot')
),
agg AS (
  SELECT "conversation_id",
    max("time_ms") FILTER (WHERE "sender_type" = 'visitor') AS lv,
    max("time_ms") FILTER (WHERE "sender_type" = 'operator') AS la,
    min("time_ms") FILTER (WHERE "sender_type" = 'visitor') AS fv
  FROM "real" GROUP BY "conversation_id"
),
lastm AS (
  SELECT DISTINCT ON ("conversation_id") "conversation_id", "sent_at", "text", "kind", "sender_type"
  FROM "real" ORDER BY "conversation_id", "time_ms" DESC
),
fa AS (
  SELECT r."conversation_id", min(r."time_ms") AS t FROM "real" r JOIN agg a USING ("conversation_id")
  WHERE r."sender_type" = 'operator' AND r."time_ms" >= a.fv GROUP BY r."conversation_id"
),
w AS (
  SELECT r."conversation_id", count(*)::int AS n FROM "real" r JOIN agg a USING ("conversation_id")
  WHERE r."sender_type" = 'visitor' AND r."time_ms" > coalesce(a.la, 0) GROUP BY r."conversation_id"
)
UPDATE "wa_conversations" c SET
  "last_message_at" = CASE WHEN l."conversation_id" IS NULL THEN c."last_message_at" ELSE l."sent_at" END,
  "last_message_text" = CASE WHEN l."conversation_id" IS NULL THEN c."last_message_text"
    WHEN l."kind" = 'file' THEN coalesce(nullif(l."text", ''), '📎 File') ELSE l."text" END,
  "last_message_from" = CASE WHEN l."conversation_id" IS NULL THEN c."last_message_from"
    WHEN l."sender_type" = 'visitor' THEN 'visitor' ELSE 'operator' END,
  "last_visitor_at" = to_timestamp(a.lv / 1000.0),
  "last_agent_at" = to_timestamp(a.la / 1000.0),
  "waiting_count" = coalesce(w.n, 0),
  "first_response_sec" = CASE WHEN fa.t IS NOT NULL THEN ((fa.t - a.fv) / 1000)::int END,
  "updated_at" = now()
FROM affected x
LEFT JOIN agg a ON a."conversation_id" = x.id
LEFT JOIN lastm l ON l."conversation_id" = x.id
LEFT JOIN fa ON fa."conversation_id" = x.id
LEFT JOIN w ON w."conversation_id" = x.id
WHERE c."id" = x.id;
