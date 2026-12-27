CREATE TABLE "client_compliance_profiles" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "client_compliance_profiles_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"area" text DEFAULT 'unset' NOT NULL,
	"identity_kind" text,
	"responsible_name" text,
	"crm_number" text,
	"crm_state" text,
	"specialty" text,
	"rqe_number" text,
	"establishment_crm_number" text,
	"identification_placement" text DEFAULT 'each_piece' NOT NULL,
	"bio_checked_at" timestamp with time zone,
	"bio_checked_by" bigint,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_compliance_profiles_client_id_unique" UNIQUE("client_id"),
	CONSTRAINT "client_compliance_profiles_area_check" CHECK ("client_compliance_profiles"."area" in ('unset', 'medical', 'non_medical')),
	CONSTRAINT "client_compliance_profiles_identity_kind_check" CHECK ("client_compliance_profiles"."identity_kind" in ('physician', 'establishment')),
	CONSTRAINT "client_compliance_profiles_identification_placement_check" CHECK ("client_compliance_profiles"."identification_placement" in ('each_piece', 'profile_bio')),
	CONSTRAINT "client_compliance_profiles_uf_format_check" CHECK ("client_compliance_profiles"."crm_state" is null or "client_compliance_profiles"."crm_state" ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
CREATE TABLE "post_compliance_checks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "post_compliance_checks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"post_id" bigint NOT NULL,
	"post_version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"content_sha256" text NOT NULL,
	"identification_placement" text NOT NULL,
	"answers" jsonb NOT NULL,
	"detected_terms" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"media_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confirmed_by" bigint,
	"confirmed_by_name" text,
	"confirmed_at" timestamp with time zone,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_compliance_checks_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "post_compliance_checks_status_check" CHECK ("post_compliance_checks"."status" in ('draft', 'confirmed')),
	CONSTRAINT "post_compliance_checks_identification_placement_check" CHECK ("post_compliance_checks"."identification_placement" in ('each_piece', 'profile_bio')),
	CONSTRAINT "post_compliance_checks_version_check" CHECK ("post_compliance_checks"."post_version" >= 1),
	CONSTRAINT "post_compliance_checks_confirmed_pair_check" CHECK (("post_compliance_checks"."status" = 'confirmed') = ("post_compliance_checks"."confirmed_at" is not null and "post_compliance_checks"."confirmed_by_name" is not null))
);
--> statement-breakpoint
CREATE TABLE "image_consent_media" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "image_consent_media_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"image_consent_id" bigint NOT NULL,
	"media_asset_id" bigint NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "image_consent_media_consent_media_unique" UNIQUE("image_consent_id","media_asset_id")
);
--> statement-breakpoint
CREATE TABLE "image_consent_post_takedowns" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "image_consent_post_takedowns_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"image_consent_id" bigint NOT NULL,
	"post_id" bigint NOT NULL,
	"acknowledged_by" bigint,
	"acknowledged_by_name" text NOT NULL,
	"acknowledged_at" timestamp with time zone NOT NULL,
	"note" text,
	CONSTRAINT "image_consent_post_takedowns_consent_post_unique" UNIQUE("image_consent_id","post_id")
);
--> statement-breakpoint
CREATE TABLE "image_consents" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "image_consents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ulid" text NOT NULL,
	"client_id" bigint NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_name_encrypted" text NOT NULL,
	"subject_is_minor" boolean DEFAULT false NOT NULL,
	"guardian_name_encrypted" text,
	"purpose" text NOT NULL,
	"channels" jsonb NOT NULL,
	"signed_on" date NOT NULL,
	"valid_until" date,
	"file_path" text,
	"file_mime" text,
	"file_size" bigint,
	"file_sha256" text,
	"revoked_at" timestamp with time zone,
	"revoked_by" bigint,
	"revocation_note" text,
	"expiry_warned_at" timestamp with time zone,
	"expired_processed_at" timestamp with time zone,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "image_consents_ulid_unique" UNIQUE("ulid"),
	CONSTRAINT "image_consents_subject_kind_check" CHECK ("image_consents"."subject_kind" in ('patient', 'staff', 'other')),
	CONSTRAINT "image_consents_minor_guardian_check" CHECK (not "image_consents"."subject_is_minor" or "image_consents"."guardian_name_encrypted" is not null),
	CONSTRAINT "image_consents_channels_array_check" CHECK (jsonb_typeof("image_consents"."channels") = 'array' and jsonb_array_length("image_consents"."channels") > 0),
	CONSTRAINT "image_consents_valid_range_check" CHECK ("image_consents"."valid_until" is null or "image_consents"."valid_until" >= "image_consents"."signed_on"),
	CONSTRAINT "image_consents_file_set_check" CHECK (("image_consents"."file_path" is null and "image_consents"."file_mime" is null and "image_consents"."file_size" is null and "image_consents"."file_sha256" is null) or ("image_consents"."file_path" is not null and "image_consents"."file_mime" is not null and "image_consents"."file_size" is not null and "image_consents"."file_sha256" is not null))
);
--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "declaration_text" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "patient_presence" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "patient_presence_set_by" bigint;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "patient_presence_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "client_compliance_profiles" ADD CONSTRAINT "client_compliance_profiles_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_compliance_profiles" ADD CONSTRAINT "client_compliance_profiles_bio_checked_by_users_id_fk" FOREIGN KEY ("bio_checked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_compliance_profiles" ADD CONSTRAINT "client_compliance_profiles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_compliance_checks" ADD CONSTRAINT "post_compliance_checks_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_compliance_checks" ADD CONSTRAINT "post_compliance_checks_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_compliance_checks" ADD CONSTRAINT "post_compliance_checks_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_compliance_checks" ADD CONSTRAINT "post_compliance_checks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consent_media" ADD CONSTRAINT "image_consent_media_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consent_media" ADD CONSTRAINT "image_consent_media_image_consent_id_image_consents_id_fk" FOREIGN KEY ("image_consent_id") REFERENCES "public"."image_consents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consent_media" ADD CONSTRAINT "image_consent_media_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consent_media" ADD CONSTRAINT "image_consent_media_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consent_post_takedowns" ADD CONSTRAINT "image_consent_post_takedowns_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consent_post_takedowns" ADD CONSTRAINT "image_consent_post_takedowns_image_consent_id_image_consents_id_fk" FOREIGN KEY ("image_consent_id") REFERENCES "public"."image_consents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consent_post_takedowns" ADD CONSTRAINT "image_consent_post_takedowns_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consent_post_takedowns" ADD CONSTRAINT "image_consent_post_takedowns_acknowledged_by_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consents" ADD CONSTRAINT "image_consents_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consents" ADD CONSTRAINT "image_consents_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_consents" ADD CONSTRAINT "image_consents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_compliance_profiles_bio_checked_by_index" ON "client_compliance_profiles" USING btree ("bio_checked_by");--> statement-breakpoint
CREATE INDEX "client_compliance_profiles_created_by_index" ON "client_compliance_profiles" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "post_compliance_checks_one_draft_unique" ON "post_compliance_checks" USING btree ("post_id") WHERE "post_compliance_checks"."status" = 'draft';--> statement-breakpoint
CREATE INDEX "post_compliance_checks_post_id_created_at_index" ON "post_compliance_checks" USING btree ("post_id","created_at");--> statement-breakpoint
CREATE INDEX "post_compliance_checks_client_id_index" ON "post_compliance_checks" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "post_compliance_checks_confirmed_by_index" ON "post_compliance_checks" USING btree ("confirmed_by");--> statement-breakpoint
CREATE INDEX "post_compliance_checks_created_by_index" ON "post_compliance_checks" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "image_consent_media_client_id_index" ON "image_consent_media" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "image_consent_media_media_asset_id_index" ON "image_consent_media" USING btree ("media_asset_id");--> statement-breakpoint
CREATE INDEX "image_consent_media_created_by_index" ON "image_consent_media" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "image_consent_post_takedowns_client_id_index" ON "image_consent_post_takedowns" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "image_consent_post_takedowns_post_id_index" ON "image_consent_post_takedowns" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "image_consent_post_takedowns_acknowledged_by_index" ON "image_consent_post_takedowns" USING btree ("acknowledged_by");--> statement-breakpoint
CREATE INDEX "image_consents_client_id_created_at_index" ON "image_consents" USING btree ("client_id","created_at");--> statement-breakpoint
CREATE INDEX "image_consents_client_id_revoked_at_index" ON "image_consents" USING btree ("client_id","revoked_at");--> statement-breakpoint
CREATE INDEX "image_consents_revoked_by_index" ON "image_consents" USING btree ("revoked_by");--> statement-breakpoint
CREATE INDEX "image_consents_created_by_index" ON "image_consents" USING btree ("created_by");--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_patient_presence_set_by_users_id_fk" FOREIGN KEY ("patient_presence_set_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_assets_patient_presence_set_by_index" ON "media_assets" USING btree ("patient_presence_set_by");--> statement-breakpoint
CREATE INDEX "media_assets_client_patient_idx" ON "media_assets" USING btree ("client_id","patient_presence");--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_patient_presence_check" CHECK ("media_assets"."patient_presence" in ('unknown', 'none', 'anonymized', 'recognizable'));--> statement-breakpoint
-- SQL escrito à mão (ESPEC-FASE-5, B.3; o snapshot do drizzle não registra gatilho, então gerações
-- futuras não tocam aqui). Violação é bug (500 com log, P0001 sem tradução em db-errors.ts): os
-- casos de uso da C1/C2 recusam antes, com texto próprio. Nenhum gatilho de DELETE: a cascata da
-- exclusão do post, do termo e do cliente (LGPD) passa.
--
-- Conferência confirmada é prova (CFM-D5 a CFM-D7): nada muda nem volta a rascunho. Só as chaves
-- ON DELETE SET NULL (`confirmed_by`, `created_by`) podem virar nulas quando a pessoa some.
-- Usa `recjota_frozen_row_changes` (drizzle/0009_comercial.sql).
CREATE FUNCTION "post_compliance_checks_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text[];
BEGIN
  IF OLD.status = 'confirmed' THEN
    bad := recjota_frozen_row_changes(
      to_jsonb(OLD), to_jsonb(NEW),
      ARRAY[]::text[],
      ARRAY[]::text[],
      ARRAY['confirmed_by', 'created_by']);
    IF cardinality(bad) > 0 THEN
      RAISE EXCEPTION 'Conferência confirmada não muda (%).', array_to_string(bad, ', ')
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "post_compliance_checks_frozen" BEFORE UPDATE ON "post_compliance_checks" FOR EACH ROW EXECUTE FUNCTION "post_compliance_checks_frozen"();--> statement-breakpoint
-- Termo, mídia e vínculo do mesmo cliente (revisão adversarial da frente C): um termo nunca cobre
-- mídia de outro cliente, nem por bug de caso de uso. Lê as duas linhas pela chave (o caso de uso já
-- as travou na ordem da A.8: mídia → termo → vínculo).
CREATE FUNCTION "image_consent_media_same_client"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  consent_client bigint;
  media_client bigint;
BEGIN
  SELECT client_id INTO consent_client FROM image_consents WHERE id = NEW.image_consent_id;
  SELECT client_id INTO media_client FROM media_assets WHERE id = NEW.media_asset_id;
  IF consent_client IS DISTINCT FROM NEW.client_id OR media_client IS DISTINCT FROM NEW.client_id THEN
    RAISE EXCEPTION 'Termo e mídia precisam ser do mesmo cliente do vínculo.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "image_consent_media_same_client" BEFORE INSERT OR UPDATE ON "image_consent_media" FOR EACH ROW EXECUTE FUNCTION "image_consent_media_same_client"();
