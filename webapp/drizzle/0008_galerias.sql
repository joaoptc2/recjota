CREATE TABLE "galleries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "galleries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"title" text NOT NULL,
	"message" text,
	"session_date" date,
	"mode" text DEFAULT 'selection' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"status_before_close" text,
	"media_folder_id" bigint,
	"included_count" integer,
	"allow_extras" boolean DEFAULT true NOT NULL,
	"extra_price_cents" bigint,
	"selection_due_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"deadline_rule" text DEFAULT 'keep_open' NOT NULL,
	"contains_patients" boolean DEFAULT false NOT NULL,
	"pin_encrypted" text,
	"pin_version" integer DEFAULT 0 NOT NULL,
	"pin_changed_at" timestamp with time zone,
	"watermark" jsonb NOT NULL,
	"watermark_hash" text NOT NULL,
	"watermark_on_grid" boolean DEFAULT false NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"selection_version" integer DEFAULT 0 NOT NULL,
	"release_version" integer DEFAULT 0 NOT NULL,
	"deadline_reminder_stage" smallint DEFAULT 0 NOT NULL,
	"expiry_notice_stage" smallint DEFAULT 0 NOT NULL,
	"deadline_handled_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone,
	"closed_reason" text,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "galleries_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "galleries_mode_check" CHECK ("galleries"."mode" in ('selection', 'delivery')),
	CONSTRAINT "galleries_status_check" CHECK ("galleries"."status" in ('draft', 'open', 'submitted', 'delivered', 'closed')),
	CONSTRAINT "galleries_status_before_close_check" CHECK ("galleries"."status_before_close" in ('draft', 'open', 'submitted', 'delivered', 'closed')),
	CONSTRAINT "galleries_deadline_rule_check" CHECK ("galleries"."deadline_rule" in ('keep_open', 'lock')),
	CONSTRAINT "galleries_closed_reason_check" CHECK ("galleries"."closed_reason" in ('agency', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "gallery_comments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "gallery_comments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"gallery_id" bigint NOT NULL,
	"item_id" bigint NOT NULL,
	"reviewer_id" bigint,
	"user_id" bigint,
	"author_name" text NOT NULL,
	"shortcut" text,
	"body" text,
	"round" integer DEFAULT 1 NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_comments_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "gallery_comments_shortcut_check" CHECK ("gallery_comments"."shortcut" in ('lighten', 'retouch_skin', 'crop', 'straighten', 'swap'))
);
--> statement-breakpoint
CREATE TABLE "gallery_downloads" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "gallery_downloads_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"gallery_id" bigint NOT NULL,
	"release_version" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"item_count" integer NOT NULL,
	"estimated_bytes" bigint NOT NULL,
	"size_bytes" bigint,
	"path" text,
	"error_message" text,
	"requested_by_reviewer_id" bigint,
	"requested_by_user_id" bigint,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_downloads_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "gallery_downloads_status_check" CHECK ("gallery_downloads"."status" in ('pending', 'ready', 'failed', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "gallery_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "gallery_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"gallery_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"reviewer_id" bigint,
	"user_id" bigint,
	"item_id" bigint,
	"ip" text,
	"user_agent" text,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_events_kind_check" CHECK ("gallery_events"."kind" in ('opened', 'pin_failed', 'link_locked', 'link_issued', 'link_revoked', 'published', 'submitted', 'reopened', 'selection_registered', 'released', 'extras_paid', 'downloaded_item', 'zip_requested', 'zip_downloaded', 'closed', 'reactivated', 'reminder_sent', 'deadline_passed'))
);
--> statement-breakpoint
CREATE TABLE "gallery_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "gallery_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"gallery_id" bigint NOT NULL,
	"media_asset_id" bigint NOT NULL,
	"final_media_asset_id" bigint,
	"external_final_url" text,
	"kind" text DEFAULT 'photo' NOT NULL,
	"original_filename" text NOT NULL,
	"filename_stem" text NOT NULL,
	"position" integer NOT NULL,
	"highlighted" boolean DEFAULT false NOT NULL,
	"proof_status" text DEFAULT 'pending' NOT NULL,
	"proof_watermark_hash" text,
	"proof_path" text,
	"grid_path" text,
	"proof_width" integer,
	"proof_height" integer,
	"released_at" timestamp with time zone,
	"released_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_items_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "gallery_items_kind_check" CHECK ("gallery_items"."kind" in ('photo', 'video')),
	CONSTRAINT "gallery_items_proof_status_check" CHECK ("gallery_items"."proof_status" in ('pending', 'ready', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "gallery_reviewers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "gallery_reviewers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"gallery_id" bigint NOT NULL,
	"user_id" bigint,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"role" text NOT NULL,
	"token_hash" text,
	"token_encrypted" text,
	"link_version" integer DEFAULT 0 NOT NULL,
	"token_issued_at" timestamp with time zone,
	"link_revoked_at" timestamp with time zone,
	"link_revoked_by" bigint,
	"pin_failures" integer DEFAULT 0 NOT NULL,
	"locked_at" timestamp with time zone,
	"first_opened_at" timestamp with time zone,
	"last_opened_at" timestamp with time zone,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_reviewers_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "gallery_reviewers_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "gallery_reviewers_role_check" CHECK ("gallery_reviewers"."role" in ('decider', 'reviewer'))
);
--> statement-breakpoint
CREATE TABLE "gallery_selection_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "gallery_selection_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"gallery_id" bigint NOT NULL,
	"item_id" bigint NOT NULL,
	"added_by_reviewer_id" bigint,
	"added_by_user_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gallery_submissions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "gallery_submissions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"gallery_id" bigint NOT NULL,
	"round" integer NOT NULL,
	"channel" text NOT NULL,
	"reviewer_id" bigint,
	"user_id" bigint,
	"submitted_by_name" text NOT NULL,
	"submitted_by_email" text,
	"reason" text,
	"ip" text,
	"user_agent" text,
	"item_count" integer NOT NULL,
	"extra_count" integer DEFAULT 0 NOT NULL,
	"included_count_snapshot" integer,
	"extra_unit_price_cents" bigint,
	"extra_total_cents" bigint DEFAULT 0 NOT NULL,
	"extras_acknowledged_at" timestamp with time zone,
	"items" jsonb NOT NULL,
	"snapshot_sha256" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"reopened_at" timestamp with time zone,
	"reopened_by" bigint,
	"reopen_reason" text,
	"extras_paid_at" timestamp with time zone,
	"extras_paid_by" bigint,
	"extras_paid_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_submissions_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "gallery_submissions_channel_check" CHECK ("gallery_submissions"."channel" in ('link', 'portal', 'agency'))
);
--> statement-breakpoint
CREATE TABLE "gallery_suggestions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "gallery_suggestions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"gallery_id" bigint NOT NULL,
	"item_id" bigint NOT NULL,
	"reviewer_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_media_folder_id_media_folders_id_fk" FOREIGN KEY ("media_folder_id") REFERENCES "public"."media_folders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_comments" ADD CONSTRAINT "gallery_comments_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_comments" ADD CONSTRAINT "gallery_comments_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_comments" ADD CONSTRAINT "gallery_comments_item_id_gallery_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."gallery_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_comments" ADD CONSTRAINT "gallery_comments_reviewer_id_gallery_reviewers_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."gallery_reviewers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_comments" ADD CONSTRAINT "gallery_comments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_comments" ADD CONSTRAINT "gallery_comments_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_downloads" ADD CONSTRAINT "gallery_downloads_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_downloads" ADD CONSTRAINT "gallery_downloads_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_downloads" ADD CONSTRAINT "gallery_downloads_requested_by_reviewer_id_gallery_reviewers_id_fk" FOREIGN KEY ("requested_by_reviewer_id") REFERENCES "public"."gallery_reviewers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_downloads" ADD CONSTRAINT "gallery_downloads_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_events" ADD CONSTRAINT "gallery_events_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_events" ADD CONSTRAINT "gallery_events_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_events" ADD CONSTRAINT "gallery_events_reviewer_id_gallery_reviewers_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."gallery_reviewers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_events" ADD CONSTRAINT "gallery_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_events" ADD CONSTRAINT "gallery_events_item_id_gallery_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."gallery_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_items" ADD CONSTRAINT "gallery_items_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_items" ADD CONSTRAINT "gallery_items_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_items" ADD CONSTRAINT "gallery_items_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_items" ADD CONSTRAINT "gallery_items_final_media_asset_id_media_assets_id_fk" FOREIGN KEY ("final_media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_items" ADD CONSTRAINT "gallery_items_released_by_users_id_fk" FOREIGN KEY ("released_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_reviewers" ADD CONSTRAINT "gallery_reviewers_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_reviewers" ADD CONSTRAINT "gallery_reviewers_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_reviewers" ADD CONSTRAINT "gallery_reviewers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_reviewers" ADD CONSTRAINT "gallery_reviewers_link_revoked_by_users_id_fk" FOREIGN KEY ("link_revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_reviewers" ADD CONSTRAINT "gallery_reviewers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_selection_items" ADD CONSTRAINT "gallery_selection_items_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_selection_items" ADD CONSTRAINT "gallery_selection_items_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_selection_items" ADD CONSTRAINT "gallery_selection_items_item_id_gallery_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."gallery_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_selection_items" ADD CONSTRAINT "gallery_selection_items_added_by_reviewer_id_gallery_reviewers_id_fk" FOREIGN KEY ("added_by_reviewer_id") REFERENCES "public"."gallery_reviewers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_selection_items" ADD CONSTRAINT "gallery_selection_items_added_by_user_id_users_id_fk" FOREIGN KEY ("added_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_submissions" ADD CONSTRAINT "gallery_submissions_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_submissions" ADD CONSTRAINT "gallery_submissions_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_submissions" ADD CONSTRAINT "gallery_submissions_reviewer_id_gallery_reviewers_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."gallery_reviewers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_submissions" ADD CONSTRAINT "gallery_submissions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_submissions" ADD CONSTRAINT "gallery_submissions_reopened_by_users_id_fk" FOREIGN KEY ("reopened_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_submissions" ADD CONSTRAINT "gallery_submissions_extras_paid_by_users_id_fk" FOREIGN KEY ("extras_paid_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_suggestions" ADD CONSTRAINT "gallery_suggestions_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_suggestions" ADD CONSTRAINT "gallery_suggestions_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_suggestions" ADD CONSTRAINT "gallery_suggestions_item_id_gallery_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."gallery_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_suggestions" ADD CONSTRAINT "gallery_suggestions_reviewer_id_gallery_reviewers_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."gallery_reviewers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "galleries_client_id_status_index" ON "galleries" USING btree ("client_id","status");--> statement-breakpoint
CREATE INDEX "galleries_status_selection_due_at_index" ON "galleries" USING btree ("status","selection_due_at");--> statement-breakpoint
CREATE INDEX "galleries_status_expires_at_index" ON "galleries" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "galleries_status_closed_at_index" ON "galleries" USING btree ("status","closed_at");--> statement-breakpoint
CREATE INDEX "galleries_media_folder_id_index" ON "galleries" USING btree ("media_folder_id");--> statement-breakpoint
CREATE INDEX "galleries_created_by_index" ON "galleries" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "gallery_comments_item_id_created_at_index" ON "gallery_comments" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "gallery_comments_gallery_id_resolved_at_index" ON "gallery_comments" USING btree ("gallery_id","resolved_at");--> statement-breakpoint
CREATE INDEX "gallery_comments_client_id_index" ON "gallery_comments" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_comments_reviewer_id_index" ON "gallery_comments" USING btree ("reviewer_id");--> statement-breakpoint
CREATE INDEX "gallery_comments_user_id_index" ON "gallery_comments" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "gallery_comments_resolved_by_index" ON "gallery_comments" USING btree ("resolved_by");--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_downloads_gallery_id_release_version_active_unique" ON "gallery_downloads" USING btree ("gallery_id","release_version") WHERE status in ('pending', 'ready');--> statement-breakpoint
CREATE INDEX "gallery_downloads_gallery_id_index" ON "gallery_downloads" USING btree ("gallery_id");--> statement-breakpoint
CREATE INDEX "gallery_downloads_status_expires_at_index" ON "gallery_downloads" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "gallery_downloads_client_id_index" ON "gallery_downloads" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_downloads_requested_by_reviewer_id_index" ON "gallery_downloads" USING btree ("requested_by_reviewer_id");--> statement-breakpoint
CREATE INDEX "gallery_downloads_requested_by_user_id_index" ON "gallery_downloads" USING btree ("requested_by_user_id");--> statement-breakpoint
CREATE INDEX "gallery_events_gallery_id_created_at_index" ON "gallery_events" USING btree ("gallery_id","created_at");--> statement-breakpoint
CREATE INDEX "gallery_events_created_at_index" ON "gallery_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "gallery_events_client_id_index" ON "gallery_events" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_events_reviewer_id_index" ON "gallery_events" USING btree ("reviewer_id");--> statement-breakpoint
CREATE INDEX "gallery_events_user_id_index" ON "gallery_events" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "gallery_events_item_id_index" ON "gallery_events" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_items_gallery_id_media_asset_id_unique" ON "gallery_items" USING btree ("gallery_id","media_asset_id");--> statement-breakpoint
CREATE INDEX "gallery_items_gallery_id_position_index" ON "gallery_items" USING btree ("gallery_id","position");--> statement-breakpoint
CREATE INDEX "gallery_items_gallery_id_filename_stem_index" ON "gallery_items" USING btree ("gallery_id","filename_stem");--> statement-breakpoint
CREATE INDEX "gallery_items_client_id_index" ON "gallery_items" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_items_media_asset_id_index" ON "gallery_items" USING btree ("media_asset_id");--> statement-breakpoint
CREATE INDEX "gallery_items_final_media_asset_id_index" ON "gallery_items" USING btree ("final_media_asset_id");--> statement-breakpoint
CREATE INDEX "gallery_items_released_by_index" ON "gallery_items" USING btree ("released_by");--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_reviewers_gallery_id_user_id_unique" ON "gallery_reviewers" USING btree ("gallery_id","user_id") WHERE user_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_reviewers_gallery_id_email_active_unique" ON "gallery_reviewers" USING btree ("gallery_id",lower("email")) WHERE email is not null and link_revoked_at is null;--> statement-breakpoint
CREATE INDEX "gallery_reviewers_gallery_id_role_index" ON "gallery_reviewers" USING btree ("gallery_id","role");--> statement-breakpoint
CREATE INDEX "gallery_reviewers_email_lower_index" ON "gallery_reviewers" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "gallery_reviewers_client_id_index" ON "gallery_reviewers" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_reviewers_user_id_index" ON "gallery_reviewers" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "gallery_reviewers_link_revoked_by_index" ON "gallery_reviewers" USING btree ("link_revoked_by");--> statement-breakpoint
CREATE INDEX "gallery_reviewers_created_by_index" ON "gallery_reviewers" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_selection_items_gallery_id_item_id_unique" ON "gallery_selection_items" USING btree ("gallery_id","item_id");--> statement-breakpoint
CREATE INDEX "gallery_selection_items_client_id_index" ON "gallery_selection_items" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_selection_items_item_id_index" ON "gallery_selection_items" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "gallery_selection_items_added_by_reviewer_id_index" ON "gallery_selection_items" USING btree ("added_by_reviewer_id");--> statement-breakpoint
CREATE INDEX "gallery_selection_items_added_by_user_id_index" ON "gallery_selection_items" USING btree ("added_by_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_submissions_gallery_id_round_unique" ON "gallery_submissions" USING btree ("gallery_id","round");--> statement-breakpoint
CREATE INDEX "gallery_submissions_client_id_index" ON "gallery_submissions" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_submissions_reviewer_id_index" ON "gallery_submissions" USING btree ("reviewer_id");--> statement-breakpoint
CREATE INDEX "gallery_submissions_user_id_index" ON "gallery_submissions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "gallery_submissions_reopened_by_index" ON "gallery_submissions" USING btree ("reopened_by");--> statement-breakpoint
CREATE INDEX "gallery_submissions_extras_paid_by_index" ON "gallery_submissions" USING btree ("extras_paid_by");--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_suggestions_reviewer_id_item_id_unique" ON "gallery_suggestions" USING btree ("reviewer_id","item_id");--> statement-breakpoint
CREATE INDEX "gallery_suggestions_gallery_id_item_id_index" ON "gallery_suggestions" USING btree ("gallery_id","item_id");--> statement-breakpoint
CREATE INDEX "gallery_suggestions_client_id_index" ON "gallery_suggestions" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_suggestions_item_id_index" ON "gallery_suggestions" USING btree ("item_id");--> statement-breakpoint
-- SQL escrito à mão (ESPEC-FASES-2-4, Parte 0, regra 2; o snapshot do drizzle não registra
-- trigger). Comprovante imutável da escolha da galeria (F.3.2, F.8.7): fora de reopened_*,
-- extras_paid_* e updated_at, nada muda depois de gravado. As chaves estrangeiras que o banco
-- anula sozinho (reviewer_id e user_id, `on delete set null`) podem virar nulas, nunca outro
-- valor. A comparação é pela linha inteira menos essas colunas: coluna nova num ALTER futuro
-- nasce imutável. Violação é bug (500 com log): todo caso de uso recusa antes, com 409.
CREATE FUNCTION "gallery_submissions_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  mutable text[] := ARRAY[
    'reviewer_id', 'user_id',
    'reopened_at', 'reopened_by', 'reopen_reason',
    'extras_paid_at', 'extras_paid_by', 'extras_paid_note',
    'updated_at'
  ];
BEGIN
  IF (NEW.reviewer_id IS DISTINCT FROM OLD.reviewer_id AND NEW.reviewer_id IS NOT NULL)
    OR (NEW.user_id IS DISTINCT FROM OLD.user_id AND NEW.user_id IS NOT NULL)
    OR (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable)
  THEN
    RAISE EXCEPTION 'gallery_submissions é um comprovante imutável: só reopened_*, extras_paid_* e updated_at podem mudar.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "gallery_submissions_immutable" BEFORE UPDATE ON "gallery_submissions" FOR EACH ROW EXECUTE FUNCTION "gallery_submissions_immutable"();
