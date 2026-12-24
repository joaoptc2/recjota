-- SQL escrito à mão (revisão do papel de runtime, achados AUD-02 e VER-03). Violação é bug (500
-- com log, P0001): nenhum caso de uso anula nem troca o número de um documento já emitido, nem o
-- tira do dono dele.
--
-- O número do orçamento e do contrato (number_year, number_seq) é dado no primeiro envio e fica.
-- A guarda de DELETE da 0011 protege o documento numerado (`commercial_forbid_direct_delete` com
-- 'number_seq'), mas a coluna aceitava UPDATE: anular o número (no orçamento, o par junto, por
-- causa do quotes_number_pair_check) e depois apagar o documento levava em cascata as versões
-- congeladas, os signatários que assinaram, o aceite e a trilha. Agora o número só passa de nulo
-- para um valor (a alocação no envio); depois disso nem some nem muda. A revisão, que regrava o
-- mesmo número, passa (IS DISTINCT FROM).
--
-- VER-03: a cascata das chaves estrangeiras roda como o dono da tabela e chega à profundidade 2
-- (a exceção de cascata da 0011) a partir de qualquer pai que o app pode apagar. Mover o documento
-- numerado para um pai descartável e apagar o pai fazia o mesmo que anular o número: o orçamento
-- aceito para outro cliente (client_id) ou para um contato não convertido (lead_id), o contrato
-- para outro cliente, outro orçamento (um rascunho apagável) ou outro aceite. Agora, com número:
--   - o orçamento não troca de contato (lead_id) e não troca de cliente; o cliente só passa de
--     nulo para um valor na conversão do contato, conferida no banco: o contato do orçamento já
--     virou este cliente (commercial_leads.converted_client_id = NEW.client_id; por isso o
--     `convertLeadToClient` grava o contato convertido antes de levar os orçamentos);
--   - o contrato não troca de cliente, de orçamento (quote_id) nem de aceite (quote_acceptance_id).
-- E o contato convertido (pai do orçamento pela lead_id) não sai por DELETE direto nem troca de
-- cliente: sai só com a exclusão LGPD do cliente (cascata de converted_client_id) — o "Excluir
-- contato" já recusa o convertido (409 com o caminho da LGPD). Sem número (rascunho), nada muda:
-- o rascunho é livre e descartável.
--
-- Dentro da 0013 (e não numa 0014) porque esta migration é do mesmo branch e ainda não foi
-- aplicada em lugar nenhum: a guarda do documento emitido fica numa função só.
CREATE FUNCTION "commercial_document_number_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number_seq IS NULL THEN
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
CREATE TRIGGER "quotes_number_guard" BEFORE UPDATE ON "quotes" FOR EACH ROW EXECUTE FUNCTION "commercial_document_number_guard"();--> statement-breakpoint
CREATE TRIGGER "contracts_number_guard" BEFORE UPDATE ON "contracts" FOR EACH ROW EXECUTE FUNCTION "commercial_document_number_guard"();--> statement-breakpoint
-- Contato convertido: a ligação com o cliente (converted_client_id) só passa de nulo para um valor
-- (a conversão) e o contato só sai na cascata da exclusão do cliente (pg_trigger_depth() > 1, como
-- na 0011). O contato que não virou cliente continua livre (editar, perder, reabrir, excluir).
CREATE FUNCTION "commercial_lead_conversion_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.converted_client_id IS NULL OR pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Contato que virou cliente não sai sozinho (só com a exclusão LGPD do cliente).'
      USING ERRCODE = 'P0001';
  END IF;
  IF OLD.converted_client_id IS NOT NULL
     AND NEW.converted_client_id IS DISTINCT FROM OLD.converted_client_id THEN
    RAISE EXCEPTION 'Contato que virou cliente não troca de cliente.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "commercial_leads_conversion_guard" BEFORE UPDATE OR DELETE ON "commercial_leads" FOR EACH ROW EXECUTE FUNCTION "commercial_lead_conversion_guard"();
