-- SQL escrito à mão antes do que o drizzle gerou (ESPEC-FASE-5, G5-D10 e B.4): o prazo vencido passa a
-- ser regra única ("Este link expirou", G5-D7) e a coluna `deadline_rule` sai. Antes do DROP, a galeria
-- que hoje está aberta com a regra antiga "Continuar aberta" e o prazo já vencido ganha mais 7 dias de
-- prazo (nunca além de "Disponível até": até 1 hora antes da validade) e tem os lembretes e o aviso de
-- prazo vencido zerados, para não amanhecer com o link expirado depois da atualização. Só entra a
-- galeria em que o prazo novo fica no futuro (validade a menos de 1 hora: a rotina encerra como hoje).
-- A versão do formulário sobe: uma aba de configurações aberta durante a atualização recebe 409 em vez
-- de gravar por cima o prazo antigo. Nada é apagado.
UPDATE "galleries"
SET
  "selection_due_at" = least(
    now() + interval '7 days',
    coalesce("expires_at" - interval '1 hour', now() + interval '7 days')
  ),
  "deadline_reminder_stage" = 0,
  "deadline_handled_at" = NULL,
  "lock_version" = "lock_version" + 1,
  "updated_at" = now()
WHERE "status" = 'open'
  AND "mode" = 'selection'
  AND "deadline_rule" = 'keep_open'
  AND "selection_due_at" <= now()
  AND least(
    now() + interval '7 days',
    coalesce("expires_at" - interval '1 hour', now() + interval '7 days')
  ) > now();--> statement-breakpoint
ALTER TABLE "galleries" DROP CONSTRAINT "galleries_deadline_rule_check";--> statement-breakpoint
ALTER TABLE "galleries" DROP COLUMN "deadline_rule";
