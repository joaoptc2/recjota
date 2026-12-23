CREATE TABLE "finance_accounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_accounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"is_business" boolean DEFAULT true NOT NULL,
	"bank_name" text,
	"opening_balance_cents" bigint,
	"opening_balance_on" date,
	"card_closing_day" smallint,
	"card_due_day" smallint,
	"archived_at" timestamp with time zone,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by" bigint,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_accounts_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "finance_accounts_kind_check" CHECK ("finance_accounts"."kind" in ('bank', 'cash', 'card')),
	CONSTRAINT "finance_accounts_opening_balance_pair_check" CHECK (("finance_accounts"."opening_balance_cents" is null) = ("finance_accounts"."opening_balance_on" is null)),
	CONSTRAINT "finance_accounts_card_days_check" CHECK (case when "finance_accounts"."kind" = 'card' then "finance_accounts"."card_closing_day" between 1 and 31 and "finance_accounts"."card_due_day" between 1 and 31 else "finance_accounts"."card_closing_day" is null and "finance_accounts"."card_due_day" is null end)
);
--> statement-breakpoint
CREATE TABLE "finance_categories" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_categories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"system_key" text,
	"archived_at" timestamp with time zone,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_categories_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "finance_categories_kind_check" CHECK ("finance_categories"."kind" in ('income', 'income_refund', 'expense', 'tax', 'owner_draw', 'owner_contribution'))
);
--> statement-breakpoint
CREATE TABLE "finance_charge_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_charge_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"token_hash" text NOT NULL,
	"client_id" bigint NOT NULL,
	"entry_id" bigint NOT NULL,
	"channel" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"revoked_by" bigint,
	"open_count" integer DEFAULT 0 NOT NULL,
	"first_opened_at" timestamp with time zone,
	"last_opened_at" timestamp with time zone,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_charge_links_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "finance_charge_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "finance_charge_links_channel_check" CHECK ("finance_charge_links"."channel" in ('email', 'whatsapp', 'copy', 'reminder')),
	CONSTRAINT "finance_charge_links_revoked_reason_check" CHECK ("finance_charge_links"."revoked_reason" in ('manual', 'reissued', 'restore'))
);
--> statement-breakpoint
CREATE TABLE "finance_client_profiles" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_client_profiles_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"contact_name" text,
	"contact_email" text,
	"contact_phone" text,
	"reminders_enabled" boolean DEFAULT true NOT NULL,
	"receipt_email_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_client_profiles_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "finance_collection_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_collection_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"entry_id" bigint NOT NULL,
	"client_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"offset_days" smallint,
	"stage_due_on" date,
	"outcome" text NOT NULL,
	"charge_link_id" bigint,
	"actor_id" bigint,
	"message" text,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_collection_events_kind_check" CHECK ("finance_collection_events"."kind" in ('reminder_email', 'manual_email', 'whatsapp', 'link_copied', 'payer_notice', 'note')),
	CONSTRAINT "finance_collection_events_outcome_check" CHECK ("finance_collection_events"."outcome" in ('queued', 'not_queued', 'skipped', 'recorded'))
);
--> statement-breakpoint
CREATE TABLE "finance_entries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"direction" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"code" text,
	"code_year" smallint,
	"code_seq" integer,
	"client_id" bigint,
	"counterparty_name" text,
	"category_id" bigint NOT NULL,
	"account_id" bigint,
	"recurrence_id" bigint,
	"competence" date NOT NULL,
	"due_on" date NOT NULL,
	"description" text NOT NULL,
	"notes" text,
	"job_label" text,
	"amount_cents" bigint NOT NULL,
	"paid_cents" bigint DEFAULT 0 NOT NULL,
	"paid_on" date,
	"canceled_at" timestamp with time zone,
	"canceled_by" bigint,
	"cancel_reason" text,
	"installment_group" text,
	"installment_number" smallint,
	"installment_count" smallint,
	"quote_id" bigint,
	"quote_installment_id" bigint,
	"payment_method" text,
	"boleto_url" text,
	"boleto_line" text,
	"client_visible" boolean DEFAULT true NOT NULL,
	"invoice_id" bigint,
	"invoice_waived_reason" text,
	"reminders_paused" boolean DEFAULT false NOT NULL,
	"reminders_snoozed_until" date,
	"anonymized_at" timestamp with time zone,
	"created_by" bigint,
	"updated_by" bigint,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_entries_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "finance_entries_code_unique" UNIQUE("code"),
	CONSTRAINT "finance_entries_direction_check" CHECK ("finance_entries"."direction" in ('receivable', 'payable')),
	CONSTRAINT "finance_entries_status_check" CHECK ("finance_entries"."status" in ('open', 'paid', 'canceled')),
	CONSTRAINT "finance_entries_payment_method_check" CHECK ("finance_entries"."payment_method" in ('pix', 'boleto', 'transfer', 'cash', 'card', 'pix_automatico', 'other')),
	CONSTRAINT "finance_entries_code_direction_check" CHECK (case when "finance_entries"."direction" = 'receivable' then "finance_entries"."code" is not null and "finance_entries"."code_year" is not null and "finance_entries"."code_seq" is not null else "finance_entries"."code" is null and "finance_entries"."code_year" is null and "finance_entries"."code_seq" is null end),
	CONSTRAINT "finance_entries_client_check" CHECK ("finance_entries"."direction" = 'payable' or "finance_entries"."client_id" is not null or "finance_entries"."anonymized_at" is not null),
	CONSTRAINT "finance_entries_competence_first_day_check" CHECK (extract(day from "finance_entries"."competence") = 1),
	CONSTRAINT "finance_entries_amount_range_check" CHECK ("finance_entries"."amount_cents" > 0 and "finance_entries"."amount_cents" <= 999999999),
	CONSTRAINT "finance_entries_paid_range_check" CHECK ("finance_entries"."paid_cents" between 0 and "finance_entries"."amount_cents"),
	CONSTRAINT "finance_entries_status_coherence_check" CHECK (case "finance_entries"."status" when 'paid' then "finance_entries"."paid_cents" = "finance_entries"."amount_cents" when 'open' then "finance_entries"."paid_cents" < "finance_entries"."amount_cents" when 'canceled' then "finance_entries"."paid_cents" < "finance_entries"."amount_cents" and "finance_entries"."canceled_at" is not null and "finance_entries"."cancel_reason" is not null end),
	CONSTRAINT "finance_entries_installment_check" CHECK (("finance_entries"."installment_group" is null and "finance_entries"."installment_number" is null and "finance_entries"."installment_count" is null) or ("finance_entries"."installment_group" is not null and "finance_entries"."installment_count" between 1 and 36 and "finance_entries"."installment_number" between 1 and "finance_entries"."installment_count")),
	CONSTRAINT "finance_entries_boleto_check" CHECK (("finance_entries"."boleto_url" is null or "finance_entries"."boleto_url" ~ '^https://[^[:space:]/?#@]+([/?#][^[:space:]]*)?$') and ("finance_entries"."boleto_line" is null or "finance_entries"."boleto_line" ~ '^[0-9]{47,48}$'))
);
--> statement-breakpoint
CREATE TABLE "finance_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"entity" text NOT NULL,
	"entity_ulid" text,
	"client_ulid" text,
	"event" text NOT NULL,
	"actor_user_ulid" text,
	"actor_label" text NOT NULL,
	"source" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "finance_events_entity_check" CHECK ("finance_events"."entity" in ('entry', 'payment', 'recurrence', 'invoice', 'account', 'category', 'file', 'charge_link', 'settings', 'client')),
	CONSTRAINT "finance_events_event_check" CHECK ("finance_events"."event" in ('created', 'updated', 'amount_changed', 'due_date_changed', 'payment_registered', 'payment_voided', 'canceled', 'reopened', 'recurrence_created', 'recurrence_adjusted', 'recurrence_paused', 'recurrence_resumed', 'recurrence_ended', 'invoice_registered', 'invoice_canceled', 'invoice_waived', 'file_added', 'file_removed', 'opening_balance_changed', 'pix_key_changed', 'tax_rate_changed', 'client_erased', 'restored_after_backup', 'materialized_from_quote')),
	CONSTRAINT "finance_events_source_check" CHECK ("finance_events"."source" in ('painel', 'portal', 'link', 'rotina', 'cli', 'restauracao'))
);
--> statement-breakpoint
CREATE TABLE "finance_files" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_files_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"entry_id" bigint,
	"invoice_id" bigint,
	"payment_id" bigint,
	"client_id" bigint,
	"kind" text NOT NULL,
	"path" text NOT NULL,
	"original_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"visible_to_client" boolean DEFAULT false NOT NULL,
	"uploaded_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_files_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "finance_files_kind_check" CHECK ("finance_files"."kind" in ('receipt', 'boleto', 'invoice_pdf', 'invoice_xml', 'other')),
	CONSTRAINT "finance_files_owner_check" CHECK (num_nonnulls("finance_files"."entry_id", "finance_files"."invoice_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "finance_invoices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_invoices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint,
	"number" text NOT NULL,
	"access_key" text,
	"verification_url" text,
	"issued_on" date NOT NULL,
	"amount_cents" bigint NOT NULL,
	"taxes_note" text,
	"status" text DEFAULT 'issued' NOT NULL,
	"canceled_at" timestamp with time zone,
	"cancel_reason" text,
	"visible_to_client" boolean DEFAULT true NOT NULL,
	"recorded_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_invoices_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "finance_invoices_status_check" CHECK ("finance_invoices"."status" in ('issued', 'canceled')),
	CONSTRAINT "finance_invoices_amount_positive_check" CHECK ("finance_invoices"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance_payments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_payments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"entry_id" bigint NOT NULL,
	"account_id" bigint NOT NULL,
	"paid_on" date NOT NULL,
	"cash_cents" bigint NOT NULL,
	"principal_cents" bigint NOT NULL,
	"charges_cents" bigint DEFAULT 0 NOT NULL,
	"discount_cents" bigint DEFAULT 0 NOT NULL,
	"method" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"note" text,
	"voided_at" timestamp with time zone,
	"voided_by" bigint,
	"void_reason" text,
	"recorded_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_payments_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "finance_payments_method_check" CHECK ("finance_payments"."method" in ('pix', 'boleto', 'transfer', 'cash', 'card', 'pix_automatico', 'other')),
	CONSTRAINT "finance_payments_cash_positive_check" CHECK ("finance_payments"."cash_cents" > 0),
	CONSTRAINT "finance_payments_parts_check" CHECK ("finance_payments"."principal_cents" >= 0 and "finance_payments"."charges_cents" >= 0 and "finance_payments"."discount_cents" >= 0),
	CONSTRAINT "finance_payments_balance_check" CHECK ("finance_payments"."cash_cents" = "finance_payments"."principal_cents" + "finance_payments"."charges_cents" - "finance_payments"."discount_cents"),
	CONSTRAINT "finance_payments_void_check" CHECK (("finance_payments"."voided_at" is null and "finance_payments"."void_reason" is null and "finance_payments"."voided_by" is null) or ("finance_payments"."voided_at" is not null and "finance_payments"."void_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "finance_recurrence_amounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_recurrence_amounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"recurrence_id" bigint NOT NULL,
	"valid_from" date NOT NULL,
	"amount_cents" bigint NOT NULL,
	"reason" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_recurrence_amounts_positive_check" CHECK ("finance_recurrence_amounts"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance_recurrences" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "finance_recurrences_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"description" text NOT NULL,
	"category_id" bigint NOT NULL,
	"account_id" bigint,
	"due_day" smallint NOT NULL,
	"due_month_offset" smallint DEFAULT 0 NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"next_competence" date NOT NULL,
	"months_ahead" smallint DEFAULT 2 NOT NULL,
	"adjustment_month" smallint,
	"adjustment_index" text DEFAULT 'none' NOT NULL,
	"adjustment_alerted_for" date,
	"end_alerted_for" date,
	"payment_method" text DEFAULT 'pix' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"quote_id" bigint,
	"created_by" bigint,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_recurrences_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "finance_recurrences_adjustment_index_check" CHECK ("finance_recurrences"."adjustment_index" in ('none', 'ipca', 'igpm', 'fixed')),
	CONSTRAINT "finance_recurrences_payment_method_check" CHECK ("finance_recurrences"."payment_method" in ('pix', 'boleto', 'transfer', 'cash', 'card', 'pix_automatico', 'other')),
	CONSTRAINT "finance_recurrences_status_check" CHECK ("finance_recurrences"."status" in ('active', 'paused', 'ended')),
	CONSTRAINT "finance_recurrences_due_day_range_check" CHECK ("finance_recurrences"."due_day" between 1 and 31),
	CONSTRAINT "finance_recurrences_month_offset_range_check" CHECK ("finance_recurrences"."due_month_offset" between 0 and 1),
	CONSTRAINT "finance_recurrences_dates_check" CHECK (extract(day from "finance_recurrences"."starts_on") = 1 and extract(day from "finance_recurrences"."next_competence") = 1 and "finance_recurrences"."next_competence" >= "finance_recurrences"."starts_on" and ("finance_recurrences"."ends_on" is null or (extract(day from "finance_recurrences"."ends_on") = 1 and "finance_recurrences"."ends_on" >= "finance_recurrences"."starts_on"))),
	CONSTRAINT "finance_recurrences_months_ahead_range_check" CHECK ("finance_recurrences"."months_ahead" between 0 and 6)
);
--> statement-breakpoint
ALTER TABLE "finance_accounts" ADD CONSTRAINT "finance_accounts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_charge_links" ADD CONSTRAINT "finance_charge_links_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_charge_links" ADD CONSTRAINT "finance_charge_links_entry_id_finance_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."finance_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_charge_links" ADD CONSTRAINT "finance_charge_links_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_charge_links" ADD CONSTRAINT "finance_charge_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_client_profiles" ADD CONSTRAINT "finance_client_profiles_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_collection_events" ADD CONSTRAINT "finance_collection_events_entry_id_finance_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."finance_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_collection_events" ADD CONSTRAINT "finance_collection_events_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_collection_events" ADD CONSTRAINT "finance_collection_events_charge_link_id_finance_charge_links_id_fk" FOREIGN KEY ("charge_link_id") REFERENCES "public"."finance_charge_links"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_collection_events" ADD CONSTRAINT "finance_collection_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_recurrence_id_finance_recurrences_id_fk" FOREIGN KEY ("recurrence_id") REFERENCES "public"."finance_recurrences"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_canceled_by_users_id_fk" FOREIGN KEY ("canceled_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_quote_installment_id_quote_installments_id_fk" FOREIGN KEY ("quote_installment_id") REFERENCES "public"."quote_installments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_invoice_id_finance_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."finance_invoices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_files" ADD CONSTRAINT "finance_files_entry_id_finance_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."finance_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_files" ADD CONSTRAINT "finance_files_invoice_id_finance_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."finance_invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_files" ADD CONSTRAINT "finance_files_payment_id_finance_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."finance_payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_files" ADD CONSTRAINT "finance_files_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_files" ADD CONSTRAINT "finance_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_invoices" ADD CONSTRAINT "finance_invoices_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_invoices" ADD CONSTRAINT "finance_invoices_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_payments" ADD CONSTRAINT "finance_payments_entry_id_finance_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."finance_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_payments" ADD CONSTRAINT "finance_payments_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_payments" ADD CONSTRAINT "finance_payments_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_payments" ADD CONSTRAINT "finance_payments_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_recurrence_amounts" ADD CONSTRAINT "finance_recurrence_amounts_recurrence_id_finance_recurrences_id_fk" FOREIGN KEY ("recurrence_id") REFERENCES "public"."finance_recurrences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_recurrence_amounts" ADD CONSTRAINT "finance_recurrence_amounts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_recurrences" ADD CONSTRAINT "finance_recurrences_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_recurrences" ADD CONSTRAINT "finance_recurrences_category_id_finance_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."finance_categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_recurrences" ADD CONSTRAINT "finance_recurrences_account_id_finance_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."finance_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_recurrences" ADD CONSTRAINT "finance_recurrences_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_recurrences" ADD CONSTRAINT "finance_recurrences_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_accounts_name_unique" ON "finance_accounts" USING btree (lower("name")) WHERE archived_at is null;--> statement-breakpoint
CREATE INDEX "finance_accounts_created_by_index" ON "finance_accounts" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_categories_system_key_unique" ON "finance_categories" USING btree ("system_key") WHERE system_key is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_categories_kind_name_unique" ON "finance_categories" USING btree ("kind",lower("name"));--> statement-breakpoint
CREATE INDEX "finance_charge_links_client_id_index" ON "finance_charge_links" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "finance_charge_links_entry_id_index" ON "finance_charge_links" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "finance_charge_links_expires_at_index" ON "finance_charge_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "finance_charge_links_revoked_by_index" ON "finance_charge_links" USING btree ("revoked_by");--> statement-breakpoint
CREATE INDEX "finance_charge_links_created_by_index" ON "finance_charge_links" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "finance_collection_events_entry_id_created_at_index" ON "finance_collection_events" USING btree ("entry_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_collection_events_reminder_unique" ON "finance_collection_events" USING btree ("entry_id","offset_days","stage_due_on") WHERE kind = 'reminder_email';--> statement-breakpoint
CREATE INDEX "finance_collection_events_client_id_index" ON "finance_collection_events" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "finance_collection_events_charge_link_id_index" ON "finance_collection_events" USING btree ("charge_link_id");--> statement-breakpoint
CREATE INDEX "finance_collection_events_actor_id_index" ON "finance_collection_events" USING btree ("actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_entries_code_year_code_seq_unique" ON "finance_entries" USING btree ("code_year","code_seq");--> statement-breakpoint
CREATE INDEX "finance_entries_direction_status_due_on_index" ON "finance_entries" USING btree ("direction","status","due_on");--> statement-breakpoint
CREATE INDEX "finance_entries_open_receivable_due_on_index" ON "finance_entries" USING btree ("due_on") WHERE status = 'open' and direction = 'receivable';--> statement-breakpoint
CREATE INDEX "finance_entries_client_id_due_on_index" ON "finance_entries" USING btree ("client_id","due_on");--> statement-breakpoint
CREATE INDEX "finance_entries_competence_index" ON "finance_entries" USING btree ("competence");--> statement-breakpoint
CREATE INDEX "finance_entries_recurrence_id_index" ON "finance_entries" USING btree ("recurrence_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_entries_recurrence_id_competence_unique" ON "finance_entries" USING btree ("recurrence_id","competence") WHERE recurrence_id is not null;--> statement-breakpoint
CREATE INDEX "finance_entries_installment_group_index" ON "finance_entries" USING btree ("installment_group");--> statement-breakpoint
CREATE INDEX "finance_entries_category_id_index" ON "finance_entries" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "finance_entries_account_id_index" ON "finance_entries" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "finance_entries_canceled_by_index" ON "finance_entries" USING btree ("canceled_by");--> statement-breakpoint
CREATE INDEX "finance_entries_quote_id_index" ON "finance_entries" USING btree ("quote_id");--> statement-breakpoint
CREATE INDEX "finance_entries_quote_installment_id_index" ON "finance_entries" USING btree ("quote_installment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_entries_quote_installment_id_unique" ON "finance_entries" USING btree ("quote_installment_id") WHERE quote_installment_id is not null;--> statement-breakpoint
CREATE INDEX "finance_entries_invoice_id_index" ON "finance_entries" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "finance_entries_created_by_index" ON "finance_entries" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "finance_entries_updated_by_index" ON "finance_entries" USING btree ("updated_by");--> statement-breakpoint
CREATE INDEX "finance_events_entity_ulid_created_at_index" ON "finance_events" USING btree ("entity_ulid","created_at");--> statement-breakpoint
CREATE INDEX "finance_events_client_ulid_index" ON "finance_events" USING btree ("client_ulid");--> statement-breakpoint
CREATE INDEX "finance_events_created_at_index" ON "finance_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "finance_files_entry_id_index" ON "finance_files" USING btree ("entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_files_entry_id_sha256_unique" ON "finance_files" USING btree ("entry_id","sha256") WHERE entry_id is not null;--> statement-breakpoint
CREATE INDEX "finance_files_invoice_id_index" ON "finance_files" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "finance_files_payment_id_index" ON "finance_files" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "finance_files_client_id_index" ON "finance_files" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "finance_files_uploaded_by_index" ON "finance_files" USING btree ("uploaded_by");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_invoices_number_issued_unique" ON "finance_invoices" USING btree ("number") WHERE status = 'issued';--> statement-breakpoint
CREATE UNIQUE INDEX "finance_invoices_access_key_issued_unique" ON "finance_invoices" USING btree ("access_key") WHERE status = 'issued' and access_key is not null;--> statement-breakpoint
CREATE INDEX "finance_invoices_client_id_index" ON "finance_invoices" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "finance_invoices_issued_on_index" ON "finance_invoices" USING btree ("issued_on");--> statement-breakpoint
CREATE INDEX "finance_invoices_recorded_by_index" ON "finance_invoices" USING btree ("recorded_by");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_payments_entry_id_idempotency_key_unique" ON "finance_payments" USING btree ("entry_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "finance_payments_account_id_paid_on_index" ON "finance_payments" USING btree ("account_id","paid_on");--> statement-breakpoint
CREATE INDEX "finance_payments_paid_on_index" ON "finance_payments" USING btree ("paid_on");--> statement-breakpoint
CREATE INDEX "finance_payments_voided_by_index" ON "finance_payments" USING btree ("voided_by");--> statement-breakpoint
CREATE INDEX "finance_payments_recorded_by_index" ON "finance_payments" USING btree ("recorded_by");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_recurrence_amounts_recurrence_id_valid_from_unique" ON "finance_recurrence_amounts" USING btree ("recurrence_id","valid_from");--> statement-breakpoint
CREATE INDEX "finance_recurrence_amounts_created_by_index" ON "finance_recurrence_amounts" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "finance_recurrences_status_next_competence_index" ON "finance_recurrences" USING btree ("status","next_competence");--> statement-breakpoint
CREATE INDEX "finance_recurrences_client_id_index" ON "finance_recurrences" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "finance_recurrences_category_id_index" ON "finance_recurrences" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "finance_recurrences_account_id_index" ON "finance_recurrences" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "finance_recurrences_quote_id_index" ON "finance_recurrences" USING btree ("quote_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_recurrences_quote_id_unique" ON "finance_recurrences" USING btree ("quote_id") WHERE quote_id is not null;--> statement-breakpoint
CREATE INDEX "finance_recurrences_created_by_index" ON "finance_recurrences" USING btree ("created_by");--> statement-breakpoint
-- SQL escrito à mão (ESPEC-FASES-2-4, Parte 0, regra 2; H.3.2 e A.6; o snapshot do drizzle não
-- registra trigger, então gerações futuras não tocam aqui). Violação é bug (500 com log, P0001 sem
-- tradução em db-errors.ts): todo caso de uso recusa antes, com 409 e texto próprio. Reaproveita
-- da 0009 as funções `recjota_frozen_row_changes`, `recjota_forbid_update` e
-- `recjota_forbid_delete`.
--
-- Token de concorrência das edições da agência (A.3, item 8): todo UPDATE soma 1, venha de onde
-- vier (o valor que o UPDATE tentar gravar é ignorado). Versão genérica da
-- commercial_bump_lock_version da 0009, para as tabelas das fases seguintes.
CREATE FUNCTION "recjota_bump_lock_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.lock_version := OLD.lock_version + 1;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "finance_accounts_bump_lock_version" BEFORE UPDATE ON "finance_accounts" FOR EACH ROW EXECUTE FUNCTION "recjota_bump_lock_version"();--> statement-breakpoint
CREATE TRIGGER "finance_recurrences_bump_lock_version" BEFORE UPDATE ON "finance_recurrences" FOR EACH ROW EXECUTE FUNCTION "recjota_bump_lock_version"();--> statement-breakpoint
-- Título: soma 1 quando muda qualquer coisa fora da régua de cobrança. A pausa dos lembretes
-- (reminders_paused) e o adiamento (reminders_snoozed_until, que o pagador grava no "Já paguei"
-- pelo link) não somam: uma escrita do cliente não pode dar 409 a quem edita o título (A.3, item
-- 8). O valor que o UPDATE tentar gravar em lock_version é sempre ignorado.
CREATE FUNCTION "finance_entries_bump_lock_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  free text[] := ARRAY['reminders_paused', 'reminders_snoozed_until', 'updated_at', 'lock_version'];
BEGIN
  IF (to_jsonb(NEW) - free) IS DISTINCT FROM (to_jsonb(OLD) - free) THEN
    NEW.lock_version := OLD.lock_version + 1;
  ELSE
    NEW.lock_version := OLD.lock_version;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "finance_entries_bump_lock_version" BEFORE UPDATE ON "finance_entries" FOR EACH ROW EXECUTE FUNCTION "finance_entries_bump_lock_version"();--> statement-breakpoint
-- Recebimento ou pagamento: imutável desde a gravação (H.3.2, H.5). O único UPDATE aceito é o
-- estorno: voided_at e void_reason uma vez só (nunca voltam a nulo), voided_by junto com o estorno.
-- As chaves ON DELETE SET NULL (recorded_by e voided_by, a pessoa removida) podem virar nulas,
-- nunca outro valor. A comparação é pela linha inteira: coluna nova num ALTER futuro já nasce
-- congelada. Nenhuma linha sai (o título é `restrict`; o TRUNCATE do resetDb não dispara trigger
-- de linha).
CREATE FUNCTION "finance_payments_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Recebimento registrado não sai do banco: estorne em vez de apagar.'
      USING ERRCODE = 'P0001';
  END IF;
  bad := recjota_frozen_row_changes(
    to_jsonb(OLD), to_jsonb(NEW),
    ARRAY['updated_at', 'voided_by'],
    ARRAY['voided_at', 'void_reason'],
    ARRAY['recorded_by']);
  IF NEW.voided_by IS DISTINCT FROM OLD.voided_by AND NEW.voided_by IS NOT NULL
     AND (OLD.voided_by IS NOT NULL OR OLD.voided_at IS NOT NULL) THEN
    bad := bad || 'voided_by'::text;
  END IF;
  IF cardinality(bad) > 0 THEN
    RAISE EXCEPTION 'Recebimento registrado não muda; só o estorno é aceito (%).', array_to_string(bad, ', ')
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "finance_payments_guard" BEFORE UPDATE OR DELETE ON "finance_payments" FOR EACH ROW EXECUTE FUNCTION "finance_payments_guard"();--> statement-breakpoint
-- Histórico do financeiro: só inclusão (A.6). Sem FK nenhuma (guarda só ULIDs), então nada é
-- anulado pelo banco: todo UPDATE e todo DELETE são recusados.
CREATE TRIGGER "finance_events_forbid_update" BEFORE UPDATE ON "finance_events" FOR EACH ROW EXECUTE FUNCTION "recjota_forbid_update"();--> statement-breakpoint
CREATE TRIGGER "finance_events_forbid_delete" BEFORE DELETE ON "finance_events" FOR EACH ROW EXECUTE FUNCTION "recjota_forbid_delete"();
