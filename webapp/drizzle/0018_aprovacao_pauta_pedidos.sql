CREATE TABLE "approval_guests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_guests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"role" text NOT NULL,
	"receives_email" boolean DEFAULT true NOT NULL,
	"created_by" bigint,
	"removed_by" bigint,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_guests_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "approval_guests_role_check" CHECK ("approval_guests"."role" in ('decider', 'reviewer', 'follower'))
);
--> statement-breakpoint
CREATE TABLE "content_ideas" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "content_ideas_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"month" text NOT NULL,
	"planned_date" text,
	"title" text NOT NULL,
	"objective" text,
	"format" text,
	"notes" text,
	"involves_patient" boolean DEFAULT false NOT NULL,
	"mentions_price" boolean DEFAULT false NOT NULL,
	"campaign_id" bigint,
	"brief_id" bigint,
	"position" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"sent_at" timestamp with time zone,
	"due_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"sent_by" bigint,
	"decided_version" integer,
	"decided_by" bigint,
	"decided_by_name" text,
	"decided_via" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "content_ideas_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "content_ideas_format_check" CHECK ("content_ideas"."format" in ('feed_image', 'feed_video', 'carousel', 'reel', 'story')),
	CONSTRAINT "content_ideas_status_check" CHECK ("content_ideas"."status" in ('draft', 'awaiting_client', 'approved', 'changes_requested', 'rejected', 'canceled')),
	CONSTRAINT "content_ideas_decided_via_check" CHECK ("content_ideas"."decided_via" in ('portal', 'magic_link', 'email')),
	CONSTRAINT "content_ideas_month_format_check" CHECK ("content_ideas"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "content_ideas_planned_date_format_check" CHECK ("content_ideas"."planned_date" is null or ("content_ideas"."planned_date" ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' and left("content_ideas"."planned_date", 7) = "content_ideas"."month")),
	CONSTRAINT "content_ideas_decision_coherence_check" CHECK (("content_ideas"."status" in ('approved', 'changes_requested', 'rejected')) = ("content_ideas"."decided_at" is not null and "content_ideas"."decided_version" is not null)),
	CONSTRAINT "content_ideas_sent_check" CHECK ("content_ideas"."status" <> 'awaiting_client' or ("content_ideas"."sent_at" is not null and "content_ideas"."due_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "material_request_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "material_request_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"request_id" bigint NOT NULL,
	"position" smallint DEFAULT 0 NOT NULL,
	"label" text NOT NULL,
	"hint" text,
	"kind" text NOT NULL,
	"required" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"response_text" text,
	"client_note" text,
	"agency_note" text,
	"marked_by" bigint,
	"reviewed_by" bigint,
	"marked_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_request_items_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "material_request_items_kind_check" CHECK ("material_request_items"."kind" in ('media', 'text')),
	CONSTRAINT "material_request_items_status_check" CHECK ("material_request_items"."status" in ('pending', 'sent', 'unavailable', 'accepted', 'dismissed')),
	CONSTRAINT "material_request_items_text_check" CHECK ("material_request_items"."response_text" is null or "material_request_items"."kind" = 'text')
);
--> statement-breakpoint
CREATE TABLE "material_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "material_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"title" text NOT NULL,
	"message" text,
	"due_on" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"content_idea_id" bigint,
	"folder_id" bigint,
	"reminder_stage" smallint DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"canceled_at" timestamp with time zone,
	"sent_by" bigint,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_requests_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "material_requests_status_check" CHECK ("material_requests"."status" in ('draft', 'open', 'completed', 'canceled')),
	CONSTRAINT "material_requests_due_on_format_check" CHECK ("material_requests"."due_on" is null or "material_requests"."due_on" ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'),
	CONSTRAINT "material_requests_status_coherence_check" CHECK (("material_requests"."status" <> 'open' or "material_requests"."sent_at" is not null) and ("material_requests"."status" <> 'completed' or "material_requests"."completed_at" is not null) and ("material_requests"."status" <> 'canceled' or "material_requests"."canceled_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "comments" DROP CONSTRAINT "comments_commentable_type_check";--> statement-breakpoint
ALTER TABLE "approval_links" ADD COLUMN "access" text DEFAULT 'decide' NOT NULL;--> statement-breakpoint
ALTER TABLE "client_settings" ADD COLUMN "content_plan_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "material_request_item_id" bigint;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "content_idea_id" bigint;--> statement-breakpoint
ALTER TABLE "approval_guests" ADD CONSTRAINT "approval_guests_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_guests" ADD CONSTRAINT "approval_guests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_guests" ADD CONSTRAINT "approval_guests_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_brief_id_briefs_id_fk" FOREIGN KEY ("brief_id") REFERENCES "public"."briefs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_request_items" ADD CONSTRAINT "material_request_items_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_request_items" ADD CONSTRAINT "material_request_items_request_id_material_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."material_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_request_items" ADD CONSTRAINT "material_request_items_marked_by_users_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_request_items" ADD CONSTRAINT "material_request_items_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_requests" ADD CONSTRAINT "material_requests_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_requests" ADD CONSTRAINT "material_requests_content_idea_id_content_ideas_id_fk" FOREIGN KEY ("content_idea_id") REFERENCES "public"."content_ideas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_requests" ADD CONSTRAINT "material_requests_folder_id_media_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."media_folders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_requests" ADD CONSTRAINT "material_requests_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_requests" ADD CONSTRAINT "material_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_guests_client_email_active_unique" ON "approval_guests" USING btree ("client_id",lower("email")) WHERE "approval_guests"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "approval_guests_email_lower_index" ON "approval_guests" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "approval_guests_client_id_index" ON "approval_guests" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "approval_guests_created_by_index" ON "approval_guests" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "approval_guests_removed_by_index" ON "approval_guests" USING btree ("removed_by");--> statement-breakpoint
CREATE INDEX "content_ideas_client_id_month_position_index" ON "content_ideas" USING btree ("client_id","month","position");--> statement-breakpoint
CREATE INDEX "content_ideas_status_due_at_index" ON "content_ideas" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "content_ideas_campaign_id_index" ON "content_ideas" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "content_ideas_brief_id_index" ON "content_ideas" USING btree ("brief_id");--> statement-breakpoint
CREATE INDEX "content_ideas_sent_by_index" ON "content_ideas" USING btree ("sent_by");--> statement-breakpoint
CREATE INDEX "content_ideas_decided_by_index" ON "content_ideas" USING btree ("decided_by");--> statement-breakpoint
CREATE INDEX "content_ideas_created_by_index" ON "content_ideas" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "material_request_items_request_id_position_index" ON "material_request_items" USING btree ("request_id","position");--> statement-breakpoint
CREATE INDEX "material_request_items_client_id_index" ON "material_request_items" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "material_request_items_marked_by_index" ON "material_request_items" USING btree ("marked_by");--> statement-breakpoint
CREATE INDEX "material_request_items_reviewed_by_index" ON "material_request_items" USING btree ("reviewed_by");--> statement-breakpoint
CREATE INDEX "material_requests_client_id_status_index" ON "material_requests" USING btree ("client_id","status");--> statement-breakpoint
CREATE INDEX "material_requests_status_due_on_index" ON "material_requests" USING btree ("status","due_on");--> statement-breakpoint
CREATE INDEX "material_requests_content_idea_id_index" ON "material_requests" USING btree ("content_idea_id");--> statement-breakpoint
CREATE INDEX "material_requests_folder_id_index" ON "material_requests" USING btree ("folder_id");--> statement-breakpoint
CREATE INDEX "material_requests_sent_by_index" ON "material_requests" USING btree ("sent_by");--> statement-breakpoint
CREATE INDEX "material_requests_created_by_index" ON "material_requests" USING btree ("created_by");--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_material_request_item_id_material_request_items_id_fk" FOREIGN KEY ("material_request_item_id") REFERENCES "public"."material_request_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_content_idea_id_content_ideas_id_fk" FOREIGN KEY ("content_idea_id") REFERENCES "public"."content_ideas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_assets_material_request_item_id_index" ON "media_assets" USING btree ("material_request_item_id");--> statement-breakpoint
CREATE INDEX "posts_content_idea_id_index" ON "posts" USING btree ("content_idea_id");--> statement-breakpoint
ALTER TABLE "approval_links" ADD CONSTRAINT "approval_links_access_check" CHECK ("approval_links"."access" in ('decide', 'comment', 'view'));--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_commentable_type_check" CHECK ("comments"."commentable_type" in ('post', 'brief', 'content_idea'));