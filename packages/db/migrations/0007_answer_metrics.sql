ALTER TABLE "messages" ADD COLUMN "inference_geo" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "diagnostics" jsonb;