import { describe, expect, it } from 'vitest';
import { AUDITABLE_ATTRIBUTES } from '@/server/audit';
import {
  WEBAPP_AUDITABLE_ATTRIBUTES,
  WEBAPP_AUDITABLE_MORPH,
  webappAuditProperties,
} from '@/server/audit/webapp';
import { LARAVEL_MORPH_CLASSES, MorphType } from '@/server/db/schema';
import { isSensitiveKey } from '@/server/lib/logger';

/**
 * Auditoria das entidades só do webapp (ESPEC-FASES-2-4, A.6): mesmo formato do spatie, lista
 * própria (o `AUDITABLE_ATTRIBUTES` do Laravel não muda) e sempre com `properties.client_id`.
 */
describe('auditoria do webapp', () => {
  it('a galeria audita título, status, modo, pacote, preço, prazos e paciente; nada de PIN, hash ou versão', () => {
    expect(WEBAPP_AUDITABLE_ATTRIBUTES.Gallery).toEqual([
      'title',
      'status',
      'mode',
      'included_count',
      'extra_price_cents',
      'selection_due_at',
      'expires_at',
      'contains_patients',
      // Fase 5 (ESPEC-FASE-5, F0): pacote, guarda e apagamento dos arquivos.
      'package_source',
      'package_name',
      'package_price_cents',
      'retention_hold',
      'raw_purge_after',
      'delivered_purge_after',
      'raw_purged_at',
      'delivered_purged_at',
    ]);
    for (const column of [
      'pin_encrypted',
      'watermark_hash',
      'lock_version',
      'release_version',
      'purge_notice_stage',
    ]) {
      expect(WEBAPP_AUDITABLE_ATTRIBUTES.Gallery as readonly string[]).not.toContain(column);
    }
  });

  it('lista própria: não entra no AUDITABLE_ATTRIBUTES do Laravel; apelido fora do LARAVEL_MORPH_CLASSES', () => {
    expect(Object.keys(AUDITABLE_ATTRIBUTES)).not.toContain('Gallery');
    expect(WEBAPP_AUDITABLE_MORPH.Gallery).toBe(MorphType.Gallery);
    expect(MorphType.Gallery).toBe('gallery');
    expect(Object.keys(LARAVEL_MORPH_CLASSES)).not.toContain('gallery');
  });

  it('created: attributes com as colunas auditáveis e client_id', () => {
    const properties = webappAuditProperties(
      'Gallery',
      'created',
      null,
      {
        id: 9,
        title: 'Sessão de março',
        status: 'draft',
        mode: 'selection',
        included_count: 25,
        extra_price_cents: 4000,
        selection_due_at: new Date('2026-03-10T15:00:00.000Z'),
        expires_at: null,
        contains_patients: true,
        pin_encrypted: 'cifrado',
      },
      42,
    );
    expect(properties).toEqual({
      attributes: {
        title: 'Sessão de março',
        status: 'draft',
        mode: 'selection',
        included_count: 25,
        extra_price_cents: 4000,
        selection_due_at: expect.any(String),
        expires_at: null,
        contains_patients: true,
      },
      client_id: 42,
    });
    expect(JSON.stringify(properties)).not.toContain('cifrado');
  });

  it('updated: só o que mudou (attributes e old); sem mudança auditável não grava', () => {
    const before = { title: 'A', status: 'open', pin_encrypted: 'x' };
    const after = { title: 'A', status: 'submitted', pin_encrypted: 'y' };
    expect(webappAuditProperties('Gallery', 'updated', before, after, 7)).toEqual({
      attributes: { status: 'submitted' },
      old: { status: 'open' },
      client_id: 7,
    });
    expect(
      webappAuditProperties(
        'Gallery',
        'updated',
        { title: 'A', pin_encrypted: 'x' },
        { title: 'A', pin_encrypted: 'y' },
        7,
      ),
    ).toBeNull();
  });

  it('comercial (Fase 3): as 5 entradas, nunca token, OTP, hash, snapshot ou lock_version', () => {
    expect(Object.keys(WEBAPP_AUDITABLE_ATTRIBUTES)).toEqual(
      expect.arrayContaining([
        'CommercialLead',
        'CommercialSettings',
        'Contract',
        'Gallery',
        'Quote',
        'ServiceCatalogItem',
      ]),
    );
    expect(WEBAPP_AUDITABLE_MORPH).toMatchObject({
      Quote: 'quote',
      Contract: 'contract',
      CommercialLead: 'commercial_lead',
      ServiceCatalogItem: 'service_catalog_item',
      CommercialSettings: 'commercial_settings',
    });
    for (const model of [
      'Quote',
      'Contract',
      'CommercialLead',
      'ServiceCatalogItem',
      'CommercialSettings',
    ] as const) {
      expect(Object.keys(AUDITABLE_ATTRIBUTES)).not.toContain(model);
      expect(Object.keys(LARAVEL_MORPH_CLASSES)).not.toContain(WEBAPP_AUDITABLE_MORPH[model]);
      for (const column of [
        'lock_version',
        'token_hash',
        'code_hash',
        'snapshot',
        'content_sha256',
        'document_html',
      ]) {
        expect(WEBAPP_AUDITABLE_ATTRIBUTES[model] as readonly string[]).not.toContain(column);
      }
    }
  });

  it('orçamento de contato (sem cliente) audita sem client_id; o de cliente leva client_id', () => {
    expect(
      webappAuditProperties('Quote', 'created', null, { title: 'Pacote', status: 'draft' }, null),
    ).toEqual({ attributes: { title: 'Pacote', status: 'draft' } });
    expect(
      webappAuditProperties(
        'Quote',
        'updated',
        { title: 'Pacote', status: 'draft', lock_version: 1 },
        { title: 'Pacote', status: 'sent', lock_version: 2 },
        7,
      ),
    ).toEqual({ attributes: { status: 'sent' }, old: { status: 'draft' }, client_id: 7 });
  });

  it('sem cliente (contato da Fase 3) não grava client_id', () => {
    expect(webappAuditProperties('Gallery', 'deleted', { title: 'A' }, null, null)).toEqual({
      old: { title: 'A' },
    });
  });
});

/**
 * Fase 5 (ESPEC-FASE-5, F0 e A.7): pessoa sem conta, tema, pedido, perfil CFM, conferência e termo.
 * Nome de paciente nunca na auditoria (CFM-D11): o termo não audita nome, responsável, finalidade
 * nem nota da revogação.
 */
describe('auditoria do webapp (Fase 5)', () => {
  it('as 12 entradas: as 6 de antes e as 6 novas', () => {
    expect(Object.keys(WEBAPP_AUDITABLE_ATTRIBUTES).sort()).toEqual([
      'ApprovalGuest',
      'ClientComplianceProfile',
      'CommercialLead',
      'CommercialSettings',
      'ContentIdea',
      'Contract',
      'Gallery',
      'ImageConsent',
      'MaterialRequest',
      'PostComplianceCheck',
      'Quote',
      'ServiceCatalogItem',
    ]);
  });

  it('apelidos novos no MorphType, fora do Laravel e da lista do Laravel', () => {
    expect(WEBAPP_AUDITABLE_MORPH).toMatchObject({
      ApprovalGuest: 'approval_guest',
      ContentIdea: 'content_idea',
      MaterialRequest: 'material_request',
      ClientComplianceProfile: 'client_compliance_profile',
      PostComplianceCheck: 'post_compliance_check',
      ImageConsent: 'image_consent',
    });
    for (const model of [
      'ApprovalGuest',
      'ContentIdea',
      'MaterialRequest',
      'ClientComplianceProfile',
      'PostComplianceCheck',
      'ImageConsent',
    ] as const) {
      expect(Object.keys(AUDITABLE_ATTRIBUTES)).not.toContain(model);
      expect(Object.keys(LARAVEL_MORPH_CLASSES)).not.toContain(WEBAPP_AUDITABLE_MORPH[model]);
      expect(Object.values(MorphType)).toContain(WEBAPP_AUDITABLE_MORPH[model]);
    }
  });

  it('termo de imagem: nunca nome, responsável, finalidade, nota da revogação ou caminho do arquivo', () => {
    const columns = WEBAPP_AUDITABLE_ATTRIBUTES.ImageConsent as readonly string[];
    for (const column of [
      'subject_name_encrypted',
      'subject_name',
      'guardian_name_encrypted',
      'guardian_name',
      'purpose',
      'revocation_note',
      'file_path',
      'file_sha256',
    ]) {
      expect(columns).not.toContain(column);
    }
    const properties = webappAuditProperties(
      'ImageConsent',
      'created',
      null,
      {
        subject_kind: 'patient',
        subject_is_minor: false,
        channels: ['instagram'],
        signed_on: '2026-03-01',
        valid_until: null,
        revoked_at: null,
        has_file: true,
        subject_name_encrypted: 'cifrado-nome',
        purpose: 'Divulgação do tratamento de Maria',
        revocation_note: 'Maria pediu',
      },
      42,
    );
    const text = JSON.stringify(properties);
    expect(text).not.toContain('Maria');
    expect(text).not.toContain('cifrado-nome');
    expect(properties?.client_id).toBe(42);
  });

  it('conferência CFM: só status, versão do post e confirmação (respostas e justificativa ficam fora)', () => {
    expect(WEBAPP_AUDITABLE_ATTRIBUTES.PostComplianceCheck).toEqual([
      'status',
      'post_version',
      'confirmed_at',
    ]);
  });

  it('perfil CFM: todas as colunas de identificação, nada de quem marcou', () => {
    expect(WEBAPP_AUDITABLE_ATTRIBUTES.ClientComplianceProfile).toEqual(
      expect.arrayContaining(['area', 'crm_number', 'crm_state', 'rqe_number', 'bio_checked_at']),
    );
    for (const column of ['bio_checked_by', 'created_by', 'lock_version']) {
      expect(
        WEBAPP_AUDITABLE_ATTRIBUTES.ClientComplianceProfile as readonly string[],
      ).not.toContain(column);
    }
  });

  it('nenhuma coluna auditada do webapp é chave sensível do logger (a auditoria a tiraria em silêncio)', () => {
    const sensitive = Object.entries(WEBAPP_AUDITABLE_ATTRIBUTES).flatMap(([model, columns]) =>
      (columns as readonly string[]).filter(isSensitiveKey).map((column) => `${model}.${column}`),
    );
    expect(sensitive).toEqual([]);
  });
});
