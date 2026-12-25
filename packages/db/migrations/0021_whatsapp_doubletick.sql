ALTER TABLE "wa_conversations" ADD COLUMN "channel" text DEFAULT 'salesiq' NOT NULL;--> statement-breakpoint
ALTER TABLE "wa_messages" ADD COLUMN "delivery" text;--> statement-breakpoint
ALTER TABLE "wa_messages" ADD COLUMN "error_code" text;--> statement-breakpoint
ALTER TABLE "wa_sends" ADD COLUMN "kind" text DEFAULT 'text' NOT NULL;--> statement-breakpoint
ALTER TABLE "wa_sends" ADD COLUMN "template_name" text;--> statement-breakpoint
CREATE INDEX "wa_conversations_channel_idx" ON "wa_conversations" USING btree ("channel");