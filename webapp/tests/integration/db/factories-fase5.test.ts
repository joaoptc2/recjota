import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { decryptSecret } from '@/server/lib/crypto';
import {
  ComplianceCheckStatus,
  ContentIdeaStatus,
  MaterialRequestStatus,
  RoleName,
} from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import {
  createApproval,
  createApprovalLink,
  createClient,
  createComment,
  createMediaAsset,
  createPost,
  createUser,
} from '../../helpers/factories';
import {
  type ContentIdeaState,
  createApprovalGuest,
  createClientComplianceProfile,
  createContentIdea,
  createImageConsent,
  createImageConsentPostTakedown,
  createMaterialRequest,
  createMaterialRequestItem,
  createPostComplianceCheck,
  currentMonth,
  linkImageConsentMedia,
  type MaterialRequestState,
} from '../../helpers/fase5';

/**
 * Fábricas da Fase 5 (ESPEC-FASE-5, trilha F0): cada estado passa nos CHECKs do banco, o nome de
 * quem aparece no termo fica cifrado e as relações do Drizzle das tabelas novas resolvem com linhas
 * de verdade.
 */
describe('fábricas da Fase 5', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('tema da pauta: todos os estados gravam (decididos com data e versão; aguardando com prazo)', async () => {
    const client = await createClient();
    const states: ContentIdeaState[] = [
      'draft',
      'awaiting',
      'approved',
      'changesRequested',
      'rejected',
      'canceled',
    ];
    const ideas = [];
    for (const state of states) {
      ideas.push(await createContentIdea({ clientId: client.id, state }));
    }
    expect(ideas.map((idea) => idea.status)).toEqual([
      ContentIdeaStatus.Draft,
      ContentIdeaStatus.AwaitingClient,
      ContentIdeaStatus.Approved,
      ContentIdeaStatus.ChangesRequested,
      ContentIdeaStatus.Rejected,
      ContentIdeaStatus.Canceled,
    ]);
    for (const idea of ideas) {
      expect(idea.month).toBe(currentMonth());
      expect(idea.ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(idea.version).toBe(1);
    }
  });

  it('pedido de material: todos os estados e o item herda o cliente do pedido', async () => {
    const client = await createClient();
    const states: MaterialRequestState[] = ['draft', 'open', 'completed', 'canceled'];
    const requests = [];
    for (const state of states) {
      requests.push(await createMaterialRequest({ clientId: client.id, state }));
    }
    expect(requests.map((request) => request.status)).toEqual([
      MaterialRequestStatus.Draft,
      MaterialRequestStatus.Open,
      MaterialRequestStatus.Completed,
      MaterialRequestStatus.Canceled,
    ]);
    const item = await createMaterialRequestItem({ request: requests[1] });
    expect(item.clientId).toBe(client.id);
    expect(item.requestId).toBe(requests[1]?.id);
    const textItem = await createMaterialRequestItem({
      request: requests[1],
      kind: 'text',
      responseText: 'Horário: 8h às 18h',
    });
    expect(textItem.responseText).toBe('Horário: 8h às 18h');
  });

  it('conferência: rascunho e confirmada, da versão atual do post', async () => {
    const post = await createPost();
    const draft = await createPostComplianceCheck({ post });
    expect(draft).toMatchObject({
      status: ComplianceCheckStatus.Draft,
      postVersion: post.currentVersion,
      clientId: post.clientId,
      confirmedAt: null,
    });
    const other = await createPost({ clientId: post.clientId });
    const confirmed = await createPostComplianceCheck({ post: other, state: 'confirmed' });
    expect(confirmed.status).toBe(ComplianceCheckStatus.Confirmed);
    expect(confirmed.confirmedByName).toBe('Gestor de teste');
  });

  it('termo: nome e responsável cifrados; sem arquivo também grava; vínculo e retirada do mesmo cliente', async () => {
    const client = await createClient();
    const consent = await createImageConsent({
      clientId: client.id,
      subjectName: 'Pessoa Fictícia',
      guardianName: 'Responsável Fictício',
      subjectIsMinor: true,
    });
    expect(consent.subjectNameEncrypted).not.toContain('Pessoa');
    expect(decryptSecret(consent.subjectNameEncrypted)).toBe('Pessoa Fictícia');
    expect(decryptSecret(consent.guardianNameEncrypted ?? '')).toBe('Responsável Fictício');
    const withoutFile = await createImageConsent({ clientId: client.id, withFile: false });
    expect(withoutFile.filePath).toBeNull();
    const media = await createMediaAsset({ clientId: client.id });
    const link = await linkImageConsentMedia({ consent, mediaAsset: media });
    expect(link).toMatchObject({ clientId: client.id, mediaAssetId: media.id });
    const takedown = await createImageConsentPostTakedown({ consent });
    expect(takedown.clientId).toBe(client.id);
  });

  it('perfil CFM, pessoa da aprovação e as colunas novas das tabelas antigas pelos attrs de sempre', async () => {
    const client = await createClient({ settings: true });
    const profile = await createClientComplianceProfile({ clientId: client.id, crmState: 'PE' });
    expect(profile.crmState).toBe('PE');
    const guest = await createApprovalGuest({ clientId: client.id });
    expect(guest.role).toBe('decider');
    const post = await createPost({ clientId: client.id, state: 'awaitingClient' });
    const { link } = await createApprovalLink({ post, access: 'comment' });
    expect(link.access).toBe('comment');
    const media = await createMediaAsset({ clientId: client.id, patientPresence: 'none' });
    expect(media.patientPresence).toBe('none');
    const comment = await createComment({ post, mediaAssetId: media.id, timecodeMs: 12_500 });
    expect(comment).toMatchObject({ mediaAssetId: media.id, timecodeMs: 12_500 });
    expect(comment.ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    const approval = await createApproval({ post, status: 'changes_requested' });
    expect(approval.roundExcludedAt).toBeNull();
  });

  it('as relações do Drizzle das tabelas novas resolvem com linhas', async () => {
    const agent = await createUser({ role: RoleName.Gestor });
    const client = await createClient();
    const post = await createPost({ clientId: client.id, createdBy: agent.id });
    const idea = await createContentIdea({ clientId: client.id, createdBy: agent.id });
    const request = await createMaterialRequest({
      clientId: client.id,
      state: 'open',
      contentIdeaId: idea.id,
    });
    const item = await createMaterialRequestItem({ request });
    await createMediaAsset({ clientId: client.id, materialRequestItemId: item.id });
    await createPostComplianceCheck({ post, createdBy: agent.id });
    const consent = await createImageConsent({ clientId: client.id, createdBy: agent.id });
    await linkImageConsentMedia({ consent });
    await createImageConsentPostTakedown({ consent, post });
    await createClientComplianceProfile({ clientId: client.id });
    await createApprovalGuest({ clientId: client.id });

    const db = getDb();
    const relational = (db._.schema ?? {}) as Record<
      string,
      { relations: Record<string, unknown> }
    >;
    const query = db.query as unknown as Record<
      string,
      { findMany(config: { with: Record<string, true> }): Promise<unknown[]> }
    >;
    for (const table of [
      'approvalGuests',
      'contentIdeas',
      'materialRequests',
      'materialRequestItems',
      'clientComplianceProfiles',
      'postComplianceChecks',
      'imageConsents',
      'imageConsentMedia',
      'imageConsentPostTakedowns',
    ]) {
      const config = relational[table];
      expect(config, table).toBeDefined();
      const withAll = Object.fromEntries(
        Object.keys(config?.relations ?? {}).map((name) => [name, true as const]),
      );
      const rows = await query[table]?.findMany({ with: withAll });
      expect(rows?.length ?? 0, table).toBeGreaterThan(0);
    }
  });
});
