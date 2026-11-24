ALTER TABLE "users" ADD COLUMN "phone_verified_at" timestamp with time zone;--> statement-breakpoint
-- Numbers already on file were verified with a WhatsApp code when they were added.
UPDATE "users" SET "phone_verified_at" = coalesce("approved_at", "created_at") WHERE "whatsapp_phone" IS NOT NULL;--> statement-breakpoint
-- One WhatsApp number per person (NULLs are allowed many times).
CREATE UNIQUE INDEX IF NOT EXISTS "users_whatsapp_phone_unique" ON "users" ("whatsapp_phone");
