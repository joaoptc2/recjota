import { describe, expect, it } from 'vitest';
import {
  ApprovalLinkAccess,
  ComplianceArea,
  ComplianceCheckStatus,
  ComplianceIdentityKind,
  ConsentChannel,
  ContentIdeaStatus,
  FinanceEventSource,
  FinanceEventType,
  FinanceTaxRegime,
  GalleryEventKind,
  GalleryPackageSource,
  IdentificationPlacement,
  ImageSubjectKind,
  MaterialItemKind,
  MaterialItemStatus,
  MaterialRequestStatus,
  PatientPresence,
  ServiceUnit,
} from '@/shared/enums';
import { laravelEnums } from './laravel-enums';

/**
 * Enums da Fase 5 (ESPEC-FASE-5, A.7; trilha F0): só do webapp (o catálogo do Laravel não muda),
 * com os valores do banco e um rótulo pt-BR para cada valor. Os enums alterados ganham os valores
 * novos no fim (a ordem dos de antes não muda).
 */

const NEW_ENUMS = {
  ApprovalLinkAccess: [ApprovalLinkAccess, ['decide', 'comment', 'view']],
  ContentIdeaStatus: [
    ContentIdeaStatus,
    ['draft', 'awaiting_client', 'approved', 'changes_requested', 'rejected', 'canceled'],
  ],
  MaterialRequestStatus: [MaterialRequestStatus, ['draft', 'open', 'completed', 'canceled']],
  MaterialItemKind: [MaterialItemKind, ['media', 'text']],
  MaterialItemStatus: [
    MaterialItemStatus,
    ['pending', 'sent', 'unavailable', 'accepted', 'dismissed'],
  ],
  ComplianceArea: [ComplianceArea, ['unset', 'medical', 'non_medical']],
  ComplianceIdentityKind: [ComplianceIdentityKind, ['physician', 'establishment']],
  IdentificationPlacement: [IdentificationPlacement, ['each_piece', 'profile_bio']],
  ComplianceCheckStatus: [ComplianceCheckStatus, ['draft', 'confirmed']],
  PatientPresence: [PatientPresence, ['unknown', 'none', 'anonymized', 'recognizable']],
  ImageSubjectKind: [ImageSubjectKind, ['patient', 'staff', 'other']],
  ConsentChannel: [ConsentChannel, ['instagram', 'facebook', 'site', 'paid_ads', 'print', 'other']],
  GalleryPackageSource: [GalleryPackageSource, ['custom', 'catalog', 'contract']],
  FinanceTaxRegime: [FinanceTaxRegime, ['simples_nacional', 'outro']],
} as const;

describe('enums da Fase 5', () => {
  it.each(Object.entries(NEW_ENUMS))(
    '%s: valores do banco e rótulo pt-BR para cada um',
    (_name, [enumObject, values]) => {
      expect([...enumObject.values]).toEqual([...values]);
      for (const value of values) {
        const label = (enumObject.label as (value: string) => string)(value);
        expect(label, value).not.toBe(value);
        expect(label.length, value).toBeGreaterThan(1);
      }
    },
  );

  it('são só do webapp: nenhum está no catálogo do Laravel', () => {
    for (const name of Object.keys(NEW_ENUMS)) {
      expect(Object.keys(laravelEnums), name).not.toContain(name);
    }
  });

  it('ContentIdeaStatus.decided e isDecided: aprovado, ajuste pedido e descartado', () => {
    expect([...ContentIdeaStatus.decided].sort()).toEqual([
      'approved',
      'changes_requested',
      'rejected',
    ]);
    expect(ContentIdeaStatus.isDecided('approved')).toBe(true);
    expect(ContentIdeaStatus.isDecided('awaiting_client')).toBe(false);
    expect(ContentIdeaStatus.isDecided('canceled')).toBe(false);
  });

  it('FinanceTaxRegime: Simples Nacional é o padrão; o imposto se chama DAS só no Simples (D-D6/D-D8)', () => {
    expect(FinanceTaxRegime.default).toBe('simples_nacional');
    expect(FinanceTaxRegime.taxName('simples_nacional')).toBe('DAS');
    expect(FinanceTaxRegime.taxName('outro')).toBe('imposto');
  });

  it('enums alterados: os valores novos entram no fim, sem mexer na ordem dos de antes', () => {
    expect(ServiceUnit.values.at(-1)).toBe('pacote_fotos');
    expect(ServiceUnit.values.indexOf('pacote_fotos')).toBe(ServiceUnit.values.length - 1);
    expect(GalleryEventKind.values.slice(-3)).toEqual([
      'deadline_extended',
      'extras_billed',
      'media_purged',
    ]);
    expect(FinanceEventType.values.at(-1)).toBe('materialized_from_gallery');
    expect(FinanceEventSource.values.at(-1)).toBe('galeria');
    for (const [enumObject, value] of [
      [ServiceUnit, 'pacote_fotos'],
      [GalleryEventKind, 'deadline_extended'],
      [GalleryEventKind, 'extras_billed'],
      [GalleryEventKind, 'media_purged'],
      [FinanceEventType, 'materialized_from_gallery'],
      [FinanceEventSource, 'galeria'],
    ] as const) {
      const label = (enumObject.label as (value: string) => string)(value);
      expect(label, value).not.toBe(value);
    }
  });
});
