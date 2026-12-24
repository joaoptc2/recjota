ALTER TABLE "commercial_leads" ADD COLUMN "trail_seq" integer;--> statement-breakpoint
ALTER TABLE "commercial_leads" ADD COLUMN "trail_hash" text;--> statement-breakpoint
ALTER TABLE "contracts" ADD COLUMN "trail_seq" integer;--> statement-breakpoint
ALTER TABLE "contracts" ADD COLUMN "trail_hash" text;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "trail_seq" integer;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "trail_hash" text;--> statement-breakpoint
-- SQL escrito à mão (passo C16: correções da revisão adversarial da Fase 3, achados C15-02 e
-- C15-03). Violação é bug (500 com log, P0001): nenhum caso de uso apaga prova nem escreve a
-- cabeça da trilha.
--
-- 1. Cabeça da trilha (C15-02). O banco grava em quotes/contracts/commercial_leads o seq e o hash
-- do último evento do documento, a cada inclusão em commercial_events. A conferência da trilha
-- (verifyCommercialTrail) exige que o último evento bata com a cabeça: apagar o fim da trilha
-- deixa de passar despercebido. O evento só avança a cabeça do próprio documento (a chave
-- "quote:<ulid>" com o ulid da linha) e na ordem (seq = cabeça + 1); fora disso a cabeça fica e a
-- trilha aparece alterada.
UPDATE "quotes" AS q SET "trail_seq" = e."seq", "trail_hash" = e."hash"
  FROM (SELECT DISTINCT ON ("document_key") "document_key", "seq", "hash" FROM "commercial_events"
        ORDER BY "document_key", "seq" DESC) AS e
 WHERE e."document_key" = 'quote:' || q."ulid";--> statement-breakpoint
UPDATE "contracts" AS c SET "trail_seq" = e."seq", "trail_hash" = e."hash"
  FROM (SELECT DISTINCT ON ("document_key") "document_key", "seq", "hash" FROM "commercial_events"
        ORDER BY "document_key", "seq" DESC) AS e
 WHERE e."document_key" = 'contract:' || c."ulid";--> statement-breakpoint
UPDATE "commercial_leads" AS l SET "trail_seq" = e."seq", "trail_hash" = e."hash"
  FROM (SELECT DISTINCT ON ("document_key") "document_key", "seq", "hash" FROM "commercial_events"
        ORDER BY "document_key", "seq" DESC) AS e
 WHERE e."document_key" = 'lead:' || l."ulid";--> statement-breakpoint
CREATE FUNCTION "commercial_events_advance_head"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.document_key LIKE 'quote:%' THEN
    UPDATE quotes SET trail_seq = NEW.seq, trail_hash = NEW.hash
     WHERE id = NEW.quote_id AND 'quote:' || ulid = NEW.document_key
       AND coalesce(trail_seq, 0) = NEW.seq - 1;
  ELSIF NEW.document_key LIKE 'contract:%' THEN
    UPDATE contracts SET trail_seq = NEW.seq, trail_hash = NEW.hash
     WHERE id = NEW.contract_id AND 'contract:' || ulid = NEW.document_key
       AND coalesce(trail_seq, 0) = NEW.seq - 1;
  ELSIF NEW.document_key LIKE 'lead:%' THEN
    UPDATE commercial_leads SET trail_seq = NEW.seq, trail_hash = NEW.hash
     WHERE id = NEW.lead_id AND 'lead:' || ulid = NEW.document_key
       AND coalesce(trail_seq, 0) = NEW.seq - 1;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "commercial_events_advance_head" AFTER INSERT ON "commercial_events" FOR EACH ROW EXECUTE FUNCTION "commercial_events_advance_head"();--> statement-breakpoint
-- O token de concorrência dos três documentos passa a ignorar o avanço da cabeça (senão cada
-- evento somaria 1 ao lock_version e a tela aberta levaria 409 sem ninguém ter editado). A cabeça
-- só muda de dentro do gatilho da trilha (pg_trigger_depth() > 1): um UPDATE direto é recusado.
CREATE FUNCTION "commercial_document_bump_lock_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.trail_seq IS DISTINCT FROM OLD.trail_seq OR NEW.trail_hash IS DISTINCT FROM OLD.trail_hash THEN
    IF pg_trigger_depth() < 2 THEN
      RAISE EXCEPTION 'A cabeça da trilha de % só muda pelo banco, a cada evento.', TG_TABLE_NAME
        USING ERRCODE = 'P0001';
    END IF;
    IF (to_jsonb(NEW) - 'trail_seq' - 'trail_hash') = (to_jsonb(OLD) - 'trail_seq' - 'trail_hash') THEN
      RETURN NEW;
    END IF;
  END IF;
  NEW.lock_version := OLD.lock_version + 1;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER "quotes_bump_lock_version" ON "quotes";--> statement-breakpoint
CREATE TRIGGER "quotes_bump_lock_version" BEFORE UPDATE ON "quotes" FOR EACH ROW EXECUTE FUNCTION "commercial_document_bump_lock_version"();--> statement-breakpoint
DROP TRIGGER "contracts_bump_lock_version" ON "contracts";--> statement-breakpoint
CREATE TRIGGER "contracts_bump_lock_version" BEFORE UPDATE ON "contracts" FOR EACH ROW EXECUTE FUNCTION "commercial_document_bump_lock_version"();--> statement-breakpoint
DROP TRIGGER "commercial_leads_bump_lock_version" ON "commercial_leads";--> statement-breakpoint
CREATE TRIGGER "commercial_leads_bump_lock_version" BEFORE UPDATE ON "commercial_leads" FOR EACH ROW EXECUTE FUNCTION "commercial_document_bump_lock_version"();--> statement-breakpoint
-- 2. Prova não sai por DELETE direto (C15-03). A 0009 só tinha guardas de UPDATE: DELETE seguido de
-- INSERT trocava o aceite, e o fim da trilha sumia sem aviso. Agora a trilha e o aceite nunca saem
-- por DELETE direto; versão congelada, signatário que assinou e documento já numerado também não.
-- A exceção é a cascata (DELETE disparado de dentro de outro trigger, pg_trigger_depth() > 1): a
-- exclusão LGPD do cliente ou do contato, e o rascunho nunca enviado que é descartado. Com
-- argumento, a coluna que, preenchida, protege a linha (frozen_at, signed_at, number_seq); sem
-- argumento, toda linha é protegida.
CREATE FUNCTION "commercial_forbid_direct_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  IF TG_NARGS = 0 OR (to_jsonb(OLD) -> TG_ARGV[0]) <> 'null'::jsonb THEN
    RAISE EXCEPTION 'Registro de prova: % não aceita exclusão direta (só sai com a exclusão LGPD do cliente ou do contato).', TG_TABLE_NAME
      USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "commercial_events_forbid_delete" BEFORE DELETE ON "commercial_events" FOR EACH ROW EXECUTE FUNCTION "commercial_forbid_direct_delete"();--> statement-breakpoint
CREATE TRIGGER "quote_acceptances_forbid_delete" BEFORE DELETE ON "quote_acceptances" FOR EACH ROW EXECUTE FUNCTION "commercial_forbid_direct_delete"();--> statement-breakpoint
CREATE TRIGGER "quote_versions_forbid_delete" BEFORE DELETE ON "quote_versions" FOR EACH ROW EXECUTE FUNCTION "commercial_forbid_direct_delete"('frozen_at');--> statement-breakpoint
CREATE TRIGGER "contract_versions_forbid_delete" BEFORE DELETE ON "contract_versions" FOR EACH ROW EXECUTE FUNCTION "commercial_forbid_direct_delete"('frozen_at');--> statement-breakpoint
CREATE TRIGGER "contract_signers_forbid_delete" BEFORE DELETE ON "contract_signers" FOR EACH ROW EXECUTE FUNCTION "commercial_forbid_direct_delete"('signed_at');--> statement-breakpoint
CREATE TRIGGER "quotes_forbid_delete" BEFORE DELETE ON "quotes" FOR EACH ROW EXECUTE FUNCTION "commercial_forbid_direct_delete"('number_seq');--> statement-breakpoint
CREATE TRIGGER "contracts_forbid_delete" BEFORE DELETE ON "contracts" FOR EACH ROW EXECUTE FUNCTION "commercial_forbid_direct_delete"('number_seq');
