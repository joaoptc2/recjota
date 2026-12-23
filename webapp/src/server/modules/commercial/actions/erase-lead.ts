import 'server-only';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { commercialLeadPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { activityLog, commercialLeads, MorphType, notifications, quotes } from '@/server/db/schema';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { purgeClientMailJobs } from '@/server/mail/purge';
import { getStorage } from '@/server/storage';
import { LeadStatus } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';
import { eraseLeadSchema } from '@/shared/schemas/commercial';
import { findLeadByUlid, leadRecord } from '../lead-records';

/**
 * "Excluir contato" (ESPEC-FASES-2-4, G.5.2, `eraseLead`; A.12 e G.9): apaga de vez o contato que
 * não virou cliente e tudo o que é dele.
 *
 * - Autoriza `commercialLeadPolicy.delete` (owner e admin, só o não convertido). O convertido →
 *   409 "Este contato já virou cliente. Para apagar os dados, use a exclusão LGPD do cliente."
 *   (antes da policy, que o nega). O nome digitado tem de conferir com o do contato (422).
 * - Na transação: contato `FOR UPDATE`; as notificações com `lead_ulid`, a auditoria do contato e
 *   dos orçamentos dele (gravada sem `client_id`, G.3.4) e o contato (a cascata leva orçamentos,
 *   versões, itens, parcelas, links, desafios, aceites e a trilha). Fica só a linha `erase` com o
 *   ULID, sem nome nem e-mail.
 * - Depois do commit: a pasta `agencia/contatos/<ulid>/` e os e-mails ainda na fila que citam o
 *   contato ou os orçamentos dele (pelo ULID; `purgeClientMailJobs`). Falha nessas limpezas não
 *   desfaz a exclusão: fica no log para a Saúde e a varredura.
 */

export function leadStorageFolder(leadUlid: string): string {
  return `agencia/contatos/${leadUlid}`;
}

function sameName(typed: string, expected: string): boolean {
  const clean = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
  return clean(typed) === clean(expected);
}

export async function eraseLead(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; quotesRemoved: number }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(eraseLeadSchema, input);
  const found = await findLeadByUlid(data.leadUlid);
  assertCan(ctx, commercialLeadPolicy, 'view', leadRecord(found));
  if (found.status === LeadStatus.Converted) {
    throw new ConflictError(COMMERCIAL_MESSAGES.leads.eraseConverted);
  }
  assertCan(ctx, commercialLeadPolicy, 'delete', leadRecord(found));
  if (!sameName(data.confirmName, found.contactName)) {
    throw ValidationError.field('confirmName', COMMERCIAL_SCREEN_MESSAGES.leads.eraseNameMismatch);
  }

  const erased = await withTransaction(async (tx) => {
    const lead = await findLeadByUlid(data.leadUlid, tx, { forUpdate: true });
    if (lead.status === LeadStatus.Converted) {
      throw new ConflictError(COMMERCIAL_MESSAGES.leads.eraseConverted);
    }
    const leadQuotes = await tx
      .select({ id: quotes.id, ulid: quotes.ulid })
      .from(quotes)
      .where(eq(quotes.leadId, lead.id))
      .for('update');
    const quoteIds = leadQuotes.map((quote) => quote.id);
    await tx.delete(notifications).where(sql`${notifications.data} ->> 'lead_ulid' = ${lead.ulid}`);
    await tx
      .delete(activityLog)
      .where(
        or(
          and(
            eq(activityLog.subjectType, MorphType.CommercialLead),
            eq(activityLog.subjectId, lead.id),
          ),
          quoteIds.length === 0
            ? undefined
            : and(
                eq(activityLog.subjectType, MorphType.Quote),
                inArray(activityLog.subjectId, quoteIds),
              ),
        ),
      );
    await tx.delete(commercialLeads).where(eq(commercialLeads.id, lead.id));
    await recordActivity(
      {
        logName: 'CommercialLead',
        description: 'Contato e todos os seus dados excluídos definitivamente',
        event: 'erase',
        subject: null,
        causerId: actor.id,
        properties: { lead_ulid: lead.ulid, orcamentos_removidos: leadQuotes.length },
      },
      tx,
    );
    return { lead, quoteUlids: leadQuotes.map((quote) => quote.ulid) };
  });

  const folder = leadStorageFolder(erased.lead.ulid);
  try {
    await getStorage().removeTree(folder);
  } catch (error) {
    logger.error(
      { err: error, lead_ulid: erased.lead.ulid },
      'Exclusão de contato: arquivos não saíram',
    );
  }
  try {
    await purgeClientMailJobs(
      {
        ulids: new Set([erased.lead.ulid, ...erased.quoteUlids]),
        storagePrefix: `${folder}/`,
        emails: new Set(),
      },
      logger,
    );
  } catch (error) {
    logger.error(
      { err: error, lead_ulid: erased.lead.ulid },
      'Exclusão de contato: e-mails não saíram da fila',
    );
  }
  return {
    message: COMMERCIAL_SCREEN_MESSAGES.leads.erased(erased.lead.contactName),
    quotesRemoved: erased.quoteUlids.length,
  };
}
