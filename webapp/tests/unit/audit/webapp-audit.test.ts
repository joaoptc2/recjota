import { describe, expect, it } from 'vitest';
import { AUDITABLE_ATTRIBUTES } from '@/server/audit';
import {
  WEBAPP_AUDITABLE_ATTRIBUTES,
  WEBAPP_AUDITABLE_MORPH,
  webappAuditProperties,
} from '@/server/audit/webapp';
import { LARAVEL_MORPH_CLASSES, MorphType } from '@/server/db/schema';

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
    ]);
    for (const column of ['pin_encrypted', 'watermark_hash', 'lock_version', 'release_version']) {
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
    expect(Object.keys(WEBAPP_AUDITABLE_ATTRIBUTES).sort()).toEqual([
      'CommercialLead',
      'CommercialSettings',
      'Contract',
      'Gallery',
      'Quote',
      'ServiceCatalogItem',
    ]);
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
