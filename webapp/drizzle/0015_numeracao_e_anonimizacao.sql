-- SQL escrito à mão (revisão V11 do papel de runtime, achados V11-04 e V11-02). Sem mudança de
-- schema TS: funções e gatilhos. Violação é bug (500 com log, P0001): nenhum caso de uso numera um
-- documento com ligações incoerentes, anonimiza título fora da exclusão LGPD nem desfaz a
-- anonimização.
--
-- 1. Numeração coerente (V11-04). A guarda da 0013 só prendia o documento depois de numerado: as
-- ligações postas no rascunho valiam para sempre. Um orçamento com cliente e com um contato que não
-- virou esse cliente (a quotes_party_check aceita os dois) era numerado, aceito e ganhava contrato
-- assinado; apagar o contato (livre, porque não foi convertido) levava tudo em cascata. O mesmo com
-- o contrato rascunho apontado para o aceite de um orçamento rascunho apagável. O fluxo legítimo
-- nunca cria essas combinações (createQuote grava o cliente ou o contato; a conversão grava o
-- contato convertido antes de levar os orçamentos; o contrato nasce do aceite do orçamento do
-- cliente). Agora, no momento em que o número entra — no envio (UPDATE com number_seq passando de
-- nulo a um valor) ou num INSERT que já traz o número —, o banco confere:
--   - orçamento com contato e cliente: o contato já virou esse cliente
--     (commercial_leads.converted_client_id = client_id). Só cliente ou só contato: nada a conferir;
--   - contrato: o orçamento (quote_id) já está numerado, o aceite (quote_acceptance_id) é desse
--     orçamento, e o cliente do contrato é o do orçamento.
-- Depois da numeração vale a 0013 (o documento não troca de número, cliente, contato, orçamento nem
-- aceite); o rascunho continua livre. Por isso os gatilhos passam a ser BEFORE INSERT OR UPDATE.
CREATE OR REPLACE FUNCTION "commercial_document_number_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.number_seq IS NULL THEN
    IF NEW.number_seq IS NULL THEN
      RETURN NEW;
    END IF;
    IF TG_TABLE_NAME = 'quotes' THEN
      IF NEW.lead_id IS NOT NULL AND NEW.client_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM commercial_leads l
                          WHERE l.id = NEW.lead_id AND l.converted_client_id = NEW.client_id) THEN
        RAISE EXCEPTION 'Orçamento com contato e cliente só recebe número quando o contato já virou esse cliente.'
          USING ERRCODE = 'P0001';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM quotes q
                        JOIN quote_acceptances a ON a.quote_id = q.id
                       WHERE q.id = NEW.quote_id
                         AND a.id = NEW.quote_acceptance_id
                         AND q.number_seq IS NOT NULL
                         AND q.client_id = NEW.client_id) THEN
      RAISE EXCEPTION 'Contrato só recebe número ligado ao aceite de um orçamento já numerado do mesmo cliente.'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.number_seq IS DISTINCT FROM OLD.number_seq
     OR NEW.number_year IS DISTINCT FROM OLD.number_year THEN
    RAISE EXCEPTION 'O número de % não muda depois de emitido.', TG_TABLE_NAME
      USING ERRCODE = 'P0001';
  END IF;
  IF TG_TABLE_NAME = 'quotes' THEN
    IF NEW.lead_id IS DISTINCT FROM OLD.lead_id THEN
      RAISE EXCEPTION 'Orçamento emitido não troca de contato.'
        USING ERRCODE = 'P0001';
    END IF;
    IF NEW.client_id IS DISTINCT FROM OLD.client_id
       AND (OLD.client_id IS NOT NULL
            OR NOT EXISTS (SELECT 1 FROM commercial_leads l
                            WHERE l.id = NEW.lead_id AND l.converted_client_id = NEW.client_id)) THEN
      RAISE EXCEPTION 'Orçamento emitido não troca de cliente (só ganha o cliente na conversão do contato).'
        USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.client_id IS DISTINCT FROM OLD.client_id
        OR NEW.quote_id IS DISTINCT FROM OLD.quote_id
        OR NEW.quote_acceptance_id IS DISTINCT FROM OLD.quote_acceptance_id THEN
    RAISE EXCEPTION 'Contrato emitido não troca de cliente, de orçamento nem de aceite.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER "quotes_number_guard" ON "quotes";--> statement-breakpoint
CREATE TRIGGER "quotes_number_guard" BEFORE INSERT OR UPDATE ON "quotes" FOR EACH ROW EXECUTE FUNCTION "commercial_document_number_guard"();--> statement-breakpoint
DROP TRIGGER "contracts_number_guard" ON "contracts";--> statement-breakpoint
CREATE TRIGGER "contracts_number_guard" BEFORE INSERT OR UPDATE ON "contracts" FOR EACH ROW EXECUTE FUNCTION "commercial_document_number_guard"();--> statement-breakpoint
-- 2. Anonimização do título só na exclusão do cliente, e para sempre (V11-02). Na 0012 quem
-- anonimizava o título a receber e limpava o recebimento era o app (detachClientFinance), com a
-- marca `recjota.finance_erase_client` na transação. O papel do app podia fazer o mesmo com um
-- cliente vivo: pôr anonymized_at e tirar o client_id do título, pôr a marca, reescrever a
-- observação, o motivo do estorno e quem registrou do recebimento, e devolver o título ao cliente
-- no fim da transação. Como no histórico (VER-01, migration 0014), quem anonimiza agora é o banco,
-- como dono, no próprio DELETE do cliente, e o caminho do app sai:
--   - `finance_erase_client_entries` (BEFORE DELETE em clients, por linha, SECURITY DEFINER do
--     dono, search_path fixo, sem EXECUTE para ninguém): enquanto o título ainda aponta para o
--     cliente que sai, anonimiza os a receber dele que ficam pela retenção fiscal (com recebimento,
--     mesmo estornado, ou com nota) e limpa os recebimentos deles. BEFORE, e não AFTER: o client_id
--     é ON DELETE SET NULL, e o finance_entries_client_check recusaria o título a receber sem
--     cliente e sem anonymized_at. Os a receber que não ficam (sem recebimento nem nota) o app
--     apaga antes, como já fazia; se algum sobrar, o CHECK recusa o DELETE (a exclusão precisa
--     passar pelo financeiro antes). Os textos são os do app (FINANCE_ERASED_CLIENT_LABEL,
--     anonymizedEntryDescription e FINANCE_LGPD_TEXT.redactedReason); o teste da exclusão pelo papel
--     do app (tests/integration/db/runtime-role.test.ts, VER-01) os compara;
--   - `finance_entries_anonymization_guard` (BEFORE UPDATE em finance_entries): anonymized_at só
--     passa de nulo a um valor com o dono da tabela no comando (a função acima, ou o dono numa
--     manutenção); depois de preenchido não muda nem volta a nulo, e o client_id não volta a um
--     valor — para todos, dono incluído;
--   - `finance_payments_guard`: o desvio da exclusão (a marca + o título já anonimizado) passa a
--     exigir também o dono da tabela no comando. Com a marca forjada, o papel do app não reescreve
--     o recebimento de ninguém, nem o de cliente já excluído.
-- "O dono no comando" é `pg_has_role(current_user, <dono da tabela>, 'MEMBER')`: dentro da função
-- SECURITY DEFINER o current_user é o dono; o papel do app não é dono nem membro do dono
-- (ensureRuntimeRole recusa, achado V11-03). Num banco sem papel separado (o app conectado como o
-- dono), o dono já desliga gatilho; a guarda não muda nada ali.
CREATE FUNCTION "finance_entries_anonymization_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.anonymized_at IS NOT NULL THEN
    IF NEW.anonymized_at IS DISTINCT FROM OLD.anonymized_at THEN
      RAISE EXCEPTION 'Título anonimizado na exclusão LGPD continua anonimizado (anonymized_at não muda nem volta a vazio).'
        USING ERRCODE = 'P0001';
    END IF;
    IF NEW.client_id IS NOT NULL AND NEW.client_id IS DISTINCT FROM OLD.client_id THEN
      RAISE EXCEPTION 'Título anonimizado na exclusão LGPD não volta a ter cliente.'
        USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.anonymized_at IS NOT NULL
        AND NOT pg_has_role(current_user,
                            (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID),
                            'MEMBER') THEN
    RAISE EXCEPTION 'Título só é anonimizado pela exclusão LGPD do cliente (o banco anonimiza no DELETE do cliente).'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "finance_entries_anonymization_guard" BEFORE UPDATE ON "finance_entries" FOR EACH ROW EXECUTE FUNCTION "finance_entries_anonymization_guard"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "finance_payments_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text[];
  erasing text := nullif(current_setting('recjota.finance_erase_client', true), '');
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Recebimento registrado não sai do banco: estorne em vez de apagar.'
      USING ERRCODE = 'P0001';
  END IF;
  IF erasing IS NOT NULL
     AND pg_has_role(current_user,
                     (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID),
                     'MEMBER')
     AND EXISTS (
       SELECT 1 FROM finance_entries e
        WHERE e.id = OLD.entry_id AND e.anonymized_at IS NOT NULL AND e.client_id IS NULL
     ) THEN
    bad := recjota_frozen_row_changes(
      to_jsonb(OLD), to_jsonb(NEW),
      ARRAY['updated_at', 'void_reason'],
      ARRAY[]::text[],
      ARRAY['note', 'recorded_by', 'voided_by']);
    IF (NEW.void_reason IS NULL) <> (OLD.void_reason IS NULL) THEN
      bad := bad || 'void_reason'::text;
    END IF;
    IF cardinality(bad) > 0 THEN
      RAISE EXCEPTION 'Exclusão LGPD: do recebimento só saem a observação e o texto do motivo do estorno (%).', array_to_string(bad, ', ')
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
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
CREATE FUNCTION "finance_erase_client_entries"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  previous text := current_setting('recjota.finance_erase_client', true);
  kept bigint[];
BEGIN
  PERFORM set_config('recjota.finance_erase_client', OLD.ulid, true);
  WITH anonymized AS (
    UPDATE public.finance_entries AS e
       SET client_id = NULL,
           counterparty_name = 'Cliente excluído',
           description = CASE WHEN btrim(coalesce(cat.name, '')) = '' THEN 'Receita'
                              ELSE left(btrim(cat.name), 140) END,
           notes = NULL,
           job_label = NULL,
           boleto_url = NULL,
           boleto_line = NULL,
           cancel_reason = CASE WHEN e.cancel_reason IS NULL THEN NULL
                                ELSE 'Motivo removido na exclusão definitiva do cliente (LGPD).' END,
           invoice_waived_reason = CASE WHEN e.invoice_waived_reason IS NULL THEN NULL
                                        ELSE 'Motivo removido na exclusão definitiva do cliente (LGPD).' END,
           anonymized_at = coalesce(e.anonymized_at, now())
      FROM public.finance_categories AS cat
     WHERE cat.id = e.category_id
       AND e.client_id = OLD.id
       AND e.direction = 'receivable'
       AND (e.invoice_id IS NOT NULL
            OR EXISTS (SELECT 1 FROM public.finance_payments p WHERE p.entry_id = e.id))
    RETURNING e.id
  )
  SELECT coalesce(array_agg(id), ARRAY[]::bigint[]) INTO kept FROM anonymized;
  UPDATE public.finance_payments
     SET note = NULL,
         void_reason = CASE WHEN void_reason IS NULL THEN NULL
                            ELSE 'Motivo removido na exclusão definitiva do cliente (LGPD).' END
   WHERE entry_id = ANY (kept)
     AND (note IS NOT NULL OR void_reason IS NOT NULL);
  PERFORM set_config('recjota.finance_erase_client', coalesce(previous, ''), true);
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "finance_erase_client_entries"() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "clients_finance_entries_erase" BEFORE DELETE ON "clients" FOR EACH ROW EXECUTE FUNCTION "finance_erase_client_entries"();
