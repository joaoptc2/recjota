import { describe, expect, it } from 'vitest';
import { PatientPresence, PostStatus } from '@/shared/enums';
import {
  CONSENT_MESSAGES,
  CONSENT_ROUTES,
  consentDateLabel,
  consentDownloadName,
  consentFileDirectory,
  consentStatus,
  coverageBlocksPublishing,
  isConsentDate,
  isExpiringSoon,
  isLoweringPresence,
  isRaisingPresence,
  matchesConsentFilter,
  mediaConsentCoverage,
  parseConsentListFilter,
  parsePatientFilter,
  patientBadgeLabel,
  revokeQuestion,
  validConsentsSummary,
  withdrawOutcomeFor,
  withdrawSummary,
  withPatientFilter,
} from '@/shared/rules/consents';
import {
  consentCreateSchema,
  consentDeleteSchema,
  consentLinkSchema,
  consentUpdateSchema,
  patientPresenceSchema,
} from '@/shared/schemas/consents';

const valid = { revokedAt: null, hasFile: true, validUntil: null };

describe('situação do termo (CFM-D11)', () => {
  it('sem arquivo fica incompleta; com arquivo e sem prazo, válida', () => {
    expect(consentStatus({ ...valid, hasFile: false }, '2027-01-10')).toBe('incomplete');
    expect(consentStatus(valid, '2027-01-10')).toBe('valid');
  });

  it('vale até o último dia (no fuso do cliente, que chega como data local) e vence no seguinte', () => {
    const consent = { ...valid, validUntil: '2027-01-10' };
    expect(consentStatus(consent, '2027-01-10')).toBe('valid');
    expect(consentStatus(consent, '2027-01-11')).toBe('expired');
  });

  it('revogada vence tudo (mesmo sem arquivo ou vencida); vencida vem antes de incompleta', () => {
    expect(
      consentStatus(
        { revokedAt: new Date(), hasFile: false, validUntil: '2020-01-01' },
        '2027-01-01',
      ),
    ).toBe('revoked');
    expect(
      consentStatus({ revokedAt: null, hasFile: false, validUntil: '2020-01-01' }, '2027-01-01'),
    ).toBe('expired');
  });

  it('vence em breve: até 15 dias (inclusive), nunca o vencido', () => {
    expect(isExpiringSoon('2027-01-25', '2027-01-10')).toBe(true);
    expect(isExpiringSoon('2027-01-10', '2027-01-10')).toBe(true);
    expect(isExpiringSoon('2027-01-26', '2027-01-10')).toBe(false);
    expect(isExpiringSoon('2027-01-09', '2027-01-10')).toBe(false);
    expect(isExpiringSoon(null, '2027-01-10')).toBe(false);
  });

  it('filtro da lista e resumo do criador', () => {
    expect(parseConsentListFilter('vencidas')).toBe('vencidas');
    expect(parseConsentListFilter(['revogadas'])).toBe('revogadas');
    expect(parseConsentListFilter('qualquer')).toBe('todas');
    expect(matchesConsentFilter('expired', 'vencidas')).toBe(true);
    expect(matchesConsentFilter('valid', 'vencidas')).toBe(false);
    expect(matchesConsentFilter('revoked', 'todas')).toBe(true);
    expect(validConsentsSummary(0)).toBe('Nenhuma autorização válida');
    expect(validConsentsSummary(1)).toBe('1 autorização válida');
    expect(validConsentsSummary(2)).toBe('2 autorizações válidas');
  });

  it('datas: calendário e rótulo', () => {
    expect(isConsentDate('2027-02-29')).toBe(false);
    expect(isConsentDate('2028-02-29')).toBe(true);
    expect(isConsentDate('10/01/2027')).toBe(false);
    expect(consentDateLabel('2027-01-10')).toBe('10/01/2027');
  });
});

describe('cobertura da mídia (CFM-D10)', () => {
  it('sem paciente não precisa; sem classificação é só isso', () => {
    expect(mediaConsentCoverage(PatientPresence.None, [], '2027-01-10').kind).toBe('not_needed');
    expect(mediaConsentCoverage(PatientPresence.Unknown, [valid], '2027-01-10').kind).toBe(
      'unclassified',
    );
  });

  it('paciente sem termo, ou só com termo incompleto, falta termo válido', () => {
    expect(mediaConsentCoverage(PatientPresence.Anonymized, [], '2027-01-10').kind).toBe('missing');
    expect(
      mediaConsentCoverage(
        PatientPresence.Recognizable,
        [{ ...valid, hasFile: false }],
        '2027-01-10',
      ).kind,
    ).toBe('missing');
  });

  it('dois termos com um revogado: a foto não segue (uma das pessoas revogou)', () => {
    const coverage = mediaConsentCoverage(
      PatientPresence.Anonymized,
      [valid, { ...valid, revokedAt: '2027-01-01T00:00:00Z' }],
      '2027-01-10',
    );
    expect(coverage.kind).toBe('revoked');
    expect(coverageBlocksPublishing(coverage.kind)).toBe(true);
  });

  it('termo vencido ligado bloqueia, mesmo com outro válido', () => {
    expect(
      mediaConsentCoverage(
        PatientPresence.Anonymized,
        [valid, { ...valid, validUntil: '2027-01-09' }],
        '2027-01-10',
      ).kind,
    ).toBe('expired');
  });

  it('coberta: a validade é a menor entre os termos válidos (incompleto não conta)', () => {
    const coverage = mediaConsentCoverage(
      PatientPresence.Anonymized,
      [
        { ...valid, validUntil: '2027-06-30' },
        { ...valid, validUntil: '2027-03-31' },
        valid,
        { ...valid, hasFile: false, validUntil: '2027-01-20' },
      ],
      '2027-01-10',
    );
    expect(coverage).toEqual({ kind: 'covered', validUntil: '2027-03-31' });
    expect(coverageBlocksPublishing(coverage.kind)).toBe(false);
  });

  it('o mesmo termo, olhado depois do último dia, deixa de cobrir', () => {
    const consents = [{ ...valid, validUntil: '2027-01-10' }];
    expect(mediaConsentCoverage(PatientPresence.Anonymized, consents, '2027-01-10').kind).toBe(
      'covered',
    );
    expect(mediaConsentCoverage(PatientPresence.Anonymized, consents, '2027-01-11').kind).toBe(
      'expired',
    );
  });
});

describe('marcação de paciente (CFM-D9, revisão adversarial)', () => {
  it('"Sem classificação" → "Sem paciente" conta como baixar', () => {
    expect(isLoweringPresence(PatientPresence.Unknown, PatientPresence.None)).toBe(true);
    expect(isRaisingPresence(PatientPresence.Unknown, PatientPresence.None)).toBe(false);
  });

  it('subir: para anonimizado ou reconhecível de uma marcação menor', () => {
    expect(isRaisingPresence(PatientPresence.Unknown, PatientPresence.Anonymized)).toBe(true);
    expect(isRaisingPresence(PatientPresence.None, PatientPresence.Recognizable)).toBe(true);
    expect(isRaisingPresence(PatientPresence.Anonymized, PatientPresence.Recognizable)).toBe(true);
  });

  it('baixar: reconhecível → anonimizado e qualquer → sem paciente; igual não muda nada', () => {
    expect(isLoweringPresence(PatientPresence.Recognizable, PatientPresence.Anonymized)).toBe(true);
    expect(isLoweringPresence(PatientPresence.Anonymized, PatientPresence.None)).toBe(true);
    expect(isLoweringPresence(PatientPresence.None, PatientPresence.None)).toBe(false);
    expect(isRaisingPresence(PatientPresence.Anonymized, PatientPresence.Anonymized)).toBe(false);
  });

  it('selo da grade: "Paciente" sempre; "Sem classificação" só em cliente médico', () => {
    expect(patientBadgeLabel(PatientPresence.Anonymized, false)).toBe('Paciente');
    expect(patientBadgeLabel(PatientPresence.Recognizable, true)).toBe('Paciente');
    expect(patientBadgeLabel(PatientPresence.Unknown, true)).toBe('Sem classificação');
    expect(patientBadgeLabel(PatientPresence.Unknown, false)).toBeNull();
    expect(patientBadgeLabel(PatientPresence.None, true)).toBeNull();
  });

  it('filtro da Biblioteca', () => {
    expect(parsePatientFilter('sem-autorizacao')).toBe('sem-autorizacao');
    expect(parsePatientFilter('x')).toBe('todas');
  });
});

describe('saída do fluxo (CFM-D13)', () => {
  it('revisão, aguardando, aprovado, agendado e falhou voltam a rascunho; publicado vai para a retirada', () => {
    for (const status of [
      PostStatus.InReview,
      PostStatus.AwaitingClient,
      PostStatus.Approved,
      PostStatus.Scheduled,
      PostStatus.Failed,
    ]) {
      expect(withdrawOutcomeFor(status)).toBe('drafted');
    }
    expect(withdrawOutcomeFor(PostStatus.Published)).toBe('takedown');
    expect(withdrawOutcomeFor(PostStatus.Publishing)).toBe('publishing');
    expect(withdrawOutcomeFor(PostStatus.Draft)).toBe('untouched');
    expect(withdrawOutcomeFor(PostStatus.ChangesRequested)).toBe('untouched');
  });

  it('resumo em português, sem nome de pessoa', () => {
    expect(withdrawSummary({ drafted: 0, takedown: 0, publishing: 0 })).toBeNull();
    expect(withdrawSummary({ drafted: 1, takedown: 0, publishing: 0 })).toBe(
      '1 post voltou para rascunho.',
    );
    expect(withdrawSummary({ drafted: 2, takedown: 1, publishing: 0 })).toBe(
      '2 posts voltaram para rascunho e 1 publicado precisa ser retirado do Instagram à mão.',
    );
    expect(revokeQuestion(2, 1)).toBe(
      'Revogar esta autorização? 2 posts voltam para rascunho e 1 publicado vai para a lista de retirada à mão.',
    );
  });
});

describe('arquivo e rotas', () => {
  it('pasta do termo dentro da pasta do cliente; download sem nome original', () => {
    expect(consentFileDirectory(7, '01JABCDEFGHJKMNPQRSTVWXYZ0')).toBe(
      'clients/7/autorizacoes/01JABCDEFGHJKMNPQRSTVWXYZ0',
    );
    expect(consentDownloadName('01JABCDEFGHJKMNPQRSTVWXYZ0', 'pdf')).toBe(
      'autorizacao-01JABCDEFGHJKMNPQRSTVWXYZ0.pdf',
    );
    expect(CONSENT_ROUTES.list('C1', 'vencidas')).toBe(
      '/painel/clientes/C1/autorizacoes?situacao=vencidas',
    );
    expect(CONSENT_ROUTES.upload('T1')).toBe('/api/anexos/enviar?alvo=image_consent&id=T1');
  });
});

describe('Zod das autorizações', () => {
  const base = {
    clientUlid: '01JABCDEFGHJKMNPQRSTVWXYZ0',
    subjectKind: 'patient',
    subjectName: 'Pessoa Fictícia',
    subjectIsMinor: null,
    guardianName: '',
    purpose: 'Divulgação no Instagram',
    channels: ['instagram'],
    signedOn: '2027-01-10',
    validUntil: '',
  };

  it('aceita o termo mínimo e limpa NUL e marcas de direção do nome', () => {
    const data = consentCreateSchema.parse({
      ...base,
      subjectName: 'Pessoa\u0000 \u202eFictícia',
    });
    expect(data.subjectName).toBe('Pessoa Fictícia');
    expect(data.validUntil).toBeNull();
    expect(data.guardianName).toBeNull();
  });

  it('menor sem responsável → erro no campo do responsável', () => {
    const result = consentCreateSchema.safeParse({ ...base, subjectIsMinor: 'on' });
    expect(result.success).toBe(false);
    expect(
      result.error?.issues.map((issue) => [issue.path.join('.'), issue.message]),
    ).toContainEqual(['guardianName', CONSENT_MESSAGES.guardianRequired]);
  });

  it('responsável sem menor não é guardado', () => {
    const data = consentCreateSchema.parse({ ...base, guardianName: 'Mãe' });
    expect(data.guardianName).toBeNull();
  });

  it('validade antes da assinatura, data inexistente, canal desconhecido e finalidade curta', () => {
    const result = consentCreateSchema.safeParse({
      ...base,
      validUntil: '2027-01-09',
      purpose: 'abc',
      channels: ['tiktok'],
    });
    expect(result.success).toBe(false);
    const fields = result.error?.issues.map((issue) => issue.path.join('.'));
    expect(fields).toEqual(expect.arrayContaining(['purpose', 'channels.0']));
    expect(consentCreateSchema.safeParse({ ...base, signedOn: '2027-02-30' }).success).toBe(false);
    expect(consentCreateSchema.safeParse({ ...base, channels: [] }).success).toBe(false);
    const dates = consentCreateSchema.safeParse({ ...base, validUntil: '2027-01-09' });
    expect(dates.error?.issues[0]?.message).toBe(CONSENT_MESSAGES.validUntilBeforeSigned);
  });

  it('excluir exige digitar "excluir"; ligar aceita até 50 mídias sem repetidas', () => {
    expect(
      consentDeleteSchema.safeParse({ consentUlid: 'X', confirmation: ' Excluir ' }).success,
    ).toBe(true);
    expect(consentDeleteSchema.safeParse({ consentUlid: 'X', confirmation: 'sim' }).success).toBe(
      false,
    );
    expect(
      consentLinkSchema.parse({ consentUlid: 'X', mediaUlids: ['A', 'A', ' B '] }).mediaUlids,
    ).toEqual(['A', 'B']);
    const many = Array.from({ length: 51 }, (_, index) => `M${index}`);
    expect(consentLinkSchema.safeParse({ consentUlid: 'X', mediaUlids: many }).success).toBe(false);
  });

  it('marcação: ninguém escolhe "Sem classificação"', () => {
    expect(
      patientPresenceSchema.safeParse({
        mediaUlid: 'M',
        presence: 'unknown',
        expectedPresence: 'unknown',
      }).success,
    ).toBe(false);
    expect(
      patientPresenceSchema.parse({ mediaUlid: 'M', presence: 'none', expectedPresence: 'unknown' })
        .origin,
    ).toBe('biblioteca');
  });
});

describe('consentUpdateSchema sem a caixa de menor', () => {
  it('campo ausente vale "não"', () => {
    const parsed = consentUpdateSchema.parse({
      consentUlid: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      subjectKind: 'patient',
      subjectName: 'Nome',
      purpose: 'Divulgação no Instagram',
      channels: ['instagram'],
      signedOn: '2026-12-01',
    });
    expect(parsed.subjectIsMinor).toBe(false);
    expect(parsed.validUntil).toBeNull();
  });
});

describe('filtro "Paciente" na URL da Biblioteca', () => {
  it('acrescenta ?paciente= e volta para a página 1; "Todas" não leva parâmetro', () => {
    expect(withPatientFilter('/painel/biblioteca?cliente=A&pagina=3', 'com-paciente')).toBe(
      '/painel/biblioteca?cliente=A&paciente=com-paciente',
    );
    expect(withPatientFilter('/painel/biblioteca', 'sem-autorizacao')).toBe(
      '/painel/biblioteca?paciente=sem-autorizacao',
    );
    expect(withPatientFilter('/painel/biblioteca?cliente=A', 'todas')).toBe(
      '/painel/biblioteca?cliente=A',
    );
    expect(parsePatientFilter(['sem-classificacao'])).toBe('sem-classificacao');
    expect(parsePatientFilter('qualquer')).toBe('todas');
  });
});
