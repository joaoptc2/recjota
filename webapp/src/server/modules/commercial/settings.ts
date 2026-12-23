import 'server-only';
import { eq, sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { commercialSettings } from '@/server/db/schema';
import { commercialSettingsDefaults } from '@/shared/rules/commercial/settings';

/**
 * A linha única de Configurações → Comercial (ESPEC-FASES-2-4, G.3.2, item 1): criada sob demanda,
 * com os padrões de `SITE` (`commercialSettingsDefaults`; o CNPJ nasce em branco, `''`, até o dono
 * cadastrar), por `INSERT … ON CONFLICT DO NOTHING`.
 * A migration não cria a linha. Ler a tela não grava: `readCommercialSettings` devolve os padrões
 * enquanto a linha não existe; quem salva (`lockCommercialSettings`) cria e trava.
 */

export type CommercialSettingsRow = typeof commercialSettings.$inferSelect;

const SETTINGS_ID = 1;

function defaultValues() {
  const defaults = commercialSettingsDefaults();
  return {
    id: SETTINGS_ID,
    contractorLegalName: defaults.contractorLegalName,
    contractorTradeName: defaults.contractorTradeName,
    contractorDocument: defaults.contractorDocument,
    contractorAddress: defaults.contractorAddress,
    contractorCityUf: defaults.contractorCityUf,
    contractorEmail: defaults.contractorEmail,
    contractorPhone: defaults.contractorPhone,
    contractorWebsite: defaults.contractorWebsite,
    signerTitle: defaults.signerTitle,
    forumCityUf: defaults.forumCityUf,
    quoteValidityDays: defaults.quoteValidityDays,
    signatureDeadlineDays: defaults.signatureDeadlineDays,
    defaultConditions: defaults.defaultConditions,
    lateFeeBpsPj: defaults.lateFeeBpsPj,
    interestMonthlyBpsPj: defaults.interestMonthlyBpsPj,
    correctionIndex: defaults.correctionIndex,
    incidentNoticeBusinessDays: defaults.incidentNoticeBusinessDays,
    suboperators: defaults.suboperators,
  };
}

/** Cria a linha com os padrões, se ainda não existe (idempotente; corrida resolvida pelo PK). */
export async function ensureCommercialSettings(db: DbOrTx): Promise<void> {
  await db
    .insert(commercialSettings)
    .values(defaultValues())
    .onConflictDoNothing({ target: commercialSettings.id });
}

/**
 * As configurações como estão (sem gravar nada): a linha, ou os padrões com `lockVersion` 0
 * enquanto ninguém salvou. A data de criação/atualização dos padrões é a de agora.
 */
export async function readCommercialSettings(db: DbOrTx = getDb()): Promise<CommercialSettingsRow> {
  const [row] = await db
    .select()
    .from(commercialSettings)
    .where(eq(commercialSettings.id, SETTINGS_ID))
    .limit(1);
  if (row !== undefined) {
    return row;
  }
  const now = new Date();
  return {
    ...defaultValues(),
    signerUserId: null,
    updatedBy: null,
    lockVersion: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/** Garante a linha e a trava (`FOR UPDATE`) na transação de quem salva. */
export async function lockCommercialSettings(tx: DbOrTx): Promise<CommercialSettingsRow> {
  await ensureCommercialSettings(tx);
  const [row] = await tx
    .select()
    .from(commercialSettings)
    .where(eq(commercialSettings.id, SETTINGS_ID))
    .for('update')
    .limit(1);
  if (row === undefined) {
    throw new Error('A linha de Configurações → Comercial não foi criada.');
  }
  return row;
}

/** Só para testes e diagnóstico: a linha existe? */
export async function commercialSettingsExists(db: DbOrTx = getDb()): Promise<boolean> {
  const result = await db.execute<{ exists: boolean }>(
    sql`select exists(select 1 from commercial_settings where id = ${SETTINGS_ID}) as exists`,
  );
  return result.rows[0]?.exists === true;
}
