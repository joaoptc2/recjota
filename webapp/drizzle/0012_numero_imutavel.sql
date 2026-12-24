-- SQL escrito à mão (revisão do papel de runtime, achado AUD-02). Violação é bug (500 com log,
-- P0001): nenhum caso de uso anula nem troca o número de um documento já emitido.
--
-- O número do orçamento e do contrato (number_year, number_seq) é dado no primeiro envio e fica.
-- A guarda de DELETE da 0011 protege o documento numerado (`commercial_forbid_direct_delete` com
-- 'number_seq'), mas a coluna aceitava UPDATE: anular o número (no orçamento, o par junto, por
-- causa do quotes_number_pair_check) e depois apagar o documento levava em cascata as versões
-- congeladas, os signatários que assinaram, o aceite e a trilha. Agora o número só passa de nulo
-- para um valor (a alocação no envio); depois disso nem some nem muda. A revisão, que regrava o
-- mesmo número, passa (IS DISTINCT FROM).
CREATE FUNCTION "commercial_document_number_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.number_seq IS NOT NULL
     AND (NEW.number_seq IS DISTINCT FROM OLD.number_seq
          OR NEW.number_year IS DISTINCT FROM OLD.number_year) THEN
    RAISE EXCEPTION 'O número de % não muda depois de emitido.', TG_TABLE_NAME
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "quotes_number_guard" BEFORE UPDATE ON "quotes" FOR EACH ROW EXECUTE FUNCTION "commercial_document_number_guard"();--> statement-breakpoint
CREATE TRIGGER "contracts_number_guard" BEFORE UPDATE ON "contracts" FOR EACH ROW EXECUTE FUNCTION "commercial_document_number_guard"();
