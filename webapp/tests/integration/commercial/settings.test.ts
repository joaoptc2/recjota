import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  commercialSettings,
  contracts,
  documentSequences,
  MorphType,
} from '@/server/db/schema';
import { ConflictError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import {
  saveCommercialSettings,
  saveDefaultConditions,
} from '@/server/modules/commercial/actions/settings';
import { commercialSettingsView } from '@/server/modules/commercial/queries/settings';
import { commercialSettingsExists } from '@/server/modules/commercial/settings';
import { RoleName } from '@/shared/enums';
import { agencyYear } from '@/shared/rules/agency-time';
import { BR_DOCUMENT_MESSAGES } from '@/shared/rules/br-document';
import { suggestedConditions } from '@/shared/rules/commercial/conditions';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { contextFor } from '../../helpers/auth';
import {
  createContract,
  createQuote,
  TEST_CNPJ,
  TEST_CONTRACTOR_CNPJ,
} from '../../helpers/commercial';
import { resetDb } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

/**
 * Configurações → Comercial (ESPEC-FASES-2-4, G.2.1 e G.5.2; passo C4): a linha única nasce só ao
 * salvar, só owner/admin edita, o representante é proprietário ou administrador ativo, a trava
 * otimista responde 409 e o "Próximo número" só aumenta (piso na `document_sequences`).
 */

beforeEach(async () => {
  await resetDb();
});

const YEAR = agencyYear(new Date());

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    legalName: 'RECJOTA COMUNICAÇÃO LTDA.',
    tradeName: 'RecJota',
    document: '11.222.333/0001-81',
    address: 'Rua da Aurora, 100',
    cityUf: 'Recife/PE',
    email: 'contato@recjota.test',
    phone: '(81) 99999-0000',
    website: 'https://recjota.com.br',
    signerUserUlid: '',
    signerTitle: 'Sócio-administrador',
    forumCityUf: 'Recife/PE',
    quoteValidityDays: '15',
    signatureDeadlineDays: '30',
    lateFeeBpsPj: '2',
    interestMonthlyBpsPj: '1',
    correctionIndex: 'IPCA',
    incidentNoticeBusinessDays: '2',
    suboperators: '',
    nextQuoteNumber: '',
    nextContractNumber: '',
    lockVersion: '0',
    ...overrides,
  };
}

async function settingsRow() {
  const [row] = await getDb().select().from(commercialSettings);
  return row;
}

async function expectRejects<T extends Error>(
  promise: Promise<unknown>,
  kind: new (...args: never[]) => T,
): Promise<T> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(kind);
  return error as T;
}

describe('Configurações → Comercial', () => {
  it('ler a tela não grava: mostra os padrões até alguém salvar', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const view = await commercialSettingsView(await contextFor(owner));
    expect(view.canEdit).toBe(true);
    expect(view.usingDefaults).toBe(true);
    expect(view.lockVersion).toBe(0);
    expect(view.fields.legalName).not.toBe('');
    // Nasce sem CNPJ (o do material da marca não fecha o dígito): campo vazio e aviso ligado.
    expect(view.fields.document).toBe('');
    expect(view.cnpjMissing).toBe(true);
    expect(view.nextQuoteNumber).toBe(1);
    expect(view.nextContractNumber).toBe(1);
    expect(view.conditions.length).toBeGreaterThan(0);
    expect(view.signerCandidates.map((candidate) => candidate.ulid)).toContain(owner.ulid);
    expect(await commercialSettingsExists()).toBe(false);
  });

  it('o gestor lê sem editar; o criador não abre', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    const criador = await createUser({ role: RoleName.Criador });
    const view = await commercialSettingsView(await contextFor(gestor));
    expect(view.canEdit).toBe(false);
    await expectRejects(commercialSettingsView(await contextFor(criador)), ForbiddenError);
    await expectRejects(
      saveCommercialSettings(await contextFor(gestor), validInput()),
      ForbiddenError,
    );
    await expectRejects(
      saveDefaultConditions(await contextFor(gestor), {
        conditions: suggestedConditions(),
        lockVersion: 0,
      }),
      ForbiddenError,
    );
    expect(await commercialSettingsExists()).toBe(false);
  });

  it('salva os dados da contratada, cria a linha, audita e devolve a mensagem da tela', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const result = await saveCommercialSettings(
      ctx,
      validInput({ signerUserUlid: owner.ulid, lateFeeBpsPj: '2,5' }),
    );
    expect(result.message).toBe(COMMERCIAL_MESSAGES.settings.saved);
    const row = await settingsRow();
    expect(row?.contractorDocument).toBe(TEST_CNPJ);
    expect(row?.signerUserId).toBe(owner.id);
    expect(row?.lateFeeBpsPj).toBe(250);
    expect(row?.updatedBy).toBe(owner.id);
    expect(row?.lockVersion).toBe(1);
    const audits = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.subjectType, MorphType.CommercialSettings));
    expect(audits.some((entry) => entry.event === 'updated')).toBe(true);
    const view = await commercialSettingsView(ctx);
    expect(view.usingDefaults).toBe(false);
    expect(view.fields.document).toBe('11.222.333/0001-81');
    expect(view.fields.lateFeeBpsPj).toBe('2,5');
    expect(view.fields.signerUserUlid).toBe(owner.ulid);
  });

  it('salva com o CNPJ em branco (grava vazio, o aviso continua); preenchido, só CNPJ válido; limpar depois também vale', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await saveCommercialSettings(ctx, validInput({ document: '' }));
    expect(await settingsRow()).toMatchObject({ contractorDocument: '', lockVersion: 1 });
    let view = await commercialSettingsView(ctx);
    expect(view.fields.document).toBe('');
    expect(view.cnpjMissing).toBe(true);
    expect(view.usingDefaults).toBe(false);

    // O CNPJ do material da marca não fecha o dígito: volta no campo, nada é gravado.
    const invalid = await expectRejects(
      saveCommercialSettings(ctx, validInput({ document: '41.882.106/0001-47', lockVersion: '1' })),
      ValidationError,
    );
    expect(invalid.fieldErrors.document).toEqual([BR_DOCUMENT_MESSAGES.invalidCnpj]);
    expect(await settingsRow()).toMatchObject({ contractorDocument: '', lockVersion: 1 });

    await saveCommercialSettings(
      ctx,
      validInput({ document: '12.345.678/0001-95', lockVersion: '1' }),
    );
    expect((await settingsRow())?.contractorDocument).toBe(TEST_CONTRACTOR_CNPJ);
    view = await commercialSettingsView(ctx);
    expect(view.fields.document).toBe('12.345.678/0001-95');
    expect(view.cnpjMissing).toBe(false);

    await saveCommercialSettings(ctx, validInput({ document: '  ', lockVersion: '2' }));
    expect((await settingsRow())?.contractorDocument).toBe('');
    expect((await commercialSettingsView(ctx)).cnpjMissing).toBe(true);
  });

  it('linha antiga com o CNPJ inválido da marca: aviso de número errado (não de falta), e o envio segue bloqueado', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await saveCommercialSettings(ctx, validInput({ document: '' }));
    // Uma linha gravada antes da decisão C-D16 (o padrão vinha do material da marca).
    await getDb().update(commercialSettings).set({ contractorDocument: '41882106000147' });
    const view = await commercialSettingsView(ctx);
    expect(view.fields.document).toBe('41.882.106/0001-47');
    expect(view.cnpjMissing).toBe(false);
    expect(view.cnpjInvalid).toBe(true);

    await getDb().update(commercialSettings).set({ contractorDocument: '' });
    const blank = await commercialSettingsView(ctx);
    expect(blank.cnpjMissing).toBe(true);
    expect(blank.cnpjInvalid).toBe(false);

    await getDb().update(commercialSettings).set({ contractorDocument: TEST_CONTRACTOR_CNPJ });
    const valid = await commercialSettingsView(ctx);
    expect(valid.cnpjMissing).toBe(false);
    expect(valid.cnpjInvalid).toBe(false);
  });

  it('CNPJ inválido e representante que não é owner/admin ativo voltam no campo (422)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor });
    const inactiveAdmin = await createUser({ role: RoleName.Admin, isActive: false });
    const ctx = await contextFor(owner);
    const invalid = await expectRejects(
      saveCommercialSettings(ctx, validInput({ document: '11.222.333/0001-80' })),
      ValidationError,
    );
    expect(Object.keys(invalid.fieldErrors)).toContain('document');
    for (const signer of [gestor, inactiveAdmin]) {
      const error = await expectRejects(
        saveCommercialSettings(ctx, validInput({ signerUserUlid: signer.ulid })),
        ValidationError,
      );
      expect(error.fieldErrors.signerUserUlid).toEqual([
        COMMERCIAL_MESSAGES.settings.signerMustBeManager,
      ]);
    }
    expect(await commercialSettingsExists()).toBe(false);
  });

  it('versão velha → 409 com o texto da tela, sem gravar', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await saveCommercialSettings(ctx, validInput());
    const error = await expectRejects(
      saveCommercialSettings(ctx, validInput({ legalName: 'Outra Razão LTDA', lockVersion: '0' })),
      ConflictError,
    );
    expect(error.message).toBe(COMMERCIAL_MESSAGES.settings.conflict);
    expect((await settingsRow())?.contractorLegalName).toBe('RECJOTA COMUNICAÇÃO LTDA.');
    await expectRejects(
      saveDefaultConditions(ctx, { conditions: suggestedConditions(), lockVersion: 0 }),
      ConflictError,
    );
  });

  it('o próximo número só aumenta: abaixo do maior orçamento do ano → 422; acima vira o piso', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await createQuote({ numberYear: YEAR, numberSeq: 112 });
    const back = await expectRejects(
      saveCommercialSettings(ctx, validInput({ nextQuoteNumber: '100' })),
      ValidationError,
    );
    expect(back.fieldErrors.nextQuoteNumber).toEqual([
      COMMERCIAL_MESSAGES.settings.numberCannotGoBack(`${YEAR}/112`, 113),
    ]);

    await saveCommercialSettings(ctx, validInput({ nextQuoteNumber: '120' }));
    const [sequence] = await getDb()
      .select()
      .from(documentSequences)
      .where(and(eq(documentSequences.scope, 'quote'), eq(documentSequences.year, YEAR)));
    expect(sequence?.lastValue).toBe(119);
    expect((await commercialSettingsView(ctx)).nextQuoteNumber).toBe(120);

    // O contador passou do maior documento: o texto cita o contador, não um orçamento inexistente.
    const counter = await expectRejects(
      saveCommercialSettings(ctx, validInput({ nextQuoteNumber: '115', lockVersion: '1' })),
      ValidationError,
    );
    expect(counter.fieldErrors.nextQuoteNumber?.[0]).toContain('Use 120 ou mais');

    // Repetir o mesmo próximo número vale (nada muda) e grava o registro do ajuste uma vez só.
    await saveCommercialSettings(ctx, validInput({ nextQuoteNumber: '120', lockVersion: '1' }));
    const floors = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.event, 'sequence_floor'));
    expect(floors.length).toBeGreaterThanOrEqual(1);
  });

  it('o próximo número de contrato tem a própria série', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { contract } = await createContract();
    await getDb()
      .update(contracts)
      .set({ numberYear: YEAR, numberSeq: 45 })
      .where(eq(contracts.id, contract.id));
    const error = await expectRejects(
      saveCommercialSettings(ctx, validInput({ nextContractNumber: '10' })),
      ValidationError,
    );
    expect(error.fieldErrors.nextContractNumber).toEqual([
      COMMERCIAL_MESSAGES.settings.contractNumberCannotGoBack(`${YEAR}/045`, 46),
    ]);
    await saveCommercialSettings(ctx, validInput({ nextContractNumber: '46' }));
    expect((await commercialSettingsView(ctx)).nextContractNumber).toBe(46);
  });

  it('salva as condições padrão; bloco repetido volta como erro de validação', async () => {
    const admin = await createUser({ role: RoleName.Admin });
    const ctx = await contextFor(admin);
    const conditions = suggestedConditions().slice(0, 3);
    const changed = conditions.map((condition, index) =>
      index === 0 ? { ...condition, body: 'Pagamento em 2x no Pix.' } : condition,
    );
    const result = await saveDefaultConditions(ctx, { conditions: changed, lockVersion: 0 });
    expect(result.message).toBe(COMMERCIAL_MESSAGES.settings.conditionsSaved);
    const row = await settingsRow();
    expect(row?.defaultConditions).toHaveLength(3);
    expect(row?.defaultConditions[0]?.body).toBe('Pagamento em 2x no Pix.');
    expect(row?.lockVersion).toBe(1);
    const firstCondition = conditions[0];
    if (firstCondition === undefined) throw new Error('sem condição sugerida');
    await expectRejects(
      saveDefaultConditions(ctx, {
        conditions: [firstCondition, firstCondition],
        lockVersion: 1,
      }),
      ValidationError,
    );
  });
});
