import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { commercialSettingsPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { RoleName } from '@/server/authz/roles';
import { type DbOrTx, withTransaction } from '@/server/db/client';
import { commercialSettings, MorphType, users } from '@/server/db/schema';
import { setSequenceFloor } from '@/server/lib/document-sequences';
import { ConflictError, ValidationError } from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { AppModule } from '@/shared/enums';
import { agencyYear } from '@/shared/rules/agency-time';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { type NumberedScope, nextNumberProblem } from '@/shared/rules/commercial/next-number';
import { effectiveModules } from '@/shared/rules/modules';
import { commercialSettingsSchema, defaultConditionsSchema } from '@/shared/schemas/commercial';
import { readSequenceState } from '../number-floor';
import { type CommercialSettingsRow, lockCommercialSettings } from '../settings';

/**
 * Configurações → Comercial (ESPEC-FASES-2-4, G.2.1 e G.5.2): "Salvar dados da contratada" e
 * "Salvar condições".
 *
 * - Autoriza `commercialSettingsPolicy.update` (`commercial.configure`: owner e admin).
 * - Representante: proprietário ou administrador ativo da agência (quem tem
 *   `contracts.sign_for_agency`) com o módulo Comercial (ESPEC-FASE-5, P-D14); outro → 422 no
 *   campo.
 * - Numa transação: a linha única criada sob demanda e travada (`FOR UPDATE`), a trava otimista
 *   (`lockVersion`, 409 com o texto da tela), o "próximo número" de orçamento e de contrato no ano
 *   de Recife (só aumenta: 422 "O próximo número não pode voltar…") e o piso da sequência na mesma
 *   transação; auditoria das colunas auditáveis (`CommercialSettings`).
 */

const MANAGER_ROLES: readonly string[] = [RoleName.Owner, RoleName.Admin];

async function resolveSigner(db: DbOrTx, ulid: string | null): Promise<number | null> {
  if (ulid === null) {
    return null;
  }
  if (!isUlid(ulid)) {
    throw ValidationError.field('signerUserUlid', COMMERCIAL_MESSAGES.settings.signerMustBeManager);
  }
  const [signer] = await db
    .select({
      id: users.id,
      type: users.type,
      role: users.role,
      modules: users.modules,
      isActive: users.isActive,
    })
    .from(users)
    .where(and(eq(users.ulid, ulid), isNull(users.deletedAt)))
    .limit(1);
  if (
    signer === undefined ||
    signer.type !== 'agency' ||
    !signer.isActive ||
    signer.role === null ||
    !MANAGER_ROLES.includes(signer.role) ||
    !effectiveModules(signer).includes(AppModule.Comercial)
  ) {
    throw ValidationError.field('signerUserUlid', COMMERCIAL_MESSAGES.settings.signerMustBeManager);
  }
  return signer.id;
}

function assertSameVersion(row: CommercialSettingsRow, expected: number): void {
  if (row.lockVersion !== expected) {
    throw new ConflictError(COMMERCIAL_MESSAGES.settings.conflict);
  }
}

async function applyNextNumber(
  tx: DbOrTx,
  scope: NumberedScope,
  year: number,
  requested: number | null,
  field: string,
): Promise<boolean> {
  if (requested === null) {
    return false;
  }
  const state = await readSequenceState(tx, scope, year);
  const problem = nextNumberProblem({ scope, year, requested, state });
  if (problem !== null) {
    throw ValidationError.field(field, problem);
  }
  await setSequenceFloor(tx, scope, year, requested);
  return true;
}

export async function saveCommercialSettings(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; settings: CommercialSettingsRow }> {
  assertCan(ctx, commercialSettingsPolicy, 'update', null);
  const actor = requireContextUser(ctx);
  const data = parseInput(commercialSettingsSchema, input);
  const settings = await withTransaction(async (tx) => {
    const signerUserId = await resolveSigner(tx, data.signerUserUlid);
    const before = await lockCommercialSettings(tx);
    assertSameVersion(before, data.lockVersion);
    const year = agencyYear(await dbClock(tx));
    const quoteFloor = await applyNextNumber(
      tx,
      'quote',
      year,
      data.nextQuoteNumber,
      'nextQuoteNumber',
    );
    const contractFloor = await applyNextNumber(
      tx,
      'contract',
      year,
      data.nextContractNumber,
      'nextContractNumber',
    );
    const [after] = await tx
      .update(commercialSettings)
      .set({
        contractorLegalName: data.legalName,
        contractorTradeName: data.tradeName,
        contractorDocument: data.document,
        contractorAddress: data.address,
        contractorCityUf: data.cityUf,
        contractorEmail: data.email,
        contractorPhone: data.phone,
        contractorWebsite: data.website,
        signerUserId,
        signerTitle: data.signerTitle,
        forumCityUf: data.forumCityUf,
        quoteValidityDays: data.quoteValidityDays,
        signatureDeadlineDays: data.signatureDeadlineDays,
        lateFeeBpsPj: data.lateFeeBpsPj,
        interestMonthlyBpsPj: data.interestMonthlyBpsPj,
        correctionIndex: data.correctionIndex,
        incidentNoticeBusinessDays: data.incidentNoticeBusinessDays,
        suboperators: data.suboperators,
        updatedBy: actor.id,
      })
      .where(eq(commercialSettings.id, before.id))
      .returning();
    if (after === undefined) {
      throw new Error('Não foi possível gravar as configurações do comercial.');
    }
    await auditWebappChange(tx, {
      model: 'CommercialSettings',
      event: 'updated',
      subjectId: after.id,
      clientId: null,
      before,
      after,
      causer: ctx,
    });
    if (quoteFloor || contractFloor) {
      await recordActivity(
        {
          logName: 'CommercialSettings',
          description: 'Próximo número da numeração anual ajustado',
          event: 'sequence_floor',
          subject: { type: MorphType.CommercialSettings, id: after.id },
          causerId: actor.id,
          properties: {
            year,
            ...(quoteFloor ? { next_quote_number: data.nextQuoteNumber } : {}),
            ...(contractFloor ? { next_contract_number: data.nextContractNumber } : {}),
          },
        },
        tx,
      );
    }
    return after;
  });
  return { message: COMMERCIAL_MESSAGES.settings.saved, settings };
}

/** "Salvar condições": os blocos padrão dos próximos orçamentos (os já criados guardam os seus). */
export async function saveDefaultConditions(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  assertCan(ctx, commercialSettingsPolicy, 'update', null);
  const actor = requireContextUser(ctx);
  const data = parseInput(defaultConditionsSchema, input);
  await withTransaction(async (tx) => {
    const before = await lockCommercialSettings(tx);
    assertSameVersion(before, data.lockVersion);
    await tx
      .update(commercialSettings)
      .set({ defaultConditions: data.conditions, updatedBy: actor.id })
      .where(eq(commercialSettings.id, before.id));
  });
  return { message: COMMERCIAL_MESSAGES.settings.conditionsSaved };
}
