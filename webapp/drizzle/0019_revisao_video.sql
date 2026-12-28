ALTER TABLE "approvals" ADD COLUMN "round_excluded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "round_excluded_by" bigint;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "round_excluded_reason" text;--> statement-breakpoint
ALTER TABLE "client_settings" ADD COLUMN "revision_rounds_limit" smallint;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "ulid" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "media_asset_id" bigint;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "timecode_ms" integer;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_round_excluded_by_users_id_fk" FOREIGN KEY ("round_excluded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approvals_round_excluded_by_index" ON "approvals" USING btree ("round_excluded_by");--> statement-breakpoint
CREATE UNIQUE INDEX "comments_ulid_unique" ON "comments" USING btree ("ulid") WHERE "comments"."ulid" is not null;--> statement-breakpoint
CREATE INDEX "comments_media_asset_id_index" ON "comments" USING btree ("media_asset_id");--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_round_excluded_check" CHECK (("approvals"."round_excluded_at" is null) = ("approvals"."round_excluded_reason" is null) and ("approvals"."round_excluded_at" is null or "approvals"."status" in ('changes_requested', 'rejected')));--> statement-breakpoint
ALTER TABLE "client_settings" ADD CONSTRAINT "client_settings_revision_rounds_range_check" CHECK ("client_settings"."revision_rounds_limit" is null or "client_settings"."revision_rounds_limit" between 0 and 20);--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_timecode_check" CHECK ("comments"."timecode_ms" is null or "comments"."timecode_ms" between 0 and 10800000);