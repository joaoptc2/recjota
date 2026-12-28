ALTER TABLE "quote_items" DROP CONSTRAINT "quote_items_unit_check";--> statement-breakpoint
ALTER TABLE "service_catalog_items" DROP CONSTRAINT "service_catalog_items_unit_check";--> statement-breakpoint
ALTER TABLE "finance_events" DROP CONSTRAINT "finance_events_event_check";--> statement-breakpoint
ALTER TABLE "finance_events" DROP CONSTRAINT "finance_events_source_check";--> statement-breakpoint
ALTER TABLE "gallery_events" DROP CONSTRAINT "gallery_events_kind_check";--> statement-breakpoint
ALTER TABLE "quote_items" ADD COLUMN "photos_included" integer;--> statement-breakpoint
ALTER TABLE "quote_items" ADD COLUMN "extra_photo_cents" bigint;--> statement-breakpoint
ALTER TABLE "service_catalog_items" ADD COLUMN "photos_included" integer;--> statement-breakpoint
ALTER TABLE "service_catalog_items" ADD COLUMN "extra_photo_cents" bigint;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD COLUMN "gallery_id" bigint;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD COLUMN "gallery_submission_id" bigint;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "package_source" text DEFAULT 'custom' NOT NULL;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "package_catalog_item_id" bigint;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "package_contract_id" bigint;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "package_name" text;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "package_price_cents" bigint;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "retention_hold" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "raw_purge_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "delivered_purge_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "purge_notice_stage" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "raw_purged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "delivered_purged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_gallery_submission_id_gallery_submissions_id_fk" FOREIGN KEY ("gallery_submission_id") REFERENCES "public"."gallery_submissions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_package_catalog_item_id_service_catalog_items_id_fk" FOREIGN KEY ("package_catalog_item_id") REFERENCES "public"."service_catalog_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_package_contract_id_contracts_id_fk" FOREIGN KEY ("package_contract_id") REFERENCES "public"."contracts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_entries_gallery_id_index" ON "finance_entries" USING btree ("gallery_id");--> statement-breakpoint
CREATE INDEX "finance_entries_gallery_submission_id_index" ON "finance_entries" USING btree ("gallery_submission_id");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_entries_gallery_submission_id_unique" ON "finance_entries" USING btree ("gallery_submission_id") WHERE gallery_submission_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_entries_gallery_open_extras_unique" ON "finance_entries" USING btree ("gallery_id") WHERE gallery_id is not null and status = 'open';--> statement-breakpoint
CREATE INDEX "galleries_package_catalog_item_id_index" ON "galleries" USING btree ("package_catalog_item_id");--> statement-breakpoint
CREATE INDEX "galleries_package_contract_id_index" ON "galleries" USING btree ("package_contract_id");--> statement-breakpoint
CREATE INDEX "galleries_raw_purge_due_index" ON "galleries" USING btree ("raw_purge_after") WHERE "galleries"."raw_purged_at" is null and "galleries"."raw_purge_after" is not null;--> statement-breakpoint
CREATE INDEX "galleries_delivered_purge_due_index" ON "galleries" USING btree ("delivered_purge_after") WHERE "galleries"."delivered_purged_at" is null and "galleries"."delivered_purge_after" is not null;--> statement-breakpoint
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_photo_package_check" CHECK (("quote_items"."unit" = 'pacote_fotos') = ("quote_items"."photos_included" is not null) and ("quote_items"."photos_included" is null or "quote_items"."photos_included" between 1 and 1000) and ("quote_items"."extra_photo_cents" is null or ("quote_items"."unit" = 'pacote_fotos' and "quote_items"."extra_photo_cents" between 0 and 1000000)));--> statement-breakpoint
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_unit_check" CHECK ("quote_items"."unit" in ('diaria', 'meia_diaria', 'hora', 'peca', 'foto_tratada', 'video_editado', 'km', 'pacote_mensal', 'licenca_uso', 'outro', 'pacote_fotos'));--> statement-breakpoint
ALTER TABLE "service_catalog_items" ADD CONSTRAINT "service_catalog_items_photo_package_check" CHECK (("service_catalog_items"."unit" = 'pacote_fotos') = ("service_catalog_items"."photos_included" is not null) and ("service_catalog_items"."photos_included" is null or "service_catalog_items"."photos_included" between 1 and 1000) and ("service_catalog_items"."extra_photo_cents" is null or ("service_catalog_items"."unit" = 'pacote_fotos' and "service_catalog_items"."extra_photo_cents" between 0 and 1000000)));--> statement-breakpoint
ALTER TABLE "service_catalog_items" ADD CONSTRAINT "service_catalog_items_unit_check" CHECK ("service_catalog_items"."unit" in ('diaria', 'meia_diaria', 'hora', 'peca', 'foto_tratada', 'video_editado', 'km', 'pacote_mensal', 'licenca_uso', 'outro', 'pacote_fotos'));--> statement-breakpoint
ALTER TABLE "finance_entries" ADD CONSTRAINT "finance_entries_gallery_check" CHECK (("finance_entries"."gallery_id" is null and "finance_entries"."gallery_submission_id" is null) or "finance_entries"."direction" = 'receivable');--> statement-breakpoint
ALTER TABLE "finance_events" ADD CONSTRAINT "finance_events_event_check" CHECK ("finance_events"."event" in ('created', 'updated', 'amount_changed', 'due_date_changed', 'payment_registered', 'payment_voided', 'canceled', 'reopened', 'recurrence_created', 'recurrence_adjusted', 'recurrence_paused', 'recurrence_resumed', 'recurrence_ended', 'invoice_registered', 'invoice_canceled', 'invoice_waived', 'file_added', 'file_removed', 'opening_balance_changed', 'pix_key_changed', 'tax_rate_changed', 'client_erased', 'restored_after_backup', 'materialized_from_quote', 'materialized_from_gallery'));--> statement-breakpoint
ALTER TABLE "finance_events" ADD CONSTRAINT "finance_events_source_check" CHECK ("finance_events"."source" in ('painel', 'portal', 'link', 'rotina', 'cli', 'restauracao', 'galeria'));--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_package_source_check" CHECK ("galleries"."package_source" in ('custom', 'catalog', 'contract'));--> statement-breakpoint
ALTER TABLE "gallery_events" ADD CONSTRAINT "gallery_events_kind_check" CHECK ("gallery_events"."kind" in ('opened', 'pin_failed', 'link_locked', 'link_issued', 'link_revoked', 'published', 'submitted', 'reopened', 'selection_registered', 'released', 'extras_paid', 'downloaded_item', 'zip_requested', 'zip_downloaded', 'closed', 'reactivated', 'reminder_sent', 'deadline_passed', 'deadline_extended', 'extras_billed', 'media_purged'));