import { describe, expect, it } from 'vitest';
import { NotificationType } from '@/server/db/schema';
import type { PushMessage } from '@/shared/rules/push';
import {
  contentPlanAwaitingPush,
  contentPlanDecidedPush,
  FASE5_PUSH_ROUTES,
  galleryExtrasPaidPush,
  galleryPurgeScheduledPush,
  imageConsentExpiredPush,
  imageConsentExpiringPush,
  imageConsentRevokedPush,
  materialItemMarkedPush,
  materialRequestedPush,
  materialRequestReadyPush,
  PUSH_LIMITS,
} from '@/shared/rules/push';

/**
 * Textos de push da Fase 5 (ESPEC-FASE-5, A.5; trilha F0): os 10 tipos novos de notificação têm o
 * seu texto, caminho do próprio site e `tag`; nenhum leva nome de paciente (CFM-D11), token,
 * finalidade do termo ou termo técnico.
 */

const CLIENT = '01JCLIENTE000000000000000A';
const OTHER = '01JOUTRO0000000000000000AB';
const LONG = 'x'.repeat(400);

function assertShape(push: PushMessage): void {
  // O corte acrescenta as reticências (a mesma folga de `push-rules.test.ts`).
  expect(push.title.length).toBeLessThanOrEqual(PUSH_LIMITS.title + 3);
  expect(push.body.length).toBeLessThanOrEqual(PUSH_LIMITS.body + 3);
  expect(push.tag.length).toBeLessThanOrEqual(PUSH_LIMITS.tag);
  expect(push.url.startsWith('/')).toBe(true);
  expect(push.url).not.toMatch(/^\/\//);
  expect(`${push.title} ${push.body}`).not.toMatch(/token|fila|api|job|ulid/i);
}

describe('push da Fase 5', () => {
  it('NotificationType tem os 10 tipos novos', () => {
    expect(Object.values(NotificationType)).toEqual(
      expect.arrayContaining([
        NotificationType.GalleryPurgeScheduled,
        NotificationType.GalleryExtrasPaid,
        NotificationType.ImageConsentRevoked,
        NotificationType.ImageConsentExpiring,
        NotificationType.ImageConsentExpired,
        NotificationType.ContentPlanAwaiting,
        NotificationType.ContentPlanDecided,
        NotificationType.MaterialRequested,
        NotificationType.MaterialItemMarked,
        NotificationType.MaterialRequestReady,
      ]),
    );
    const values = Object.values(NotificationType);
    expect(new Set(values).size).toBe(values.length);
  });

  it('rotas: só caminhos do site, com os segmentos codificados', () => {
    expect(FASE5_PUSH_ROUTES.consent(CLIENT, OTHER)).toBe(
      `/painel/clientes/${CLIENT}/autorizacoes/${OTHER}`,
    );
    expect(FASE5_PUSH_ROUTES.agencyContentPlan(CLIENT, '2026-04')).toBe(
      `/painel/pauta/${CLIENT}/2026-04`,
    );
    expect(FASE5_PUSH_ROUTES.portalContentPlan('2026-04')).toBe('/portal/pauta/2026-04');
    expect(FASE5_PUSH_ROUTES.agencyMaterialRequest(OTHER)).toBe(`/painel/pedidos/${OTHER}`);
    expect(FASE5_PUSH_ROUTES.portalMaterialRequest(OTHER)).toBe(`/portal/pedidos/${OTHER}`);
    expect(FASE5_PUSH_ROUTES.portalMaterialRequest('../x?y#z')).toBe(
      '/portal/pedidos/..%2Fx%3Fy%23z',
    );
  });

  it('galeria: aviso de apagamento por estágio e extras pagas por título', () => {
    const purge = galleryPurgeScheduledPush({
      clientName: 'Clínica Sorriso',
      galleryTitle: 'Ensaio de março',
      galleryUlid: OTHER,
      purgeDateLabel: '12/03',
      stage: 2,
    });
    assertShape(purge);
    expect(purge.title).toBe('Fotos de galeria serão apagadas — Clínica Sorriso');
    expect(purge.body).toContain('12/03');
    expect(purge.body).toContain('Guardar até eu excluir');
    expect(purge.tag).toBe(`galeria-guarda-${OTHER}-2`);
    const paid = galleryExtrasPaidPush({
      clientName: 'Clínica Sorriso',
      galleryTitle: 'Ensaio de março',
      galleryUlid: OTHER,
      entryUlid: CLIENT,
    });
    assertShape(paid);
    expect(paid.tag).toBe(`galeria-extras-${CLIENT}`);
    expect(paid.url).toContain(OTHER);
  });

  it('termos: revogado, vencendo e vencido levam ao termo, com a contagem de posts e sem nome', () => {
    const base = { clientName: 'Clínica Sorriso', clientUlid: CLIENT, consentUlid: OTHER };
    const revoked = imageConsentRevokedPush({ ...base, postCount: 2 });
    const expiring = imageConsentExpiringPush({ ...base, postCount: 1, validUntilLabel: '30/04' });
    const expired = imageConsentExpiredPush({ ...base, postCount: 0 });
    for (const push of [revoked, expiring, expired]) {
      assertShape(push);
      expect(push.url).toBe(FASE5_PUSH_ROUTES.consent(CLIENT, OTHER));
      expect(push.title).toContain('Clínica Sorriso');
    }
    expect(revoked.body).toContain('2 posts');
    expect(expiring.body).toContain('1 post');
    expect(expiring.body).toContain('30/04');
    expect(expired.body).toContain('Nenhum post');
    expect(new Set([revoked.tag, expiring.tag, expired.tag]).size).toBe(3);
  });

  it('pauta: o cliente recebe o mês no portal; a equipe recebe a resposta somada', () => {
    const awaiting = contentPlanAwaitingPush({
      clientName: 'Clínica Sorriso',
      month: '2026-04',
      monthLabel: 'abril de 2026',
      ideaCount: 3,
    });
    assertShape(awaiting);
    expect(awaiting.url).toBe('/portal/pauta/2026-04');
    expect(awaiting.body).toContain('3 temas');
    const decided = contentPlanDecidedPush({
      clientName: 'Clínica Sorriso',
      clientUlid: CLIENT,
      month: '2026-04',
      monthLabel: 'abril de 2026',
      deciderName: null,
      approved: 2,
      changesRequested: 1,
      rejected: 0,
    });
    assertShape(decided);
    expect(decided.title).toBe('O cliente respondeu a pauta — Clínica Sorriso');
    expect(decided.body).toBe('Pauta de abril de 2026: 2 aprovados, 1 com ajuste.');
    expect(decided.url).toBe(`/painel/pauta/${CLIENT}/2026-04`);
  });

  it('pedidos de material: pedido no portal, item respondido e pronto para conferir na agência', () => {
    const requested = materialRequestedPush({
      clientName: 'Clínica Sorriso',
      requestTitle: 'Fotos da recepção',
      requestUlid: OTHER,
      dueLabel: '12/03',
    });
    assertShape(requested);
    expect(requested.url).toBe(`/portal/pedidos/${OTHER}`);
    expect(requested.body).toContain('até 12/03');
    const noDue = materialRequestedPush({
      clientName: 'Clínica Sorriso',
      requestTitle: 'Fotos da recepção',
      requestUlid: OTHER,
      dueLabel: null,
    });
    expect(noDue.body).not.toContain('até');
    const marked = materialItemMarkedPush({
      clientName: 'Clínica Sorriso',
      requestTitle: 'Fotos da recepção',
      requestUlid: OTHER,
      itemLabel: 'Fachada',
      markerName: 'Ana',
      outcome: 'unavailable',
    });
    assertShape(marked);
    expect(marked.url).toBe(`/painel/pedidos/${OTHER}`);
    expect(marked.body).toContain('não tem');
    const ready = materialRequestReadyPush({
      clientName: 'Clínica Sorriso',
      requestTitle: 'Fotos da recepção',
      requestUlid: OTHER,
    });
    assertShape(ready);
    expect(ready.tag).toBe(`pedido-pronto-${OTHER}`);
  });

  it('textos longos são cortados nos limites do push', () => {
    const push = materialItemMarkedPush({
      clientName: LONG,
      requestTitle: LONG,
      requestUlid: OTHER,
      itemLabel: LONG,
      markerName: LONG,
      outcome: 'sent',
    });
    assertShape(push);
    const plan = contentPlanDecidedPush({
      clientName: LONG,
      clientUlid: CLIENT,
      month: '2026-04',
      monthLabel: 'abril de 2026',
      deciderName: LONG,
      approved: 0,
      changesRequested: 0,
      rejected: 0,
    });
    assertShape(plan);
    expect(plan.tag.length).toBeLessThanOrEqual(PUSH_LIMITS.tag);
  });
});
