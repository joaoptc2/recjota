import { describe, expect, it } from 'vitest';
import { revokedLinksNoun } from '@/server/modules/users/rules';
import { DocumentSequenceScope } from '@/shared/enums';
import { signedContractsWarning } from '@/shared/rules/commercial/lgpd';
import {
  COMMERCIAL_RESTORE_TEXT,
  missingAfterRestoreLine,
  resendOrCheckLine,
  sequencesSkippedLine,
} from '@/shared/rules/commercial/restore';
import {
  COMMERCIAL_HEALTH_TEXT,
  CONTRACT_REMINDER_STAGES,
  EXPIRE_QUOTES_PATTERN,
  EXPIRE_QUOTES_SCHEDULER_ID,
  QUOTE_REMINDER_STAGES,
  quoteExpiringStage,
  REMIND_COMMERCIAL_PATTERN,
  REMIND_COMMERCIAL_SCHEDULER_ID,
} from '@/shared/rules/commercial/routines';
import { formatDocumentNumber } from '@/shared/rules/document-number';

/** Regras puras do C8/C9 (ESPEC-FASES-2-4, A.11, A.14, A.15, A.17, G.7–G.9). */
describe('rotinas do comercial (C8)', () => {
  it('nomes e horários dos agendadores: vencimento de hora em hora (:07) e lembretes às 09:20 de Recife', () => {
    expect(EXPIRE_QUOTES_SCHEDULER_ID).toBe('expirar-orcamentos');
    expect(EXPIRE_QUOTES_PATTERN).toBe('7 * * * *');
    expect(REMIND_COMMERCIAL_SCHEDULER_ID).toBe('lembrar-comercial');
    expect(REMIND_COMMERCIAL_PATTERN).toBe('20 12 * * *');
  });

  it('estágios: orçamento 3 dias antes e no último dia; contrato 3 e 7 dias depois da vez do contratante', () => {
    expect(QUOTE_REMINDER_STAGES.map((stage) => stage.offsetDays)).toEqual([-3, 0]);
    expect(CONTRACT_REMINDER_STAGES.map((stage) => stage.offsetDays)).toEqual([3, 7]);
    expect(quoteExpiringStage(1)).toBe('three_days');
    expect(quoteExpiringStage(2)).toBe('last_day');
  });

  it('textos da Saúde: título, contagem e o botão', () => {
    expect(COMMERCIAL_HEALTH_TEXT.title).toBe('Documentos comerciais');
    expect(COMMERCIAL_HEALTH_TEXT.failedLabel(2)).toBe('PDFs com falha: 2');
    expect(COMMERCIAL_HEALTH_TEXT.retry).toBe('Gerar PDF de novo');
  });
});

describe('LGPD e guarda do comercial (C9)', () => {
  it('o aviso da exclusão com contrato assinado é o da ESPEC (G.9)', () => {
    expect(signedContractsWarning(2)).toBe(
      'Este cliente tem 2 contratos assinados. A exclusão apaga também os contratos e as evidências de assinatura. Baixe os PDFs assinados antes, em Comercial → Contratos.',
    );
    expect(signedContractsWarning(1)).toContain('Este cliente tem 1 contrato assinado.');
  });

  it('números pulados: intervalo ou número único, com o nome do documento', () => {
    const first = formatDocumentNumber(DocumentSequenceScope.Quote, 2026, 114);
    const last = formatDocumentNumber(DocumentSequenceScope.Quote, 2026, 116);
    expect(sequencesSkippedLine(DocumentSequenceScope.Quote, 2026, 114, 116)).toContain(
      `Números ${first} a ${last} de orçamento pulados pela restauração`,
    );
    expect(sequencesSkippedLine(DocumentSequenceScope.Contract, 2026, 7, 7)).toContain(
      `Números ${formatDocumentNumber(DocumentSequenceScope.Contract, 2026, 7)} de contrato pulados`,
    );
  });

  it('"Reenvie ou confira" com o número e a parte; sem número, o ULID', () => {
    expect(resendOrCheckLine('2026/113', 'Clínica Sol', '01J')).toBe(
      'Reenvie ou confira: 2026/113 (Clínica Sol)',
    );
    expect(resendOrCheckLine(null, null, '01JABC')).toBe('Reenvie ou confira: 01JABC');
    expect(missingAfterRestoreLine('01JABC')).toContain('01JABC');
  });

  it('o aviso do laravel-rollback concorda em número', () => {
    expect(COMMERCIAL_RESTORE_TEXT.laravelRollback(2, 1)).toContain(
      '2 orçamentos e 1 contrato não existem no Laravel',
    );
    expect(COMMERCIAL_RESTORE_TEXT.acceptedQuotes(1)).toContain('1 orçamento aceito');
  });

  it('a mensagem de links revogados cita o comercial só quando havia link comercial', () => {
    expect(revokedLinksNoun({ approvalLinks: 1, galleryLinks: 0, commercialLinks: 0 })).toBe(
      'links de aprovação',
    );
    expect(revokedLinksNoun({ approvalLinks: 0, galleryLinks: 0, commercialLinks: 2 })).toBe(
      'links de orçamento ou contrato',
    );
    expect(revokedLinksNoun({ approvalLinks: 1, galleryLinks: 0, commercialLinks: 1 })).toBe(
      'links de aprovação e de orçamento ou contrato',
    );
    expect(revokedLinksNoun({ approvalLinks: 1, galleryLinks: 1, commercialLinks: 1 })).toBe(
      'links de aprovação, de galeria e de orçamento ou contrato',
    );
    expect(revokedLinksNoun({ approvalLinks: 1, galleryLinks: 3 })).toBe(
      'links de aprovação e de galeria',
    );
  });
});
