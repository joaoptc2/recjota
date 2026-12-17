CREATE TABLE "approval_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"token" text NOT NULL,
	"client_id" bigint NOT NULL,
	"post_id" bigint,
	"scope" text DEFAULT 'single_post' NOT NULL,
	"period_start" timestamp with time zone,
	"period_end" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"max_uses" integer DEFAULT 20 NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"recipient_email" text,
	"recipient_name" text,
	"bound_version" integer,
	"created_by" bigint,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_links_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "approval_links_token_unique" UNIQUE("token"),
	CONSTRAINT "approval_links_scope_check" CHECK ("approval_links"."scope" in ('single_post', 'batch', 'period'))
);
--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approvals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"post_id" bigint NOT NULL,
	"post_version" integer NOT NULL,
	"requested_by" bigint,
	"requested_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" bigint,
	"decided_by_name" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"decided_via" text,
	"reminded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approvals_status_check" CHECK ("approvals"."status" in ('not_required', 'pending', 'approved', 'rejected', 'changes_requested')),
	CONSTRAINT "approvals_decided_via_check" CHECK ("approvals"."decided_via" in ('portal', 'magic_link', 'email'))
);
--> statement-breakpoint
CREATE TABLE "activity_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "activity_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"log_name" text,
	"description" text NOT NULL,
	"subject_type" text,
	"subject_id" bigint,
	"event" text,
	"causer_type" text,
	"causer_id" bigint,
	"properties" jsonb,
	"batch_uuid" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "briefs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "briefs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"title" text NOT NULL,
	"body" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"submitted_by" bigint,
	"submitted_at" timestamp with time zone,
	"attachments" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "briefs_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "briefs_status_check" CHECK ("briefs"."status" in ('draft', 'submitted', 'in_progress', 'done', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "calendar_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "calendar_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"title" text NOT NULL,
	"type" text DEFAULT 'custom' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"all_day" boolean DEFAULT false NOT NULL,
	"attendees" jsonb,
	"location" text,
	"external_calendar_id" text,
	"description" text,
	"is_suggestion" boolean DEFAULT false NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "calendar_events_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "calendar_events_type_check" CHECK ("calendar_events"."type" in ('meeting', 'deadline', 'campaign', 'holiday', 'custom'))
);
--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "campaigns_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"name" text NOT NULL,
	"objective" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"color" text DEFAULT '#6366F1' NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "campaigns_ulid_unique" UNIQUE("ulid")
);
--> statement-breakpoint
CREATE TABLE "client_settings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "client_settings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"approval_required" boolean DEFAULT true NOT NULL,
	"internal_review_required" boolean DEFAULT false NOT NULL,
	"approval_deadline_hours" integer DEFAULT 48 NOT NULL,
	"auto_publish_on_approval" boolean DEFAULT false NOT NULL,
	"min_approvals" integer DEFAULT 1 NOT NULL,
	"notify_channels" jsonb,
	"brand_guidelines" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_settings_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "client_user" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "client_user_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"role" text NOT NULL,
	"is_primary_contact" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_user_client_id_user_id_unique" UNIQUE("client_id","user_id"),
	CONSTRAINT "client_user_role_check" CHECK ("client_user"."role" in ('owner', 'admin', 'gestor', 'criador', 'client_admin', 'client_viewer'))
);
--> statement-breakpoint
CREATE TABLE "clients" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "clients_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"name" text NOT NULL,
	"legal_name" text,
	"document" text,
	"logo_path" text,
	"brand_colors" jsonb,
	"timezone" text DEFAULT 'America/Sao_Paulo' NOT NULL,
	"contract_start" date,
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "clients_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "clients_status_check" CHECK ("clients"."status" in ('active', 'paused', 'churned'))
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "comments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"commentable_type" text NOT NULL,
	"commentable_id" bigint NOT NULL,
	"user_id" bigint,
	"guest_name" text,
	"guest_email" text,
	"body" text NOT NULL,
	"is_internal" boolean DEFAULT false NOT NULL,
	"parent_id" bigint,
	"post_version" integer,
	"resolved_at" timestamp with time zone,
	"resolved_by" bigint,
	"attachments" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "comments_commentable_type_check" CHECK ("comments"."commentable_type" in ('post', 'brief'))
);
--> statement-breakpoint
CREATE TABLE "cloud_connections" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cloud_connections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint,
	"user_id" bigint NOT NULL,
	"provider" text NOT NULL,
	"account_id" text,
	"account_email" text,
	"account_name" text,
	"access_token" text,
	"refresh_token" text,
	"token_expires_at" timestamp with time zone,
	"token_refreshed_at" timestamp with time zone,
	"root_folder_id" text,
	"scopes" jsonb,
	"status" text DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"consent_given_at" timestamp with time zone,
	"consent_given_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloud_connections_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "cloud_connections_provider_check" CHECK ("cloud_connections"."provider" in ('google_drive', 'onedrive')),
	CONSTRAINT "cloud_connections_status_check" CHECK ("cloud_connections"."status" in ('connected', 'expired', 'revoked', 'error'))
);
--> statement-breakpoint
CREATE TABLE "media_assets" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "media_assets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"uploaded_by" bigint,
	"folder_id" bigint,
	"source" text DEFAULT 'upload' NOT NULL,
	"external_file_id" text,
	"external_account_id" bigint,
	"filename" text NOT NULL,
	"mime_type" text,
	"size_bytes" bigint,
	"width" integer,
	"height" integer,
	"duration_ms" integer,
	"checksum" text,
	"local_path" text,
	"local_thumb_path" text,
	"local_preview_path" text,
	"public_temp_path" text,
	"public_temp_expires_at" timestamp with time zone,
	"tags" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "media_assets_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "media_assets_source_check" CHECK ("media_assets"."source" in ('upload', 'google_drive', 'onedrive', 'url'))
);
--> statement-breakpoint
CREATE TABLE "media_folders" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "media_folders_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"parent_id" bigint,
	"name" text NOT NULL,
	"path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_folders_ulid_unique" UNIQUE("ulid")
);
--> statement-breakpoint
CREATE TABLE "metrics_account_daily" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "metrics_account_daily_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"social_account_id" bigint NOT NULL,
	"date" date NOT NULL,
	"followers" bigint,
	"follows" bigint,
	"reach" bigint,
	"impressions" bigint,
	"profile_views" bigint,
	"website_clicks" bigint,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "metrics_account_daily_social_account_id_date_unique" UNIQUE("social_account_id","date")
);
--> statement-breakpoint
CREATE TABLE "metrics_post" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "metrics_post_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"post_id" bigint NOT NULL,
	"collected_at" timestamp with time zone NOT NULL,
	"reach" bigint,
	"impressions" bigint,
	"likes" bigint,
	"comments" bigint,
	"saves" bigint,
	"shares" bigint,
	"video_views" bigint,
	"engagement_rate" numeric(8, 4),
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "metrics_post_post_id_collected_at_unique" UNIQUE("post_id","collected_at")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"notifiable_type" text NOT NULL,
	"notifiable_id" bigint NOT NULL,
	"data" jsonb NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "push_subscriptions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"user_agent" text,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscriptions_endpoint_unique" UNIQUE("endpoint")
);
--> statement-breakpoint
CREATE TABLE "hashtag_sets" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hashtag_sets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"name" text NOT NULL,
	"hashtags" jsonb NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hashtag_sets_ulid_unique" UNIQUE("ulid")
);
--> statement-breakpoint
CREATE TABLE "post_media" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "post_media_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"post_id" bigint NOT NULL,
	"media_asset_id" bigint NOT NULL,
	"position" smallint DEFAULT 0 NOT NULL,
	"alt_text" text,
	"thumbnail_offset_ms" integer,
	"cover_path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_media_post_id_position_unique" UNIQUE("post_id","position")
);
--> statement-breakpoint
CREATE TABLE "post_versions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "post_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"post_id" bigint NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"change_summary" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_versions_post_id_version_unique" UNIQUE("post_id","version")
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "posts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"social_account_id" bigint,
	"campaign_id" bigint,
	"created_by" bigint,
	"sibling_group_id" bigint,
	"type" text NOT NULL,
	"caption" text,
	"first_comment" text,
	"scheduled_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"status" text DEFAULT 'draft' NOT NULL,
	"approval_status" text DEFAULT 'pending' NOT NULL,
	"external_post_id" text,
	"external_permalink" text,
	"external_container_id" text,
	"container_created_at" timestamp with time zone,
	"container_next_check_at" timestamp with time zone,
	"publish_meta" jsonb,
	"publish_attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error" text,
	"last_error_is_permanent" boolean DEFAULT false NOT NULL,
	"locked_at" timestamp with time zone,
	"locked_by" bigint,
	"current_version" integer DEFAULT 1 NOT NULL,
	"approved_version" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "posts_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "posts_type_check" CHECK ("posts"."type" in ('feed_image', 'feed_video', 'carousel', 'reel', 'story')),
	CONSTRAINT "posts_status_check" CHECK ("posts"."status" in ('draft', 'in_review', 'awaiting_client', 'changes_requested', 'rejected', 'approved', 'scheduled', 'publishing', 'published', 'failed', 'canceled')),
	CONSTRAINT "posts_approval_status_check" CHECK ("posts"."approval_status" in ('not_required', 'pending', 'approved', 'rejected', 'changes_requested'))
);
--> statement-breakpoint
CREATE TABLE "publish_logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "publish_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"post_id" bigint NOT NULL,
	"attempt" smallint DEFAULT 1 NOT NULL,
	"stage" text NOT NULL,
	"request" jsonb,
	"response" jsonb,
	"succeeded" boolean DEFAULT false NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "publish_logs_stage_check" CHECK ("publish_logs"."stage" in ('quota', 'container', 'status', 'publish', 'comment'))
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "reports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"path" text NOT NULL,
	"size_bytes" bigint,
	"generated_by" bigint,
	"generated_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_ulid_unique" UNIQUE("ulid")
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "settings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"key" text NOT NULL,
	"value" jsonb,
	"client_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_key_client_id_unique" UNIQUE NULLS NOT DISTINCT("key","client_id")
);
--> statement-breakpoint
CREATE TABLE "system_heartbeats" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "system_heartbeats_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_duration_ms" integer,
	"last_status" text DEFAULT 'ok' NOT NULL,
	"last_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "system_heartbeats_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "publishing_quotas" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "publishing_quotas_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"social_account_id" bigint NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"quota_total" integer DEFAULT 50 NOT NULL,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "publishing_quotas_social_account_id_window_start_unique" UNIQUE("social_account_id","window_start")
);
--> statement-breakpoint
CREATE TABLE "social_accounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "social_accounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"username" text,
	"display_name" text,
	"avatar_url" text,
	"account_type" text DEFAULT 'business' NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"token_expires_at" timestamp with time zone,
	"token_refreshed_at" timestamp with time zone,
	"scopes" jsonb,
	"connection_status" text DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"last_synced_at" timestamp with time zone,
	"consent_given_at" timestamp with time zone,
	"consent_given_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "social_accounts_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "social_accounts_platform_external_id_unique" UNIQUE("platform","external_id"),
	CONSTRAINT "social_accounts_platform_check" CHECK ("social_accounts"."platform" in ('instagram', 'facebook', 'tiktok', 'linkedin')),
	CONSTRAINT "social_accounts_account_type_check" CHECK ("social_accounts"."account_type" in ('business', 'creator')),
	CONSTRAINT "social_accounts_connection_status_check" CHECK ("social_accounts"."connection_status" in ('connected', 'expired', 'revoked', 'error'))
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tasks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"assignee_id" bigint,
	"created_by" bigint,
	"due_at" timestamp with time zone,
	"priority" text DEFAULT 'normal' NOT NULL,
	"status" text DEFAULT 'todo' NOT NULL,
	"checklist" jsonb,
	"related_post_id" bigint,
	"related_campaign_id" bigint,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "tasks_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "tasks_priority_check" CHECK ("tasks"."priority" in ('low', 'normal', 'high', 'urgent')),
	CONSTRAINT "tasks_status_check" CHECK ("tasks"."status" in ('todo', 'doing', 'review', 'done'))
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "invitations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"token" text NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"type" text NOT NULL,
	"role" text NOT NULL,
	"client_id" bigint,
	"invited_by" bigint,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_user_id" bigint,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "invitations_token_unique" UNIQUE("token"),
	CONSTRAINT "invitations_type_check" CHECK ("invitations"."type" in ('agency', 'client')),
	CONSTRAINT "invitations_role_check" CHECK ("invitations"."role" in ('owner', 'admin', 'gestor', 'criador', 'client_admin', 'client_viewer'))
);
--> statement-breakpoint
CREATE TABLE "password_reset_tokens" (
	"email" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sessions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"token_hash" text NOT NULL,
	"user_id" bigint NOT NULL,
	"ip" text,
	"user_agent" text,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified_at" timestamp with time zone,
	"password" text NOT NULL,
	"phone" text,
	"avatar_path" text,
	"type" text DEFAULT 'agency' NOT NULL,
	"role" text,
	"timezone" text DEFAULT 'America/Sao_Paulo' NOT NULL,
	"locale" text DEFAULT 'pt_BR' NOT NULL,
	"last_login_at" timestamp with time zone,
	"two_factor_secret" text,
	"two_factor_recovery_codes" text,
	"two_factor_confirmed_at" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"notification_preferences" jsonb,
	"remember_token" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "users_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "users_type_check" CHECK ("users"."type" in ('agency', 'client')),
	CONSTRAINT "users_role_check" CHECK ("users"."role" in ('owner', 'admin', 'gestor', 'criador', 'client_admin', 'client_viewer'))
);
--> statement-breakpoint
ALTER TABLE "approval_links" ADD CONSTRAINT "approval_links_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_links" ADD CONSTRAINT "approval_links_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_links" ADD CONSTRAINT "approval_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "briefs" ADD CONSTRAINT "briefs_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "briefs" ADD CONSTRAINT "briefs_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_settings" ADD CONSTRAINT "client_settings_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_user" ADD CONSTRAINT "client_user_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_user" ADD CONSTRAINT "client_user_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_parent_id_comments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_connections" ADD CONSTRAINT "cloud_connections_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_connections" ADD CONSTRAINT "cloud_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_connections" ADD CONSTRAINT "cloud_connections_consent_given_by_users_id_fk" FOREIGN KEY ("consent_given_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_folder_id_media_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."media_folders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_external_account_id_cloud_connections_id_fk" FOREIGN KEY ("external_account_id") REFERENCES "public"."cloud_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_folders" ADD CONSTRAINT "media_folders_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_folders" ADD CONSTRAINT "media_folders_parent_id_media_folders_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."media_folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metrics_account_daily" ADD CONSTRAINT "metrics_account_daily_social_account_id_social_accounts_id_fk" FOREIGN KEY ("social_account_id") REFERENCES "public"."social_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metrics_post" ADD CONSTRAINT "metrics_post_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hashtag_sets" ADD CONSTRAINT "hashtag_sets_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hashtag_sets" ADD CONSTRAINT "hashtag_sets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_media" ADD CONSTRAINT "post_media_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_media" ADD CONSTRAINT "post_media_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_versions" ADD CONSTRAINT "post_versions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_versions" ADD CONSTRAINT "post_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_social_account_id_social_accounts_id_fk" FOREIGN KEY ("social_account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_sibling_group_id_posts_id_fk" FOREIGN KEY ("sibling_group_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_locked_by_users_id_fk" FOREIGN KEY ("locked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_logs" ADD CONSTRAINT "publish_logs_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publishing_quotas" ADD CONSTRAINT "publishing_quotas_social_account_id_social_accounts_id_fk" FOREIGN KEY ("social_account_id") REFERENCES "public"."social_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_consent_given_by_users_id_fk" FOREIGN KEY ("consent_given_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_related_post_id_posts_id_fk" FOREIGN KEY ("related_post_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_related_campaign_id_campaigns_id_fk" FOREIGN KEY ("related_campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_accepted_user_id_users_id_fk" FOREIGN KEY ("accepted_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_links_expires_at_index" ON "approval_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "approvals_due_at_index" ON "approvals" USING btree ("due_at");--> statement-breakpoint
CREATE INDEX "approvals_status_index" ON "approvals" USING btree ("status");--> statement-breakpoint
CREATE INDEX "approvals_post_id_post_version_index" ON "approvals" USING btree ("post_id","post_version");--> statement-breakpoint
CREATE INDEX "activity_log_log_name_index" ON "activity_log" USING btree ("log_name");--> statement-breakpoint
CREATE INDEX "activity_log_subject_index" ON "activity_log" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "activity_log_causer_index" ON "activity_log" USING btree ("causer_type","causer_id");--> statement-breakpoint
CREATE INDEX "activity_log_created_at_index" ON "activity_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "briefs_status_index" ON "briefs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "briefs_client_id_status_index" ON "briefs" USING btree ("client_id","status");--> statement-breakpoint
CREATE INDEX "calendar_events_client_id_starts_at_index" ON "calendar_events" USING btree ("client_id","starts_at");--> statement-breakpoint
CREATE INDEX "campaigns_client_id_starts_at_index" ON "campaigns" USING btree ("client_id","starts_at");--> statement-breakpoint
CREATE INDEX "client_user_user_id_client_id_index" ON "client_user" USING btree ("user_id","client_id");--> statement-breakpoint
CREATE INDEX "clients_status_index" ON "clients" USING btree ("status");--> statement-breakpoint
CREATE INDEX "comments_commentable_type_commentable_id_index" ON "comments" USING btree ("commentable_type","commentable_id");--> statement-breakpoint
CREATE INDEX "comments_is_internal_index" ON "comments" USING btree ("is_internal");--> statement-breakpoint
CREATE INDEX "comments_client_id_created_at_index" ON "comments" USING btree ("client_id","created_at");--> statement-breakpoint
CREATE INDEX "cloud_connections_client_id_provider_index" ON "cloud_connections" USING btree ("client_id","provider");--> statement-breakpoint
CREATE INDEX "cloud_connections_provider_account_id_index" ON "cloud_connections" USING btree ("provider","account_id");--> statement-breakpoint
CREATE INDEX "cloud_connections_status_idx" ON "cloud_connections" USING btree ("status","provider");--> statement-breakpoint
CREATE INDEX "media_assets_public_temp_expires_at_index" ON "media_assets" USING btree ("public_temp_expires_at");--> statement-breakpoint
CREATE INDEX "media_assets_client_id_created_at_index" ON "media_assets" USING btree ("client_id","created_at");--> statement-breakpoint
CREATE INDEX "media_assets_client_id_checksum_index" ON "media_assets" USING btree ("client_id","checksum");--> statement-breakpoint
CREATE INDEX "media_assets_external_idx" ON "media_assets" USING btree ("external_account_id","external_file_id");--> statement-breakpoint
CREATE INDEX "media_folders_client_id_parent_id_index" ON "media_folders" USING btree ("client_id","parent_id");--> statement-breakpoint
CREATE INDEX "notifications_notifiable_type_notifiable_id_index" ON "notifications" USING btree ("notifiable_type","notifiable_id");--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_id_index" ON "push_subscriptions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "hashtag_sets_client_id_name_index" ON "hashtag_sets" USING btree ("client_id","name");--> statement-breakpoint
CREATE INDEX "posts_client_id_scheduled_at_index" ON "posts" USING btree ("client_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "posts_status_scheduled_at_index" ON "posts" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "posts_social_account_id_published_at_index" ON "posts" USING btree ("social_account_id","published_at");--> statement-breakpoint
CREATE INDEX "posts_client_id_approval_status_index" ON "posts" USING btree ("client_id","approval_status");--> statement-breakpoint
CREATE INDEX "posts_retry_due_idx" ON "posts" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "posts_container_check_idx" ON "posts" USING btree ("status","container_next_check_at");--> statement-breakpoint
CREATE INDEX "posts_client_published_idx" ON "posts" USING btree ("client_id","status","published_at");--> statement-breakpoint
CREATE INDEX "posts_status_published_idx" ON "posts" USING btree ("status","published_at");--> statement-breakpoint
CREATE INDEX "publish_logs_post_id_created_at_index" ON "publish_logs" USING btree ("post_id","created_at");--> statement-breakpoint
CREATE INDEX "publish_logs_created_idx" ON "publish_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "reports_client_id_period_start_index" ON "reports" USING btree ("client_id","period_start");--> statement-breakpoint
CREATE INDEX "social_accounts_token_expires_at_index" ON "social_accounts" USING btree ("token_expires_at");--> statement-breakpoint
CREATE INDEX "social_accounts_connection_status_index" ON "social_accounts" USING btree ("connection_status");--> statement-breakpoint
CREATE INDEX "social_accounts_client_id_platform_index" ON "social_accounts" USING btree ("client_id","platform");--> statement-breakpoint
CREATE INDEX "tasks_status_index" ON "tasks" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tasks_client_id_status_index" ON "tasks" USING btree ("client_id","status");--> statement-breakpoint
CREATE INDEX "tasks_assignee_id_due_at_index" ON "tasks" USING btree ("assignee_id","due_at");--> statement-breakpoint
CREATE INDEX "invitations_email_accepted_at_index" ON "invitations" USING btree ("email","accepted_at");--> statement-breakpoint
CREATE INDEX "sessions_user_id_index" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_index" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "users_type_index" ON "users" USING btree ("type");--> statement-breakpoint
CREATE INDEX "users_is_active_index" ON "users" USING btree ("is_active");