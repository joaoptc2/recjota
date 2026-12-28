import { describe, expect, it } from 'vitest';
import {
  AcceptanceChannel,
  CommercialEventType,
  ContractStatus,
  ContractVersionStatus,
  LeadStatus,
  QuoteStatus,
  QuoteVersionStatus,
  SignerParty,
  SignerStatus,
} from '@/shared/enums';
import { InvalidStateTransition } from '@/shared/errors';

/** Situações do comercial e as transições permitidas (ESPEC-FASES-2-4, G.3.1). */

function matrix<V extends string>(
  values: readonly V[],
  allowed: Record<V, V[]>,
  can: (from: V, to: V) => boolean,
  assert: (from: V, to: V) => void,
) {
  for (const from of values) {
    for (const to of values) {
      const expected = allowed[from].includes(to);
      expect(can(from, to), `${from} → ${to}`).toBe(expected);
      if (expected) {
        expect(() => assert(from, to)).not.toThrow();
      } else {
        expect(() => assert(from, to)).toThrow(InvalidStateTransition);
      }
    }
  }
}

describe('QuoteStatus', () => {
  it('rótulos e matriz completa (6 × 6)', () => {
    expect(QuoteStatus.values.map((s) => QuoteStatus.label(s))).toEqual([
      'Rascunho',
      'Enviado',
      'Aceito',
      'Recusado',
      'Vencido',
      'Cancelado',
    ]);
    matrix(
      QuoteStatus.values,
      {
        draft: ['sent'],
        sent: ['sent', 'accepted', 'declined', 'expired', 'canceled'],
        declined: ['sent', 'canceled'],
        expired: ['sent', 'canceled'],
        accepted: ['canceled'],
        canceled: [],
      },
      QuoteStatus.canTransitionTo,
      QuoteStatus.assertCanTransitionTo,
    );
  });

  it('a mensagem da transição ilegal diz o que fazer (409)', () => {
    try {
      QuoteStatus.assertCanTransitionTo('canceled', 'sent');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidStateTransition);
      expect((error as InvalidStateTransition).status).toBe(409);
      expect((error as Error).message).toBe(
        'Não é possível mudar o orçamento de "Cancelado" para "Enviado". Atualize a página para ver a situação atual e tente de novo.',
      );
    }
  });

  it('revisão, edição e o que o cliente vê', () => {
    expect(QuoteStatus.values.filter(QuoteStatus.isRevisable)).toEqual([
      'sent',
      'declined',
      'expired',
    ]);
    expect(QuoteStatus.values.filter(QuoteStatus.isEditable)).toEqual([
      'draft',
      'sent',
      'declined',
      'expired',
    ]);
    expect(QuoteStatus.values.filter(QuoteStatus.clientCanSee)).not.toContain('draft');
  });
});

describe('QuoteVersionStatus e ContractVersionStatus', () => {
  it('versão do orçamento: draft → sent → superseded; draft → discarded', () => {
    matrix(
      QuoteVersionStatus.values,
      { draft: ['sent', 'discarded'], sent: ['superseded'], superseded: [], discarded: [] },
      QuoteVersionStatus.canTransitionTo,
      QuoteVersionStatus.assertCanTransitionTo,
    );
    expect(QuoteVersionStatus.values.filter(QuoteVersionStatus.clientCanSee)).toEqual([
      'sent',
      'superseded',
    ]);
  });

  it('versão do contrato: draft → sent → signed | superseded; draft → discarded', () => {
    matrix(
      ContractVersionStatus.values,
      {
        draft: ['sent', 'discarded'],
        sent: ['signed', 'superseded'],
        superseded: [],
        signed: [],
        discarded: [],
      },
      ContractVersionStatus.canTransitionTo,
      ContractVersionStatus.assertCanTransitionTo,
    );
  });
});

describe('ContractStatus, SignerStatus e LeadStatus', () => {
  it('contrato: draft → awaiting → signed; corrigir volta a draft; cancelar antes de assinar', () => {
    matrix(
      ContractStatus.values,
      {
        draft: ['awaiting_signatures', 'canceled'],
        awaiting_signatures: ['signed', 'draft', 'canceled'],
        signed: [],
        canceled: [],
      },
      ContractStatus.canTransitionTo,
      ContractStatus.assertCanTransitionTo,
    );
    expect(ContractStatus.clientCanSee('draft')).toBe(false);
  });

  it('signatário: pending → signed | declined | voided; corrigir anula assinado e recusado', () => {
    matrix(
      SignerStatus.values,
      {
        pending: ['signed', 'declined', 'voided'],
        signed: ['voided'],
        declined: ['voided'],
        voided: [],
      },
      SignerStatus.canTransitionTo,
      SignerStatus.assertCanTransitionTo,
    );
    expect(SignerParty.signOrder('contratada')).toBe(1);
    expect(SignerParty.signOrder('contratante')).toBe(2);
  });

  it('contato: open → converted | lost; lost → open', () => {
    matrix(
      LeadStatus.values,
      { open: ['converted', 'lost'], converted: [], lost: ['open'] },
      LeadStatus.canTransitionTo,
      LeadStatus.assertCanTransitionTo,
    );
    expect(LeadStatus.label('open')).toBe('Em negociação');
  });
});

describe('outros enums do comercial', () => {
  it('canal do aceite: link e portal exigem documento (prova com código)', () => {
    expect(AcceptanceChannel.values.filter(AcceptanceChannel.isVerified)).toEqual([
      'link',
      'portal',
    ]);
  });

  it('os 36 tipos de evento da trilha, todos com rótulo em pt-BR', () => {
    expect(CommercialEventType.values).toHaveLength(36);
    for (const type of CommercialEventType.values) {
      expect(CommercialEventType.label(type), type).not.toBe(type);
    }
    expect(CommercialEventType.values).toContain('restore.cleared');
  });
});
