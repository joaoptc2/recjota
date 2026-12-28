-- SQL escrito à mão (passo F4-16: correções da revisão adversarial da Fase 4, achado F415-01).
-- Sem mudança de schema: só os dois guardas de imutabilidade do financeiro ganham o desvio
-- controlado da exclusão LGPD do cliente (`detachClientFinance`, src/server/modules/finance/lgpd.ts).
--
-- O recebimento e o histórico ficam depois da exclusão (retenção fiscal), mas o texto livre deles
-- (a observação do recebimento, o motivo do estorno, o motivo dos eventos e o nome de quem agiu pelo
-- portal) pode trazer nome, CPF ou e-mail da pessoa, e o `client_ulid` dos eventos ligava o
-- histórico ao cliente excluído. A exclusão marca a própria transação com
-- `set_config('recjota.finance_erase_client', '<ULID do cliente>', true)` (vale só até o fim dela)
-- e só com essa marca os guardas aceitam a limpeza; nada mais muda. Violação continua sendo bug
-- (500 com log, P0001).
--
-- 1. Recebimento (`finance_payments_guard`): com a marca, e só se o título dele já foi anonimizado
-- (`anonymized_at` preenchido, sem cliente), a observação só pode virar nula e o motivo do estorno
-- só pode trocar de texto (o estorno não nasce nem some aqui); as chaves ON DELETE SET NULL
-- continuam podendo virar nulas; o resto da linha fica congelado. Sem a marca, o guarda de antes.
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
  IF erasing IS NOT NULL AND EXISTS (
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
-- 2. Histórico (`finance_events`): continua só de inclusão. A única exceção é o evento cujo
-- `client_ulid` é o da marca da exclusão: ele perde o `client_ulid` (obrigatório: cada evento é
-- limpo uma vez só, e depois a marca não o alcança mais) e pode trocar o motivo e o autor (nome e
-- ULID de quem agiu pelo portal); entidade, ULID do registro, tipo, origem, valores e hora ficam.
-- O gatilho mantém o nome `finance_events_forbid_update` (os testes e o inventário de gatilhos o
-- citam) e passa a chamar a função nova. O DELETE continua recusado por `recjota_forbid_delete`.
CREATE FUNCTION "finance_events_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bad text[];
  erasing text := nullif(current_setting('recjota.finance_erase_client', true), '');
BEGIN
  IF erasing IS NULL OR OLD.client_ulid IS NULL OR OLD.client_ulid <> erasing THEN
    RAISE EXCEPTION 'Registro só de inclusão: % não aceita alteração.', TG_TABLE_NAME
      USING ERRCODE = 'P0001';
  END IF;
  bad := recjota_frozen_row_changes(
    to_jsonb(OLD), to_jsonb(NEW),
    ARRAY['reason', 'actor_label'],
    ARRAY[]::text[],
    ARRAY['client_ulid', 'actor_user_ulid']);
  IF NEW.client_ulid IS NOT NULL THEN
    bad := bad || 'client_ulid'::text;
  END IF;
  IF cardinality(bad) > 0 THEN
    RAISE EXCEPTION 'Exclusão LGPD: do histórico só saem o cliente, o motivo escrito e a pessoa do cliente (%).', array_to_string(bad, ', ')
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER "finance_events_forbid_update" ON "finance_events";--> statement-breakpoint
CREATE TRIGGER "finance_events_forbid_update" BEFORE UPDATE ON "finance_events" FOR EACH ROW EXECUTE FUNCTION "finance_events_guard"();
