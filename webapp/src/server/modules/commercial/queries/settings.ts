import 'server-only';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { moduleGrantedSql } from '@/server/authz/modules';
import { commercialSettingsPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { RoleName } from '@/server/authz/roles';
import { getDb } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { dbClock } from '@/server/lib/evidence';
import { AppModule } from '@/shared/enums';
import { agencyYear } from '@/shared/rules/agency-time';
import { formatBrDocument, isValidCnpj } from '@/shared/rules/br-document';
import type { QuoteCondition } from '@/shared/rules/commercial/conditions';
import { nextNumberOf } from '@/shared/rules/commercial/next-number';
import { bpsToInput } from '@/shared/rules/money';
import { readSequenceState } from '../number-floor';
import { readCommercialSettings } from '../settings';

/**
 * Configurações → Comercial (ESPEC-FASES-2-4, G.2.1 e G.6): o que a tela mostra. Lê sem gravar
 * (a linha única nasce só quando alguém salva). Quem tem `commercial.view` lê; só quem tem
 * `commercial.configure` (owner e admin) edita (`canEdit`). Os percentuais saem no formato do
 * campo ("2,00"), o CNPJ formatado (em branco enquanto o dono não cadastra: `''`; `cnpjMissing` e
 * `cnpjInvalid` ligam o aviso de que orçamento e contrato não saem) e o "Próximo número" do ano de
 * Recife já calculado (o que o próximo envio receberia; o campo só aceita igual ou maior).
 */

export interface SignerCandidate {
  ulid: string;
  name: string;
  roleLabel: string;
}

export interface CommercialSettingsView {
  canEdit: boolean;
  lockVersion: number;
  /** Ainda ninguém salvou: a tela mostra os padrões de `SITE` (o CNPJ vem em branco). */
  usingDefaults: boolean;
  /**
   * CNPJ em branco (até o dono cadastrar): orçamento e contrato não podem ser enviados
   * (`contratadaBlocker`). A tela avisa que falta.
   */
  cnpjMissing: boolean;
  /**
   * Há um CNPJ salvo, mas ele não fecha o dígito (uma linha antiga, de antes da decisão C-D16):
   * os envios também bloqueiam, e o aviso diz que o número salvo está errado, não que falta.
   */
  cnpjInvalid: boolean;
  year: number;
  fields: {
    legalName: string;
    tradeName: string;
    document: string;
    address: string;
    cityUf: string;
    email: string;
    phone: string;
    website: string;
    signerUserUlid: string;
    signerTitle: string;
    forumCityUf: string;
    quoteValidityDays: string;
    signatureDeadlineDays: string;
    lateFeeBpsPj: string;
    interestMonthlyBpsPj: string;
    correctionIndex: string;
    incidentNoticeBusinessDays: string;
    suboperators: string;
  };
  nextQuoteNumber: number;
  nextContractNumber: number;
  conditions: QuoteCondition[];
  signerCandidates: SignerCandidate[];
}

const ROLE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  [RoleName.Owner]: 'Proprietário',
  [RoleName.Admin]: 'Administrador',
});

/**
 * Proprietários e administradores ativos da agência, com o módulo Comercial (quem pode assinar
 * pela RecJota; ESPEC-FASE-5, P-D14).
 */
export async function signerCandidates(): Promise<SignerCandidate[]> {
  const rows = await getDb()
    .select({ ulid: users.ulid, name: users.name, role: users.role })
    .from(users)
    .where(
      and(
        eq(users.type, 'agency'),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        inArray(users.role, [RoleName.Owner, RoleName.Admin]),
        moduleGrantedSql(users.modules, AppModule.Comercial),
      ),
    )
    .orderBy(asc(users.name), asc(users.id));
  return rows.map((row) => ({
    ulid: row.ulid,
    name: row.name,
    roleLabel: ROLE_LABELS[row.role ?? ''] ?? '',
  }));
}

export async function commercialSettingsView(ctx: RequestContext): Promise<CommercialSettingsView> {
  assertCan(ctx, commercialSettingsPolicy, 'view', undefined);
  const db = getDb();
  const row = await readCommercialSettings(db);
  const year = agencyYear(await dbClock(db));
  const quoteState = await readSequenceState(db, 'quote', year);
  const contractState = await readSequenceState(db, 'contract', year);
  const candidates = await signerCandidates();
  let signerUlid = '';
  if (row.signerUserId !== null) {
    const [signer] = await db
      .select({ ulid: users.ulid })
      .from(users)
      .where(eq(users.id, row.signerUserId))
      .limit(1);
    signerUlid = signer?.ulid ?? '';
  }
  return {
    canEdit: can(ctx, commercialSettingsPolicy, 'update', undefined),
    lockVersion: row.lockVersion,
    usingDefaults: row.updatedBy === null && row.lockVersion === 0,
    cnpjMissing: row.contractorDocument.trim() === '',
    cnpjInvalid: row.contractorDocument.trim() !== '' && !isValidCnpj(row.contractorDocument),
    year,
    fields: {
      legalName: row.contractorLegalName,
      tradeName: row.contractorTradeName ?? '',
      document: formatBrDocument(row.contractorDocument),
      address: row.contractorAddress ?? '',
      cityUf: row.contractorCityUf ?? '',
      email: row.contractorEmail ?? '',
      phone: row.contractorPhone ?? '',
      website: row.contractorWebsite ?? '',
      signerUserUlid: signerUlid,
      signerTitle: row.signerTitle ?? '',
      forumCityUf: row.forumCityUf,
      quoteValidityDays: String(row.quoteValidityDays),
      signatureDeadlineDays: String(row.signatureDeadlineDays),
      lateFeeBpsPj: bpsToInput(row.lateFeeBpsPj),
      interestMonthlyBpsPj: bpsToInput(row.interestMonthlyBpsPj),
      correctionIndex: row.correctionIndex,
      incidentNoticeBusinessDays: String(row.incidentNoticeBusinessDays),
      suboperators: row.suboperators ?? '',
    },
    nextQuoteNumber: nextNumberOf(quoteState),
    nextContractNumber: nextNumberOf(contractState),
    conditions: row.defaultConditions,
    signerCandidates: candidates,
  };
}
