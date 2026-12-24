CREATE TABLE "commercial_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "commercial_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"quote_id" bigint,
	"contract_id" bigint,
	"lead_id" bigint,
	"document_key" text NOT NULL,
	"seq" integer NOT NULL,
	"type" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_user_id" bigint,
	"actor_label" text NOT NULL,
	"ip" text,
	"user_agent" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"prev_hash" text,
	"hash" text NOT NULL,
	CONSTRAINT "commercial_events_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "commercial_events_type_check" CHECK ("commercial_events"."type" in ('lead.created', 'lead.converted', 'lead.lost', 'quote.created', 'quote.version_frozen', 'quote.sent', 'quote.link_issued', 'quote.link_revoked', 'quote.link_opened', 'quote.pdf_downloaded', 'otp.sent', 'otp.failed', 'otp.locked', 'otp.verified', 'quote.accepted', 'quote.accepted_reported', 'quote.declined', 'quote.change_requested', 'quote.renewal_requested', 'quote.expired', 'quote.superseded', 'quote.canceled', 'contract.created', 'contract.version_frozen', 'contract.sent', 'contract.signer_link_issued', 'contract.signer_signed', 'contract.signer_declined', 'contract.signer_email_replaced', 'contract.completed', 'contract.final_pdf_generated', 'contract.version_voided', 'contract.canceled', 'consumer.unchecked', 'restore.attention', 'restore.cleared')),
	CONSTRAINT "commercial_events_actor_kind_check" CHECK ("commercial_events"."actor_kind" in ('user', 'signer', 'system'))
);
--> statement-breakpoint
CREATE TABLE "commercial_leads" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "commercial_leads_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"contact_name" text NOT NULL,
	"organization_name" text,
	"document" text,
	"document_kind" text,
	"email" text,
	"phone" text,
	"city" text,
	"source" text,
	"notes" text,
	"status" text DEFAULT 'open' NOT NULL,
	"lost_reason" text,
	"owner_user_id" bigint,
	"converted_client_id" bigint,
	"converted_at" timestamp with time zone,
	"created_by" bigint,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commercial_leads_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "commercial_leads_document_kind_check" CHECK ("commercial_leads"."document_kind" in ('cpf', 'cnpj')),
	CONSTRAINT "commercial_leads_status_check" CHECK ("commercial_leads"."status" in ('open', 'converted', 'lost'))
);
--> statement-breakpoint
CREATE TABLE "commercial_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "commercial_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"token_hash" text NOT NULL,
	"purpose" text NOT NULL,
	"quote_id" bigint,
	"quote_version_id" bigint,
	"contract_signer_id" bigint,
	"recipient_name" text,
	"recipient_email" text,
	"recipient_phone" text,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"last_opened_at" timestamp with time zone,
	"open_count" integer DEFAULT 0 NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commercial_links_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "commercial_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "commercial_links_purpose_check" CHECK ("commercial_links"."purpose" in ('quote_acceptance', 'contract_signature')),
	CONSTRAINT "commercial_links_revoked_reason_check" CHECK ("commercial_links"."revoked_reason" in ('superseded', 'manual', 'reissued', 'canceled', 'access_removed', 'restore')),
	CONSTRAINT "commercial_links_target_check" CHECK (("commercial_links"."purpose" <> 'quote_acceptance' or ("commercial_links"."quote_id" is not null and "commercial_links"."quote_version_id" is not null)) and ("commercial_links"."purpose" <> 'contract_signature' or "commercial_links"."contract_signer_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "commercial_otp_challenges" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "commercial_otp_challenges_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"purpose" text NOT NULL,
	"link_id" bigint,
	"quote_version_id" bigint,
	"contract_signer_id" bigint,
	"payload" jsonb NOT NULL,
	"requested_by_user_id" bigint,
	"email" text NOT NULL,
	"code_hmac" text,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"max_attempts" smallint DEFAULT 5 NOT NULL,
	"locked_at" timestamp with time zone,
	"invalidated_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"requested_ip" text,
	"requested_user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commercial_otp_challenges_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "commercial_otp_challenges_purpose_check" CHECK ("commercial_otp_challenges"."purpose" in ('quote_acceptance', 'contract_signature', 'agency_signature'))
);
--> statement-breakpoint
CREATE TABLE "commercial_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"contractor_legal_name" text NOT NULL,
	"contractor_trade_name" text,
	"contractor_document" text NOT NULL,
	"contractor_address" text,
	"contractor_city_uf" text,
	"contractor_email" text,
	"contractor_phone" text,
	"contractor_website" text,
	"signer_user_id" bigint,
	"signer_title" text,
	"forum_city_uf" text DEFAULT 'Recife/PE' NOT NULL,
	"quote_validity_days" smallint DEFAULT 15 NOT NULL,
	"signature_deadline_days" smallint DEFAULT 30 NOT NULL,
	"default_conditions" jsonb NOT NULL,
	"late_fee_bps_pj" integer DEFAULT 200 NOT NULL,
	"interest_monthly_bps_pj" integer DEFAULT 100 NOT NULL,
	"correction_index" text DEFAULT 'IPCA' NOT NULL,
	"incident_notice_business_days" smallint DEFAULT 2 NOT NULL,
	"suboperators" text,
	"updated_by" bigint,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commercial_settings_singleton_check" CHECK ("commercial_settings"."id" = 1),
	CONSTRAINT "commercial_settings_validity_days_check" CHECK ("commercial_settings"."quote_validity_days" between 1 and 90)
);
--> statement-breakpoint
CREATE TABLE "contract_signers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "contract_signers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"contract_version_id" bigint NOT NULL,
	"party" text NOT NULL,
	"sign_order" smallint NOT NULL,
	"name" text NOT NULL,
	"document" text NOT NULL,
	"document_kind" text NOT NULL,
	"role_title" text,
	"email" text NOT NULL,
	"user_id" bigint,
	"status" text DEFAULT 'pending' NOT NULL,
	"signed_at" timestamp with time zone,
	"ip" text,
	"user_agent" text,
	"otp_challenge_id" bigint,
	"email_verified_at" timestamp with time zone,
	"consent_texts" jsonb,
	"event_hash" text,
	"declined_at" timestamp with time zone,
	"decline_reason" text,
	"voided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contract_signers_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "contract_signers_party_check" CHECK ("contract_signers"."party" in ('contratada', 'contratante')),
	CONSTRAINT "contract_signers_document_kind_check" CHECK ("contract_signers"."document_kind" in ('cpf', 'cnpj')),
	CONSTRAINT "contract_signers_status_check" CHECK ("contract_signers"."status" in ('pending', 'signed', 'declined', 'voided'))
);
--> statement-breakpoint
CREATE TABLE "contract_versions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "contract_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"contract_id" bigint NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"terms" jsonb NOT NULL,
	"contratante" jsonb NOT NULL,
	"contratada" jsonb,
	"special_conditions" text,
	"clauses" jsonb,
	"template_version" text,
	"snapshot" jsonb,
	"document_html" text,
	"content_sha256" text,
	"verification_code" text,
	"author_rights_attested_by" bigint,
	"author_rights_attested_at" timestamp with time zone,
	"frozen_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"signing_deadline_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"pdf_status" text DEFAULT 'none' NOT NULL,
	"pdf_path" text,
	"pdf_sha256" text,
	"pdf_error" text,
	"final_pdf_status" text DEFAULT 'none' NOT NULL,
	"final_pdf_path" text,
	"final_pdf_sha256" text,
	"final_pdf_error" text,
	"superseded_at" timestamp with time zone,
	"void_reason" text,
	"created_by" bigint,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contract_versions_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "contract_versions_verification_code_unique" UNIQUE("verification_code"),
	CONSTRAINT "contract_versions_status_check" CHECK ("contract_versions"."status" in ('draft', 'sent', 'superseded', 'signed', 'discarded')),
	CONSTRAINT "contract_versions_pdf_status_check" CHECK ("contract_versions"."pdf_status" in ('none', 'pending', 'ready', 'failed')),
	CONSTRAINT "contract_versions_final_pdf_status_check" CHECK ("contract_versions"."final_pdf_status" in ('none', 'pending', 'ready', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "contracts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "contracts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"quote_id" bigint NOT NULL,
	"quote_acceptance_id" bigint NOT NULL,
	"number_year" smallint,
	"number_seq" integer,
	"title" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_version" integer DEFAULT 1 NOT NULL,
	"signed_version" integer,
	"signed_at" timestamp with time zone,
	"canceled_at" timestamp with time zone,
	"cancel_reason" text,
	"restore_attention_at" timestamp with time zone,
	"reminder_stage" smallint DEFAULT 0 NOT NULL,
	"created_by" bigint,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contracts_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "contracts_status_check" CHECK ("contracts"."status" in ('draft', 'awaiting_signatures', 'signed', 'canceled'))
);
--> statement-breakpoint
CREATE TABLE "quote_acceptances" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "quote_acceptances_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"quote_id" bigint NOT NULL,
	"quote_version_id" bigint NOT NULL,
	"channel" text NOT NULL,
	"link_id" bigint,
	"otp_challenge_id" bigint,
	"portal_user_id" bigint,
	"signer_name" text NOT NULL,
	"signer_document" text,
	"signer_document_kind" text,
	"signer_role" text,
	"represents" text,
	"signer_email" text,
	"email_verified_at" timestamp with time zone,
	"ip" text,
	"user_agent" text,
	"accepted_at" timestamp with time zone NOT NULL,
	"content_sha256" text NOT NULL,
	"pdf_sha256" text,
	"consent_version" text NOT NULL,
	"consent_texts" jsonb NOT NULL,
	"reported_by" bigint,
	"reported_channel" text,
	"reported_note" text,
	"reported_evidence_path" text,
	"reported_evidence_sha256" text,
	"receipt_pdf_status" text DEFAULT 'pending' NOT NULL,
	"receipt_pdf_path" text,
	"receipt_pdf_sha256" text,
	"event_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_acceptances_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "quote_acceptances_quote_id_unique" UNIQUE("quote_id"),
	CONSTRAINT "quote_acceptances_channel_check" CHECK ("quote_acceptances"."channel" in ('link', 'portal', 'agency_reported')),
	CONSTRAINT "quote_acceptances_signer_document_kind_check" CHECK ("quote_acceptances"."signer_document_kind" in ('cpf', 'cnpj')),
	CONSTRAINT "quote_acceptances_reported_channel_check" CHECK ("quote_acceptances"."reported_channel" in ('whatsapp', 'email', 'presencial')),
	CONSTRAINT "quote_acceptances_receipt_pdf_status_check" CHECK ("quote_acceptances"."receipt_pdf_status" in ('none', 'pending', 'ready', 'failed')),
	CONSTRAINT "quote_acceptances_document_check" CHECK ("quote_acceptances"."channel" not in ('link', 'portal') or "quote_acceptances"."signer_document" is not null)
);
--> statement-breakpoint
CREATE TABLE "quote_installments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "quote_installments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"quote_version_id" bigint NOT NULL,
	"seq" smallint NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"due_kind" text NOT NULL,
	"due_days" smallint,
	"due_date" date,
	"milestone_label" text,
	"method_hint" text DEFAULT 'pix' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_installments_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "quote_installments_kind_check" CHECK ("quote_installments"."kind" in ('sinal', 'parcela', 'saldo')),
	CONSTRAINT "quote_installments_due_kind_check" CHECK ("quote_installments"."due_kind" in ('on_acceptance', 'days_after_acceptance', 'fixed_date', 'on_delivery')),
	CONSTRAINT "quote_installments_method_hint_check" CHECK ("quote_installments"."method_hint" in ('pix', 'transferencia', 'boleto', 'cartao', 'pix_automatico', 'outro')),
	CONSTRAINT "quote_installments_amount_check" CHECK ("quote_installments"."amount_cents" > 0),
	CONSTRAINT "quote_installments_due_check" CHECK (("quote_installments"."due_kind" <> 'fixed_date' or "quote_installments"."due_date" is not null) and ("quote_installments"."due_kind" <> 'days_after_acceptance' or "quote_installments"."due_days" is not null) and ("quote_installments"."due_kind" <> 'on_delivery' or "quote_installments"."milestone_label" is not null))
);
--> statement-breakpoint
CREATE TABLE "quote_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "quote_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"quote_version_id" bigint NOT NULL,
	"position" smallint NOT NULL,
	"catalog_item_id" bigint,
	"group_label" text,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"unit" text NOT NULL,
	"unit_label" text,
	"quantity_milli" integer NOT NULL,
	"unit_price_cents" bigint NOT NULL,
	"line_total_cents" bigint NOT NULL,
	"billing" text DEFAULT 'once' NOT NULL,
	"months" smallint,
	"included_revision_rounds" smallint,
	"delivery_business_days" smallint,
	"license" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_items_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "quote_items_unit_check" CHECK ("quote_items"."unit" in ('diaria', 'meia_diaria', 'hora', 'peca', 'foto_tratada', 'video_editado', 'km', 'pacote_mensal', 'licenca_uso', 'outro')),
	CONSTRAINT "quote_items_billing_check" CHECK ("quote_items"."billing" in ('once', 'monthly')),
	CONSTRAINT "quote_items_quantity_check" CHECK ("quote_items"."quantity_milli" > 0),
	CONSTRAINT "quote_items_price_check" CHECK ("quote_items"."unit_price_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "quote_versions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "quote_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"quote_id" bigint NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"title" text NOT NULL,
	"subtitle" text,
	"contratante" jsonb NOT NULL,
	"contratada" jsonb,
	"conditions" jsonb NOT NULL,
	"discount_kind" text DEFAULT 'none' NOT NULL,
	"discount_bps" integer DEFAULT 0 NOT NULL,
	"discount_cents" bigint DEFAULT 0 NOT NULL,
	"subtotal_cents" bigint DEFAULT 0 NOT NULL,
	"discount_total_cents" bigint DEFAULT 0 NOT NULL,
	"total_once_cents" bigint DEFAULT 0 NOT NULL,
	"total_monthly_cents" bigint DEFAULT 0 NOT NULL,
	"monthly_due_day" smallint,
	"estimated_taxes_bps" integer,
	"valid_days" smallint DEFAULT 15 NOT NULL,
	"contract_required" boolean DEFAULT true NOT NULL,
	"issued_on" date,
	"valid_until" date,
	"expires_at" timestamp with time zone,
	"frozen_at" timestamp with time zone,
	"template_version" text,
	"snapshot" jsonb,
	"document_html" text,
	"content_sha256" text,
	"pdf_status" text DEFAULT 'none' NOT NULL,
	"pdf_path" text,
	"pdf_sha256" text,
	"pdf_error" text,
	"sent_by" bigint,
	"created_by" bigint,
	"superseded_at" timestamp with time zone,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_versions_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "quote_versions_status_check" CHECK ("quote_versions"."status" in ('draft', 'sent', 'superseded', 'discarded')),
	CONSTRAINT "quote_versions_discount_kind_check" CHECK ("quote_versions"."discount_kind" in ('none', 'percent', 'amount')),
	CONSTRAINT "quote_versions_pdf_status_check" CHECK ("quote_versions"."pdf_status" in ('none', 'pending', 'ready', 'failed')),
	CONSTRAINT "quote_versions_totals_check" CHECK ("quote_versions"."subtotal_cents" >= 0 and "quote_versions"."discount_total_cents" >= 0 and "quote_versions"."total_once_cents" >= 0 and "quote_versions"."total_monthly_cents" >= 0 and "quote_versions"."discount_bps" >= 0 and "quote_versions"."discount_cents" >= 0),
	CONSTRAINT "quote_versions_monthly_due_day_range_check" CHECK ("quote_versions"."monthly_due_day" is null or "quote_versions"."monthly_due_day" between 1 and 28),
	CONSTRAINT "quote_versions_frozen_check" CHECK ("quote_versions"."frozen_at" is null or ("quote_versions"."document_html" is not null and "quote_versions"."content_sha256" is not null and "quote_versions"."snapshot" is not null and "quote_versions"."expires_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "quotes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint,
	"lead_id" bigint,
	"number_year" smallint,
	"number_seq" integer,
	"title" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_version" integer DEFAULT 1 NOT NULL,
	"accepted_version" integer,
	"expires_at" timestamp with time zone,
	"owner_user_id" bigint,
	"created_by" bigint,
	"sent_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"declined_at" timestamp with time zone,
	"decline_reason" text,
	"canceled_at" timestamp with time zone,
	"cancel_reason" text,
	"expired_at" timestamp with time zone,
	"billing_released_at" timestamp with time zone,
	"billing_released_reason" text,
	"restore_attention_at" timestamp with time zone,
	"reminder_stage" smallint DEFAULT 0 NOT NULL,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotes_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "quotes_status_check" CHECK ("quotes"."status" in ('draft', 'sent', 'accepted', 'declined', 'expired', 'canceled')),
	CONSTRAINT "quotes_billing_released_reason_check" CHECK ("quotes"."billing_released_reason" in ('accepted_without_contract', 'contract_signed')),
	CONSTRAINT "quotes_party_check" CHECK ("quotes"."client_id" is not null or "quotes"."lead_id" is not null),
	CONSTRAINT "quotes_number_pair_check" CHECK (("quotes"."number_year" is null) = ("quotes"."number_seq" is null))
);
--> statement-breakpoint
CREATE TABLE "service_catalog_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "service_catalog_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"unit" text NOT NULL,
	"unit_label" text,
	"default_price_cents" bigint NOT NULL,
	"billing" text DEFAULT 'once' NOT NULL,
	"included_revision_rounds" smallint,
	"delivery_business_days" smallint,
	"license_defaults" jsonb,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by" bigint,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_catalog_items_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "service_catalog_items_unit_check" CHECK ("service_catalog_items"."unit" in ('diaria', 'meia_diaria', 'hora', 'peca', 'foto_tratada', 'video_editado', 'km', 'pacote_mensal', 'licenca_uso', 'outro')),
	CONSTRAINT "service_catalog_items_billing_check" CHECK ("service_catalog_items"."billing" in ('once', 'monthly')),
	CONSTRAINT "service_catalog_items_price_check" CHECK ("service_catalog_items"."default_price_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "document_sequences" (
	"scope" text NOT NULL,
	"year" smallint NOT NULL,
	"last_value" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_sequences_pkey" PRIMARY KEY("scope","year"),
	CONSTRAINT "document_sequences_scope_check" CHECK ("document_sequences"."scope" in ('quote', 'contract', 'receivable'))
);
--> statement-breakpoint
ALTER TABLE "commercial_events" ADD CONSTRAINT "commercial_events_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_events" ADD CONSTRAINT "commercial_events_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_events" ADD CONSTRAINT "commercial_events_lead_id_commercial_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."commercial_leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_events" ADD CONSTRAINT "commercial_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_leads" ADD CONSTRAINT "commercial_leads_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_leads" ADD CONSTRAINT "commercial_leads_converted_client_id_clients_id_fk" FOREIGN KEY ("converted_client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_leads" ADD CONSTRAINT "commercial_leads_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_links" ADD CONSTRAINT "commercial_links_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_links" ADD CONSTRAINT "commercial_links_quote_version_id_quote_versions_id_fk" FOREIGN KEY ("quote_version_id") REFERENCES "public"."quote_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_links" ADD CONSTRAINT "commercial_links_contract_signer_id_contract_signers_id_fk" FOREIGN KEY ("contract_signer_id") REFERENCES "public"."contract_signers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_links" ADD CONSTRAINT "commercial_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_otp_challenges" ADD CONSTRAINT "commercial_otp_challenges_link_id_commercial_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."commercial_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_otp_challenges" ADD CONSTRAINT "commercial_otp_challenges_quote_version_id_quote_versions_id_fk" FOREIGN KEY ("quote_version_id") REFERENCES "public"."quote_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_otp_challenges" ADD CONSTRAINT "commercial_otp_challenges_contract_signer_id_contract_signers_id_fk" FOREIGN KEY ("contract_signer_id") REFERENCES "public"."contract_signers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_otp_challenges" ADD CONSTRAINT "commercial_otp_challenges_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_settings" ADD CONSTRAINT "commercial_settings_signer_user_id_users_id_fk" FOREIGN KEY ("signer_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commercial_settings" ADD CONSTRAINT "commercial_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_signers" ADD CONSTRAINT "contract_signers_contract_version_id_contract_versions_id_fk" FOREIGN KEY ("contract_version_id") REFERENCES "public"."contract_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_signers" ADD CONSTRAINT "contract_signers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_signers" ADD CONSTRAINT "contract_signers_otp_challenge_id_commercial_otp_challenges_id_fk" FOREIGN KEY ("otp_challenge_id") REFERENCES "public"."commercial_otp_challenges"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_versions" ADD CONSTRAINT "contract_versions_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_versions" ADD CONSTRAINT "contract_versions_author_rights_attested_by_users_id_fk" FOREIGN KEY ("author_rights_attested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contract_versions" ADD CONSTRAINT "contract_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_quote_acceptance_id_quote_acceptances_id_fk" FOREIGN KEY ("quote_acceptance_id") REFERENCES "public"."quote_acceptances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_acceptances" ADD CONSTRAINT "quote_acceptances_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_acceptances" ADD CONSTRAINT "quote_acceptances_quote_version_id_quote_versions_id_fk" FOREIGN KEY ("quote_version_id") REFERENCES "public"."quote_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_acceptances" ADD CONSTRAINT "quote_acceptances_link_id_commercial_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."commercial_links"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_acceptances" ADD CONSTRAINT "quote_acceptances_otp_challenge_id_commercial_otp_challenges_id_fk" FOREIGN KEY ("otp_challenge_id") REFERENCES "public"."commercial_otp_challenges"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_acceptances" ADD CONSTRAINT "quote_acceptances_portal_user_id_users_id_fk" FOREIGN KEY ("portal_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_acceptances" ADD CONSTRAINT "quote_acceptances_reported_by_users_id_fk" FOREIGN KEY ("reported_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_installments" ADD CONSTRAINT "quote_installments_quote_version_id_quote_versions_id_fk" FOREIGN KEY ("quote_version_id") REFERENCES "public"."quote_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_quote_version_id_quote_versions_id_fk" FOREIGN KEY ("quote_version_id") REFERENCES "public"."quote_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_catalog_item_id_service_catalog_items_id_fk" FOREIGN KEY ("catalog_item_id") REFERENCES "public"."service_catalog_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_versions" ADD CONSTRAINT "quote_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_lead_id_commercial_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."commercial_leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_catalog_items" ADD CONSTRAINT "service_catalog_items_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "commercial_events_document_key_seq_unique" ON "commercial_events" USING btree ("document_key","seq");--> statement-breakpoint
CREATE INDEX "commercial_events_quote_id_index" ON "commercial_events" USING btree ("quote_id");--> statement-breakpoint
CREATE INDEX "commercial_events_contract_id_index" ON "commercial_events" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "commercial_events_lead_id_index" ON "commercial_events" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "commercial_events_actor_user_id_index" ON "commercial_events" USING btree ("actor_user_id");--> statement-breakpoint
CREATE INDEX "commercial_leads_status_index" ON "commercial_leads" USING btree ("status");--> statement-breakpoint
CREATE INDEX "commercial_leads_email_lower_index" ON "commercial_leads" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "commercial_leads_owner_user_id_index" ON "commercial_leads" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "commercial_leads_converted_client_id_index" ON "commercial_leads" USING btree ("converted_client_id");--> statement-breakpoint
CREATE INDEX "commercial_leads_created_by_index" ON "commercial_leads" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "commercial_links_quote_id_index" ON "commercial_links" USING btree ("quote_id");--> statement-breakpoint
CREATE INDEX "commercial_links_quote_version_id_index" ON "commercial_links" USING btree ("quote_version_id");--> statement-breakpoint
CREATE INDEX "commercial_links_contract_signer_id_index" ON "commercial_links" USING btree ("contract_signer_id");--> statement-breakpoint
CREATE INDEX "commercial_links_created_by_index" ON "commercial_links" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "commercial_links_expires_at_index" ON "commercial_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "commercial_links_recipient_email_lower_index" ON "commercial_links" USING btree (lower("recipient_email"));--> statement-breakpoint
CREATE INDEX "commercial_otp_challenges_link_id_index" ON "commercial_otp_challenges" USING btree ("link_id");--> statement-breakpoint
CREATE INDEX "commercial_otp_challenges_quote_version_id_index" ON "commercial_otp_challenges" USING btree ("quote_version_id");--> statement-breakpoint
CREATE INDEX "commercial_otp_challenges_contract_signer_id_index" ON "commercial_otp_challenges" USING btree ("contract_signer_id");--> statement-breakpoint
CREATE INDEX "commercial_otp_challenges_requested_by_user_id_index" ON "commercial_otp_challenges" USING btree ("requested_by_user_id");--> statement-breakpoint
CREATE INDEX "commercial_otp_challenges_email_lower_created_at_index" ON "commercial_otp_challenges" USING btree (lower("email"),"created_at");--> statement-breakpoint
CREATE INDEX "commercial_otp_challenges_created_at_index" ON "commercial_otp_challenges" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "commercial_otp_challenges_open_link_id_index" ON "commercial_otp_challenges" USING btree ("link_id") WHERE consumed_at is null and invalidated_at is null and locked_at is null;--> statement-breakpoint
CREATE INDEX "commercial_settings_signer_user_id_index" ON "commercial_settings" USING btree ("signer_user_id");--> statement-breakpoint
CREATE INDEX "commercial_settings_updated_by_index" ON "commercial_settings" USING btree ("updated_by");--> statement-breakpoint
CREATE UNIQUE INDEX "contract_signers_contract_version_id_party_sign_order_unique" ON "contract_signers" USING btree ("contract_version_id","party","sign_order");--> statement-breakpoint
CREATE INDEX "contract_signers_user_id_index" ON "contract_signers" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "contract_signers_otp_challenge_id_index" ON "contract_signers" USING btree ("otp_challenge_id");--> statement-breakpoint
CREATE INDEX "contract_signers_email_lower_index" ON "contract_signers" USING btree (lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "contract_versions_contract_id_version_unique" ON "contract_versions" USING btree ("contract_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "contract_versions_contract_id_draft_unique" ON "contract_versions" USING btree ("contract_id") WHERE status = 'draft';--> statement-breakpoint
CREATE UNIQUE INDEX "contract_versions_contract_id_sent_unique" ON "contract_versions" USING btree ("contract_id") WHERE status = 'sent';--> statement-breakpoint
CREATE INDEX "contract_versions_final_pdf_status_index" ON "contract_versions" USING btree ("final_pdf_status") WHERE final_pdf_status in ('pending', 'failed');--> statement-breakpoint
CREATE INDEX "contract_versions_author_rights_attested_by_index" ON "contract_versions" USING btree ("author_rights_attested_by");--> statement-breakpoint
CREATE INDEX "contract_versions_created_by_index" ON "contract_versions" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "contracts_number_unique" ON "contracts" USING btree ("number_year","number_seq") WHERE number_seq is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "contracts_quote_id_active_unique" ON "contracts" USING btree ("quote_id") WHERE status <> 'canceled';--> statement-breakpoint
CREATE INDEX "contracts_client_id_index" ON "contracts" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "contracts_quote_id_index" ON "contracts" USING btree ("quote_id");--> statement-breakpoint
CREATE INDEX "contracts_quote_acceptance_id_index" ON "contracts" USING btree ("quote_acceptance_id");--> statement-breakpoint
CREATE INDEX "contracts_created_by_index" ON "contracts" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "contracts_status_index" ON "contracts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "quote_acceptances_quote_version_id_index" ON "quote_acceptances" USING btree ("quote_version_id");--> statement-breakpoint
CREATE INDEX "quote_acceptances_link_id_index" ON "quote_acceptances" USING btree ("link_id");--> statement-breakpoint
CREATE INDEX "quote_acceptances_otp_challenge_id_index" ON "quote_acceptances" USING btree ("otp_challenge_id");--> statement-breakpoint
CREATE INDEX "quote_acceptances_portal_user_id_index" ON "quote_acceptances" USING btree ("portal_user_id");--> statement-breakpoint
CREATE INDEX "quote_acceptances_reported_by_index" ON "quote_acceptances" USING btree ("reported_by");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_installments_quote_version_id_seq_unique" ON "quote_installments" USING btree ("quote_version_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_items_quote_version_id_position_unique" ON "quote_items" USING btree ("quote_version_id","position");--> statement-breakpoint
CREATE INDEX "quote_items_catalog_item_id_index" ON "quote_items" USING btree ("catalog_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_versions_quote_id_version_unique" ON "quote_versions" USING btree ("quote_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_versions_quote_id_draft_unique" ON "quote_versions" USING btree ("quote_id") WHERE status = 'draft';--> statement-breakpoint
CREATE UNIQUE INDEX "quote_versions_quote_id_sent_unique" ON "quote_versions" USING btree ("quote_id") WHERE status = 'sent';--> statement-breakpoint
CREATE INDEX "quote_versions_pdf_status_index" ON "quote_versions" USING btree ("pdf_status") WHERE pdf_status in ('pending', 'failed');--> statement-breakpoint
CREATE INDEX "quote_versions_sent_by_index" ON "quote_versions" USING btree ("sent_by");--> statement-breakpoint
CREATE INDEX "quote_versions_created_by_index" ON "quote_versions" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "quotes_number_unique" ON "quotes" USING btree ("number_year","number_seq") WHERE number_seq is not null;--> statement-breakpoint
CREATE INDEX "quotes_client_id_index" ON "quotes" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "quotes_lead_id_index" ON "quotes" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "quotes_owner_user_id_index" ON "quotes" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "quotes_created_by_index" ON "quotes" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "quotes_status_index" ON "quotes" USING btree ("status");--> statement-breakpoint
CREATE INDEX "quotes_sent_expires_at_index" ON "quotes" USING btree ("expires_at") WHERE status = 'sent';--> statement-breakpoint
CREATE INDEX "quotes_status_updated_at_index" ON "quotes" USING btree ("status","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "quotes_billing_released_at_index" ON "quotes" USING btree ("billing_released_at") WHERE billing_released_at is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "service_catalog_items_name_unique" ON "service_catalog_items" USING btree (lower("name")) WHERE archived_at is null;--> statement-breakpoint
CREATE INDEX "service_catalog_items_archived_at_position_index" ON "service_catalog_items" USING btree ("archived_at","position");--> statement-breakpoint
CREATE INDEX "service_catalog_items_created_by_index" ON "service_catalog_items" USING btree ("created_by");--> statement-breakpoint
-- SQL escrito à mão (ESPEC-FASES-2-4, Parte 0, regra 2; G.3.3 e A.6; o snapshot do drizzle não
-- registra trigger, então gerações futuras não tocam aqui). Violação é bug (500 com log, P0001 sem
-- tradução em db-errors.ts): todo caso de uso recusa antes, com 409 e texto próprio. Nenhum
-- trigger de DELETE: a cascata da exclusão LGPD passa.
--
-- Peça comum: as colunas que mudaram de forma proibida entre OLD e NEW. A comparação é pela linha
-- inteira menos as colunas livres (coluna nova num ALTER futuro já nasce congelada, como no
-- comprovante da galeria). `set_once` só passa de nulo para um valor (caminho e hash do PDF,
-- gravados uma vez); `nullable` são chaves estrangeiras ON DELETE SET NULL, que o próprio banco
-- anula quando o usuário, o desafio ou o link somem (exclusão LGPD das pessoas do cliente, limpeza
-- de 30 dias dos desafios): podem virar nulas, nunca outro valor.
CREATE FUNCTION "recjota_frozen_row_changes"(
  old_row jsonb,
  new_row jsonb,
  mutable text[],
  set_once text[],
  nullable text[]
) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  col text;
  bad text[] := ARRAY[]::text[];
BEGIN
  FOREACH col IN ARRAY set_once LOOP
    IF (old_row -> col) <> 'null'::jsonb AND (new_row -> col) IS DISTINCT FROM (old_row -> col) THEN
      bad := bad || col;
    END IF;
  END LOOP;
  FOREACH col IN ARRAY nullable LOOP
    IF (new_row -> col) IS DISTINCT FROM (old_row -> col) AND (new_row -> col) <> 'null'::jsonb THEN
      bad := bad || col;
    END IF;
  END LOOP;
  SELECT bad || coalesce(array_agg(k ORDER BY k), ARRAY[]::text[]) INTO bad
    FROM jsonb_object_keys(new_row - mutable - set_once - nullable) AS k
   WHERE (new_row -> k) IS DISTINCT FROM (old_row -> k);
  RETURN bad;
END;
$$;--> statement-breakpoint
-- Funções genéricas de imutabilidade (A.6), usadas pela trilha comercial (Fase 3) e pela trilha
-- financeira (Fase 4). Sem argumento, recusa todo UPDATE; com argumentos, são as chaves
-- estrangeiras ON DELETE SET NULL que o banco pode anular (e nada mais muda).
CREATE FUNCTION "recjota_forbid_update"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text[];
BEGIN
  IF TG_NARGS = 0 THEN
    RAISE EXCEPTION 'Registro só de inclusão: % não aceita alteração.', TG_TABLE_NAME
      USING ERRCODE = 'P0001';
  END IF;
  bad := recjota_frozen_row_changes(to_jsonb(OLD), to_jsonb(NEW), ARRAY[]::text[], ARRAY[]::text[], TG_ARGV);
  IF cardinality(bad) > 0 THEN
    RAISE EXCEPTION 'Registro só de inclusão: % não aceita alteração (%).', TG_TABLE_NAME, array_to_string(bad, ', ')
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "recjota_forbid_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Registro só de inclusão: % não aceita exclusão.', TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END;
$$;--> statement-breakpoint
-- Token de concorrência das edições da agência (A.3, item 8): todo UPDATE soma 1, venha de onde
-- vier (o valor que o UPDATE tentar gravar é ignorado), no molde de posts_bump_lock_version.
CREATE FUNCTION "commercial_bump_lock_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.lock_version := OLD.lock_version + 1;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "commercial_settings_bump_lock_version" BEFORE UPDATE ON "commercial_settings" FOR EACH ROW EXECUTE FUNCTION "commercial_bump_lock_version"();--> statement-breakpoint
CREATE TRIGGER "service_catalog_items_bump_lock_version" BEFORE UPDATE ON "service_catalog_items" FOR EACH ROW EXECUTE FUNCTION "commercial_bump_lock_version"();--> statement-breakpoint
CREATE TRIGGER "commercial_leads_bump_lock_version" BEFORE UPDATE ON "commercial_leads" FOR EACH ROW EXECUTE FUNCTION "commercial_bump_lock_version"();--> statement-breakpoint
CREATE TRIGGER "quotes_bump_lock_version" BEFORE UPDATE ON "quotes" FOR EACH ROW EXECUTE FUNCTION "commercial_bump_lock_version"();--> statement-breakpoint
CREATE TRIGGER "contracts_bump_lock_version" BEFORE UPDATE ON "contracts" FOR EACH ROW EXECUTE FUNCTION "commercial_bump_lock_version"();--> statement-breakpoint
-- Versão do orçamento congelada no envio (frozen_at): só a situação, a substituição e o PDF
-- (status e erro livres; caminho e hash uma vez só) mudam. Sempre soma lock_version.
CREATE FUNCTION "quote_versions_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text[];
BEGIN
  NEW.lock_version := OLD.lock_version + 1;
  IF OLD.frozen_at IS NOT NULL THEN
    bad := recjota_frozen_row_changes(
      to_jsonb(OLD), to_jsonb(NEW),
      ARRAY['status', 'superseded_at', 'pdf_status', 'pdf_error', 'lock_version', 'updated_at'],
      ARRAY['pdf_path', 'pdf_sha256'],
      ARRAY['sent_by', 'created_by']);
    IF cardinality(bad) > 0 THEN
      RAISE EXCEPTION 'Versão de orçamento enviada não muda (%).', array_to_string(bad, ', ')
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "quote_versions_guard" BEFORE UPDATE ON "quote_versions" FOR EACH ROW EXECUTE FUNCTION "quote_versions_guard"();--> statement-breakpoint
-- Versão do contrato congelada no envio para assinatura: além do PDF enviado, o PDF final
-- (final_pdf_*), a conclusão (completed_at, uma vez) e a anulação na correção (void_reason).
CREATE FUNCTION "contract_versions_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text[];
BEGIN
  NEW.lock_version := OLD.lock_version + 1;
  IF OLD.frozen_at IS NOT NULL THEN
    bad := recjota_frozen_row_changes(
      to_jsonb(OLD), to_jsonb(NEW),
      ARRAY['status', 'superseded_at', 'void_reason', 'pdf_status', 'pdf_error',
            'final_pdf_status', 'final_pdf_error', 'lock_version', 'updated_at'],
      ARRAY['pdf_path', 'pdf_sha256', 'final_pdf_path', 'final_pdf_sha256', 'completed_at'],
      ARRAY['created_by', 'author_rights_attested_by']);
    IF cardinality(bad) > 0 THEN
      RAISE EXCEPTION 'Versão de contrato enviada não muda (%).', array_to_string(bad, ', ')
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "contract_versions_guard" BEFORE UPDATE ON "contract_versions" FOR EACH ROW EXECUTE FUNCTION "contract_versions_guard"();--> statement-breakpoint
-- Itens e parcelas de versão congelada: nada entra, muda ou sai. A exceção é a cascata (DELETE
-- disparado de dentro de outro trigger, pg_trigger_depth() > 1: exclusão do orçamento ou do
-- cliente) e as chaves ON DELETE SET NULL passadas como argumento (o item do catálogo apagado).
CREATE FUNCTION "quote_version_children_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    IF EXISTS (SELECT 1 FROM quote_versions WHERE id = OLD.quote_version_id AND frozen_at IS NOT NULL) THEN
      RAISE EXCEPTION '% de versão de orçamento enviada não muda.', TG_TABLE_NAME
        USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    bad := recjota_frozen_row_changes(to_jsonb(OLD), to_jsonb(NEW), ARRAY[]::text[], ARRAY[]::text[],
      coalesce(TG_ARGV, ARRAY[]::text[]));
    IF cardinality(bad) = 0 THEN
      RETURN NEW;
    END IF;
    IF EXISTS (SELECT 1 FROM quote_versions WHERE id = OLD.quote_version_id AND frozen_at IS NOT NULL) THEN
      RAISE EXCEPTION '% de versão de orçamento enviada não muda (%).', TG_TABLE_NAME, array_to_string(bad, ', ')
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM quote_versions WHERE id = NEW.quote_version_id AND frozen_at IS NOT NULL) THEN
    RAISE EXCEPTION '% de versão de orçamento enviada não muda.', TG_TABLE_NAME
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "quote_items_guard" BEFORE INSERT OR UPDATE OR DELETE ON "quote_items" FOR EACH ROW EXECUTE FUNCTION "quote_version_children_guard"('catalog_item_id');--> statement-breakpoint
CREATE TRIGGER "quote_installments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "quote_installments" FOR EACH ROW EXECUTE FUNCTION "quote_version_children_guard"();--> statement-breakpoint
-- Aceite (evidência imutável desde a gravação): só o comprovante em PDF (situação livre; caminho e
-- hash uma vez só) e as referências que o banco anula.
CREATE FUNCTION "quote_acceptances_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text[];
BEGIN
  bad := recjota_frozen_row_changes(
    to_jsonb(OLD), to_jsonb(NEW),
    ARRAY['receipt_pdf_status'],
    ARRAY['receipt_pdf_path', 'receipt_pdf_sha256'],
    ARRAY['link_id', 'otp_challenge_id', 'portal_user_id', 'reported_by']);
  IF cardinality(bad) > 0 THEN
    RAISE EXCEPTION 'O aceite do orçamento é um comprovante imutável (%).', array_to_string(bad, ', ')
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "quote_acceptances_guard" BEFORE UPDATE ON "quote_acceptances" FOR EACH ROW EXECUTE FUNCTION "quote_acceptances_guard"();--> statement-breakpoint
-- Signatário que já assinou (signed_at preenchido): só a anulação na correção (status signed →
-- voided e voided_at uma vez) e as referências que o banco anula; a assinatura em si fica.
CREATE FUNCTION "contract_signers_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text[];
BEGIN
  IF OLD.signed_at IS NULL THEN
    RETURN NEW;
  END IF;
  bad := recjota_frozen_row_changes(
    to_jsonb(OLD), to_jsonb(NEW),
    ARRAY['status', 'updated_at'],
    ARRAY['voided_at'],
    ARRAY['user_id', 'otp_challenge_id']);
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'signed' AND NEW.status = 'voided') THEN
    bad := bad || 'status'::text;
  END IF;
  IF cardinality(bad) > 0 THEN
    RAISE EXCEPTION 'Assinatura registrada não muda (%).', array_to_string(bad, ', ')
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "contract_signers_guard" BEFORE UPDATE ON "contract_signers" FOR EACH ROW EXECUTE FUNCTION "contract_signers_guard"();--> statement-breakpoint
-- Trilha comercial: só inclusão. O autor (actor_user_id, ON DELETE SET NULL) pode ser anulado pelo
-- banco quando a pessoa é removida; o hash da cadeia não depende dele (actor_label fica).
CREATE TRIGGER "commercial_events_forbid_update" BEFORE UPDATE ON "commercial_events" FOR EACH ROW EXECUTE FUNCTION "recjota_forbid_update"('actor_user_id');
