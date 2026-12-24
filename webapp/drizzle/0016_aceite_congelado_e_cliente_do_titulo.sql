-- SQL escrito à mão (revisão VV11 do papel de runtime, achados VV11-01 e VV11-02). Sem mudança de
-- schema TS: funções e gatilhos. Violação é bug (500 com log, P0001): nenhum caso de uso grava um
-- aceite fora da versão enviada do próprio orçamento nem troca o cliente de um título.
--
-- 1. Aceite só da versão enviada do próprio orçamento (VV11-01). A 0015 conferia, na numeração do
-- contrato, que o aceite é do orçamento numerado do mesmo cliente, mas não a versão a que o aceite
-- aponta: `quote_acceptances.quote_version_id` também é pai do aceite em cascata (e o aceite é pai
-- do contrato em cascata). O papel do app, que tem INSERT em `quote_acceptances` e em
-- `quote_versions`, gravava o aceite do orçamento numerado com a versão de um rascunho apagável
-- (ou com uma versão rascunho que ele mesmo punha no orçamento numerado), numerava o contrato com
-- esse aceite e, apagando o rascunho (ou só a versão rascunho, livre porque `frozen_at` é nulo),
-- levava em cascata o contrato numerado e assinado. O fluxo legítimo nunca faz isso
-- (`applyAcceptance` exige a versão enviada do próprio orçamento, e o envio congela a versão).
-- Agora:
--   - `quote_acceptances_version_guard` (BEFORE INSERT OR UPDATE OF quote_id, quote_version_id):
--     o aceite só entra com a versão do próprio orçamento (`quote_versions.quote_id =
--     quote_id`) e já congelada (`frozen_at` preenchido). A versão congelada não sai por DELETE
--     direto (0011), não descongela nem troca de orçamento (0009, `quote_versions_guard`), então o
--     aceite fica preso ao orçamento: o pai em cascata do contrato numerado é só o orçamento
--     numerado, que também não sai (0011). O UPDATE dessas colunas já era recusado pelo
--     `quote_acceptances_guard` (0009, aceite imutável); a cláusula fica para o caso de alguém
--     afrouxar aquela guarda;
--   - `commercial_document_number_guard` (refeita a partir da 0015, só a checagem do contrato
--     muda): o contrato só recebe número com um aceite cuja versão é congelada e do mesmo
--     orçamento. Cobre o aceite gravado antes desta migration (o gatilho acima só vale para o que
--     entra daqui para a frente).
CREATE FUNCTION "quote_acceptance_version_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM quote_versions v
                  WHERE v.id = NEW.quote_version_id
                    AND v.quote_id = NEW.quote_id
                    AND v.frozen_at IS NOT NULL) THEN
    RAISE EXCEPTION 'O aceite só é gravado com a versão enviada (congelada) do próprio orçamento.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "quote_acceptances_version_guard" BEFORE INSERT OR UPDATE OF "quote_id", "quote_version_id" ON "quote_acceptances" FOR EACH ROW EXECUTE FUNCTION "quote_acceptance_version_guard"();--> statement-breakpoint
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
                        JOIN quote_versions v ON v.id = a.quote_version_id
                       WHERE q.id = NEW.quote_id
                         AND a.id = NEW.quote_acceptance_id
                         AND v.quote_id = q.id
                         AND v.frozen_at IS NOT NULL
                         AND q.number_seq IS NOT NULL
                         AND q.client_id = NEW.client_id) THEN
      RAISE EXCEPTION 'Contrato só recebe número ligado ao aceite de um orçamento já numerado do mesmo cliente (com a versão enviada desse orçamento).'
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
-- 2. Título com recebimento ou nota não troca de cliente (VV11-02). A 0015 levou a anonimização do
-- título para o DELETE do cliente (função do dono), mas o `client_id` do título continuava livre
-- para o papel do app: ele criava um cliente descartável, passava para ele o título com
-- recebimento de um cliente vivo e apagava o descartável — e o banco anonimizava para sempre o
-- título do cliente vivo e apagava a observação do recebimento dele. Agora
-- `finance_entries_client_guard` (BEFORE UPDATE OF client_id) recusa a troca de um cliente para
-- outro (de um valor a outro valor) no título que tem recebimento (mesmo estornado) ou nota — os
-- que a exclusão LGPD guarda e anonimiza pela retenção fiscal —, para todos, dono incluído. Ficam
-- livres: o cliente virar nulo (a exclusão do cliente e o a pagar que fica com a agência), e o
-- título sem recebimento nem nota (o app já pode apagá-lo; se for passado a um descartável e o
-- descartável sair, o a receber faz o `finance_entries_client_check` recusar o DELETE, e o a pagar
-- só perde o cliente). Nenhum caso de uso troca o cliente de um título: `entries.ts` só grava o
-- cliente na criação.
CREATE FUNCTION "finance_entries_client_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.client_id IS NOT NULL AND NEW.client_id IS NOT NULL
     AND NEW.client_id <> OLD.client_id
     AND (OLD.invoice_id IS NOT NULL
          OR NEW.invoice_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM finance_payments p WHERE p.entry_id = OLD.id)) THEN
    RAISE EXCEPTION 'Título com recebimento ou nota não troca de cliente.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "finance_entries_client_guard" BEFORE UPDATE OF "client_id" ON "finance_entries" FOR EACH ROW EXECUTE FUNCTION "finance_entries_client_guard"();
