-- SQL escrito à mão (integração do papel de runtime com o F4-16, achado VER-01). Sem mudança de
-- schema TS: um gatilho na exclusão do cliente e a guarda do ULID do cliente.
--
-- O papel do app (`recjota_runtime`) não tem UPDATE nem DELETE em `finance_events`
-- (src/server/db/runtime-role.ts, APPEND_ONLY_TABLES): o histórico do financeiro é só de inclusão.
-- A exclusão LGPD do F4-16 limpava o histórico do cliente com um UPDATE do app (marca
-- `recjota.finance_erase_client` + `finance_events_guard` da 0012), e com o papel do app esse UPDATE
-- dava 42501: a tela, o `clients:erase` e a reexclusão do `posts:after-restore` falhavam.
--
-- Como no comercial (a trilha sai pela cascata das chaves estrangeiras, que roda como o dono da
-- tabela), quem limpa o histórico agora é o banco, como dono, no próprio DELETE do cliente: o
-- gatilho `clients_finance_events_erase` (AFTER DELETE, por linha) chama uma função SECURITY
-- DEFINER do dono, com search_path fixo (pg_catalog, public e pg_temp por último: o papel do app não
-- cria nada em public nem tem TEMP; o `finance_events_guard` chamado no UPDATE acha a
-- `recjota_frozen_row_changes` em public) e sem EXECUTE para ninguém (função de gatilho não roda
-- fora de um gatilho). Ela põe a marca da 0012 só durante o próprio UPDATE (e devolve a anterior),
-- então o `finance_events_guard` continua valendo: dos eventos com o `client_ulid` do cliente que
-- está saindo, só o `client_ulid` vira nulo, o motivo escrito vira o texto padrão e, no evento do
-- portal, o nome e o ULID da pessoa somem; entidade, tipo, origem, valores e hora ficam. O
-- `client_erased` (gravado pela exclusão antes do DELETE) fica com o ULID, como a linha de auditoria.
-- Os textos são os de FINANCE_LGPD_TEXT (src/shared/rules/finance-lgpd.ts); o teste da exclusão
-- pelo papel do app (tests/integration/db/runtime-role.test.ts, VER-01) os compara.
--
-- O único caminho até essa limpeza é apagar a linha do cliente, e o ULID do cliente não muda
-- (`clients_ulid_guard`): sem isso, o app trocaria o ULID de um cliente vivo, criaria outro com o
-- ULID antigo e o apagaria, limpando o histórico de quem continua no sistema.
CREATE FUNCTION "finance_erase_client_events"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  previous text := current_setting('recjota.finance_erase_client', true);
BEGIN
  PERFORM set_config('recjota.finance_erase_client', OLD.ulid, true);
  UPDATE public.finance_events
     SET client_ulid = NULL,
         reason = CASE WHEN reason IS NULL THEN NULL
                       ELSE 'Motivo removido na exclusão definitiva do cliente (LGPD).' END,
         actor_label = CASE WHEN source = 'portal' THEN 'Pessoa do cliente excluído'
                            ELSE actor_label END,
         actor_user_ulid = CASE WHEN source = 'portal' THEN NULL ELSE actor_user_ulid END
   WHERE client_ulid = OLD.ulid
     AND event <> 'client_erased';
  PERFORM set_config('recjota.finance_erase_client', coalesce(previous, ''), true);
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "finance_erase_client_events"() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "clients_finance_events_erase" AFTER DELETE ON "clients" FOR EACH ROW EXECUTE FUNCTION "finance_erase_client_events"();--> statement-breakpoint
CREATE FUNCTION "clients_ulid_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.ulid IS DISTINCT FROM OLD.ulid THEN
    RAISE EXCEPTION 'O ULID do cliente não muda.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "clients_ulid_guard" BEFORE UPDATE OF "ulid" ON "clients" FOR EACH ROW EXECUTE FUNCTION "clients_ulid_guard"();
