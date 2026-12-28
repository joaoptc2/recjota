import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, approvals, clients, MorphType } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { setRevisionRoundCounted } from '@/server/modules/approvals/actions/rounds';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { getPostApprovalPanel } from '@/server/modules/approvals/queries';
import { getApprovalQueue } from '@/server/modules/approvals/queue';
import { revisionStateOfPost } from '@/server/modules/approvals/rounds';
import { getPortalPost } from '@/server/modules/portal/queries';
import {
  AppModule,
  ApprovalStatus,
  ContractStatus,
  ContractVersionStatus,
  DocumentSequenceScope,
  RoleName,
} from '@/shared/enums';
import { defaultContractTerms } from '@/shared/rules/commercial/contract-terms';
import { formatDocumentNumber } from '@/shared/rules/document-number';
import { formatBrl } from '@/shared/rules/money';
import { VIDEO_REVIEW_MESSAGES } from '@/shared/rules/video-review';
import { approvalScenario, notificationsOf, reloadPost, tokenOf } from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { createContract } from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import { createMediaAsset, createUser } from '../../helpers/factories';
import { holdLock, settle, waitForLockWaiters } from '../../helpers/locks';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { newVersionWith, videoPost } from '../../helpers/video-review';

/**
 * Rodadas de ajuste (ESPEC-FASE-5, trilha V: V-D5 a V-D8, V.4 item 4 e V.8): as devoluções
 * somam; o limite vem do contrato assinado, senão de `client_settings`, senão não há; "Não contar
 * esta rodada" com auditoria (sem o texto do motivo); quem pode marcar; corridas (duas marcações,
 * marcação × decisão nova); o aviso à equipe acima do limite; o selo da fila e o contador do
 * cliente. O limite só avisa: nada bloqueia o pedido de ajuste.
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
let ipSeq = 0;
const nextIp = () => `198.51.100.${(ipSeq++ % 250) + 1}`;

type Scenario = Awaited<ReturnType<typeof scenario>>;

async function scenario(rounds: number | null = null, clientName = 'Acme Café') {
  const s = await approvalScenario({
    client: {
      name: clientName,
      ...(rounds === null ? {} : { settings: { revisionRoundsLimit: rounds } }),
    },
  });
  if (s.approver === undefined || s.ctx.approver === null) throw new Error('sem aprovador');
  const { post, video } = await videoPost(s.client.id, s.account.id, { seconds: 30 });
  return { ...s, approver: s.approver, approverCtx: s.ctx.approver, post, video };
}

/** Envia a versão atual; com `decision`, o cliente devolve e a equipe já prepara a versão nova. */
async function deliver(s: Scenario, decision?: ApprovalStatus): Promise<string> {
  const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, NOW);
  const token = tokenOf(sent.links[0]?.url ?? '');
  if (decision !== undefined) {
    await decideByMagicLink(token, { postUlid: s.post.ulid, decision, note: 'Outro corte' }, NOW);
    const next = await createMediaAsset({ clientId: s.client.id, kind: 'video', videoSeconds: 30 });
    await newVersionWith(s.post, [next]);
  }
  return token;
}

function monthlyTerms(rounds: number, extraRoundCents: number | null) {
  return {
    ...defaultContractTerms({
      contratanteKind: 'cnpj',
      items: [],
      installmentKinds: ['parcela'],
      settings: {
        lateFeeBpsPj: 200,
        interestMonthlyBpsPj: 100,
        correctionIndex: 'IPCA',
        incidentNoticeBusinessDays: 2,
        suboperators: null,
        forumCityUf: 'Recife/PE',
      },
    }),
    monthly: {
      piecesPerMonth: 8,
      revisionRoundsPerPiece: rounds,
      extraPieceCents: null,
      extraRoundCents,
      photosIncluded: null,
      extraPhotoCents: null,
    },
  };
}

async function roundAudits(postId: number) {
  const rows = await getDb()
    .select()
    .from(activityLog)
    .where(
      and(
        eq(activityLog.logName, 'Approval'),
        eq(activityLog.subjectType, MorphType.Post),
        eq(activityLog.subjectId, postId),
      ),
    )
    .orderBy(asc(activityLog.id));
  return rows.filter((row) => JSON.stringify(row.properties).includes('round_counted'));
}

async function approvalRows(postId: number) {
  return getDb()
    .select()
    .from(approvals)
    .where(eq(approvals.postId, postId))
    .orderBy(asc(approvals.id));
}

describe('rodadas de ajuste', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('as devoluções somam (ajustes e reprovação); aprovação não conta; o painel mostra "2 de 3 usadas · pelas configurações do cliente" e as entregas da mais nova para a mais antiga', async () => {
    const s = await scenario(3);
    const before = await getPostApprovalPanel(s.ctx.gestor, s.post.ulid, NOW);
    // Sem pedido, sem V nem contador.
    expect(before.rounds).toBeNull();
    expect(before.deliveries).toEqual([]);

    await deliver(s, ApprovalStatus.ChangesRequested);
    await deliver(s, ApprovalStatus.Rejected);
    await deliver(s);

    const panel = await getPostApprovalPanel(s.ctx.gestor, s.post.ulid, NOW);
    expect(panel.rounds).toEqual({
      text: '2 de 3 usadas · pelas configurações do cliente',
      extra: false,
    });
    expect(panel.canManageRounds).toBe(true);
    expect(panel.deliveries).toEqual([
      {
        number: 3,
        label: 'V3',
        versionLabel: 'versão 3',
        stateLabel: 'Aguardando decisão',
        isRound: false,
        excluded: false,
        excludedReason: null,
      },
      {
        number: 2,
        label: 'V2',
        versionLabel: 'versão 2',
        stateLabel: 'Reprovada',
        isRound: true,
        excluded: false,
        excludedReason: null,
      },
      {
        number: 1,
        label: 'V1',
        versionLabel: 'versão 1',
        stateLabel: 'Ajustes solicitados',
        isRound: true,
        excluded: false,
        excludedReason: null,
      },
    ]);
    // O criador vê o painel, mas não ganha o botão.
    const criador = await getPostApprovalPanel(s.ctx.criador, s.post.ulid, NOW);
    expect(criador.canManageRounds).toBe(false);
  });

  it('sem limite combinado o painel diz o que fazer; o cliente não vê contador nem aviso', async () => {
    const s = await scenario();
    const token = await deliver(s, ApprovalStatus.ChangesRequested);
    await deliver(s);
    const panel = await getPostApprovalPanel(s.ctx.gestor, s.post.ulid, NOW);
    expect(panel.rounds?.text).toBe(
      '1 rodada até agora. Sem limite combinado. Defina as rodadas no contrato ou em Clientes › Acme Café › Aprovação.',
    );
    const portal = await getPortalPost(s.approverCtx, s.post.ulid);
    expect(portal.rounds).toEqual({ counter: null, extraWarning: null });
    expect(token).not.toBe('');
  });

  it('o limite do contrato assinado vale sobre o do cliente (V-D6); contrato cancelado ou esperando assinatura não vale; o valor da rodada extra só aparece para quem vê o comercial', async () => {
    const s = await scenario(3);
    await createContract({
      clientId: s.client.id,
      columns: { status: ContractStatus.Canceled, numberYear: 2026, numberSeq: 14 },
      versionColumns: { status: ContractVersionStatus.Signed, terms: monthlyTerms(1, 15_000) },
    });
    await createContract({
      clientId: s.client.id,
      columns: { status: ContractStatus.AwaitingSignatures },
      versionColumns: { status: ContractVersionStatus.Sent, terms: monthlyTerms(1, 15_000) },
    });
    await deliver(s, ApprovalStatus.ChangesRequested);
    const token = await deliver(s);
    expect((await getPostApprovalPanel(s.ctx.gestor, s.post.ulid, NOW)).rounds?.text).toBe(
      '1 de 3 usadas · pelas configurações do cliente',
    );

    await createContract({
      clientId: s.client.id,
      columns: {
        status: ContractStatus.Signed,
        signedAt: NOW,
        numberYear: 2026,
        numberSeq: 15,
      },
      versionColumns: { status: ContractVersionStatus.Signed, terms: monthlyTerms(1, 15_000) },
    });
    const number = formatDocumentNumber(DocumentSequenceScope.Contract, 2026, 15);
    expect((await getPostApprovalPanel(s.ctx.gestor, s.post.ulid, NOW)).rounds?.text).toBe(
      `1 de 1 usadas · pelo contrato ${number}`,
    );

    // A segunda devolução passa do combinado: avisa, não bloqueia.
    await decideByMagicLink(
      token,
      { postUlid: s.post.ulid, decision: ApprovalStatus.ChangesRequested, note: 'Mais um ajuste' },
      NOW,
    );
    expect(await getPostApprovalPanel(s.ctx.gestor, s.post.ulid, NOW)).toMatchObject({
      rounds: {
        text: `2 de 1 — rodada extra (${formatBrl(15_000)} cada, pelo contrato ${number})`,
        extra: true,
      },
    });
    const noCommercial = await createUser({
      name: 'Gina sem comercial',
      role: RoleName.Gestor,
      clients: [s.client],
      modules: [AppModule.Clientes, AppModule.Conteudo, AppModule.Aprovacoes],
    });
    const hidden = await getPostApprovalPanel(await contextFor(noCommercial), s.post.ulid, NOW);
    expect(hidden.rounds?.text).toBe(`2 de 1 — rodada extra · pelo contrato ${number}`);
    expect(JSON.stringify(hidden)).not.toContain(formatBrl(15_000));
  });

  it('"Não contar esta rodada" tira da conta com auditoria sem o motivo; o cliente nunca vê o motivo; repetir não muda nada; "Contar de novo" desfaz', async () => {
    const s = await scenario(1);
    await deliver(s, ApprovalStatus.ChangesRequested);
    await deliver(s, ApprovalStatus.ChangesRequested);
    await deliver(s);
    expect((await getPostApprovalPanel(s.ctx.gestor, s.post.ulid, NOW)).rounds).toEqual({
      text: '2 de 1 — rodada extra · pelas configurações do cliente',
      extra: true,
    });

    const reason = 'Erro nosso no corte, não do cliente';
    const excluded = await setRevisionRoundCounted(
      s.ctx.gestor,
      { postUlid: s.post.ulid, delivery: '1', counted: 'false', reason },
      NOW,
    );
    expect(excluded).toEqual({ message: VIDEO_REVIEW_MESSAGES.roundExcluded('V1'), changed: true });
    const panel = await getPostApprovalPanel(s.ctx.gestor, s.post.ulid, NOW);
    expect(panel.rounds).toEqual({
      text: '1 de 1 usadas · pelas configurações do cliente',
      extra: false,
    });
    expect(panel.deliveries.find((d) => d.label === 'V1')).toMatchObject({
      excluded: true,
      excludedReason: reason,
    });
    const [v1] = await approvalRows(s.post.id);
    expect(v1).toMatchObject({
      postVersion: 1,
      roundExcludedAt: NOW,
      roundExcludedBy: s.gestor.id,
      roundExcludedReason: reason,
    });

    const audits = await roundAudits(s.post.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ causerId: s.gestor.id, event: 'updated' });
    expect(audits[0]?.properties).toMatchObject({
      client_id: s.client.id,
      post_ulid: s.post.ulid,
      delivery: 'V1',
      post_version: 1,
      old: { round_counted: true },
      attributes: { round_counted: false, has_reason: true },
    });
    expect(JSON.stringify(audits[0]?.properties)).not.toContain('Erro nosso');

    // O cliente (portal e link) vê só a contagem, nunca o motivo.
    const portal = await getPortalPost(s.approverCtx, s.post.ulid);
    expect(JSON.stringify(portal)).not.toContain('Erro nosso');
    expect(portal.rounds.counter).toBe(
      'Os ajustes incluídos neste post já foram usados (1 de 1). Um novo pedido pode ser cobrado à parte, conforme o combinado com a agência.',
    );

    const again = await setRevisionRoundCounted(
      s.ctx.gestor,
      { postUlid: s.post.ulid, delivery: 1, counted: false, reason: 'outro motivo' },
      NOW,
    );
    expect(again).toEqual({
      message: VIDEO_REVIEW_MESSAGES.roundNothingToChange('V1', false),
      changed: false,
    });
    expect((await approvalRows(s.post.id))[0]?.roundExcludedReason).toBe(reason);
    expect(await roundAudits(s.post.id)).toHaveLength(1);

    const included = await setRevisionRoundCounted(
      s.ctx.gestor,
      { postUlid: s.post.ulid, delivery: 1, counted: 'on' },
      NOW,
    );
    expect(included).toEqual({ message: VIDEO_REVIEW_MESSAGES.roundIncluded('V1'), changed: true });
    expect((await approvalRows(s.post.id))[0]).toMatchObject({
      roundExcludedAt: null,
      roundExcludedBy: null,
      roundExcludedReason: null,
    });
    expect((await getPostApprovalPanel(s.ctx.gestor, s.post.ulid, NOW)).rounds?.extra).toBe(true);
    const after = await roundAudits(s.post.id);
    expect(after).toHaveLength(2);
    expect(after[1]?.properties).toMatchObject({
      old: { round_counted: false },
      attributes: { round_counted: true, has_reason: false },
    });
  });

  it('motivo obrigatório para tirar da conta (até 500); entrega que não devolveu → 422; entrega que não existe → 404; número ilegível → 422; cliente arquivado → 404', async () => {
    const s = await scenario(2);
    await deliver(s, ApprovalStatus.ChangesRequested);
    await deliver(s);
    await expect(
      setRevisionRoundCounted(s.ctx.gestor, { postUlid: s.post.ulid, delivery: 1, counted: false }),
    ).rejects.toMatchObject({
      status: 422,
      fieldErrors: { reason: [VIDEO_REVIEW_MESSAGES.roundReasonRequired] },
    });
    await expect(
      setRevisionRoundCounted(s.ctx.gestor, {
        postUlid: s.post.ulid,
        delivery: 1,
        counted: false,
        reason: 'x'.repeat(501),
      }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      setRevisionRoundCounted(s.ctx.gestor, {
        postUlid: s.post.ulid,
        delivery: 2,
        counted: false,
        reason: 'Não houve devolução',
      }),
    ).rejects.toMatchObject({ status: 422, message: VIDEO_REVIEW_MESSAGES.roundNotAReturn('V2') });
    await expect(
      setRevisionRoundCounted(s.ctx.gestor, {
        postUlid: s.post.ulid,
        delivery: 9,
        counted: false,
        reason: 'Não existe',
      }),
    ).rejects.toMatchObject({ status: 404, message: VIDEO_REVIEW_MESSAGES.deliveryNotFound });
    await expect(
      setRevisionRoundCounted(s.ctx.gestor, {
        postUlid: s.post.ulid,
        delivery: 'abc',
        counted: false,
        reason: 'x',
      }),
    ).rejects.toMatchObject({ status: 422 });

    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, s.client.id));
    await expect(
      setRevisionRoundCounted(s.ctx.gestor, {
        postUlid: s.post.ulid,
        delivery: 1,
        counted: false,
        reason: 'Arquivado',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await roundAudits(s.post.id)).toHaveLength(0);
  });

  it('criador, usuário do cliente (decide ou acompanha) e gestor de outro cliente → 403; nada muda', async () => {
    const s = await scenario(1);
    await deliver(s, ApprovalStatus.ChangesRequested);
    await deliver(s);
    const input = { postUlid: s.post.ulid, delivery: 1, counted: false, reason: 'Tentativa' };
    await expect(setRevisionRoundCounted(s.ctx.criador, input)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(setRevisionRoundCounted(s.approverCtx, input)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(setRevisionRoundCounted(s.ctx.viewer, input)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    await expect(setRevisionRoundCounted(other.ctx.gestor, input)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect((await approvalRows(s.post.id))[0]?.roundExcludedAt).toBeNull();
    expect(await roundAudits(s.post.id)).toHaveLength(0);
  });

  it('corrida de duas marcações iguais: a trava do post as põe em fila; grava uma vez e a segunda lê "Nada mudou"', async () => {
    const s = await scenario(1);
    await deliver(s, ApprovalStatus.ChangesRequested);
    await deliver(s);
    const held = await holdLock('select id from posts where id = $1 for update', [s.post.id]);
    const input = (reason: string) => ({
      postUlid: s.post.ulid,
      delivery: 1,
      counted: false,
      reason,
    });
    const first = settle(setRevisionRoundCounted(s.ctx.gestor, input('Primeira aba'), NOW));
    const second = settle(setRevisionRoundCounted(s.ctx.gestor, input('Segunda aba'), NOW));
    await waitForLockWaiters(2);
    await held.release();
    const results = [await first, await second];
    const values = results.map((result) => {
      if (!result.ok) throw result.error;
      return result.value;
    });
    expect(values.filter((value) => value.changed)).toHaveLength(1);
    expect(values.filter((value) => !value.changed)).toEqual([
      { message: VIDEO_REVIEW_MESSAGES.roundNothingToChange('V1', false), changed: false },
    ]);
    expect(await roundAudits(s.post.id)).toHaveLength(1);
    const [row] = await approvalRows(s.post.id);
    expect(['Primeira aba', 'Segunda aba']).toContain(row?.roundExcludedReason);
  });

  it('corrida entre marcar e uma decisão nova: as duas passam em fila; a marcação fica na V1 e a devolução da V2 conta', async () => {
    const s = await scenario(1);
    await deliver(s, ApprovalStatus.ChangesRequested);
    const token = await deliver(s);
    const held = await holdLock('select id from posts where id = $1 for update', [s.post.id]);
    const mark = settle(
      setRevisionRoundCounted(
        s.ctx.gestor,
        { postUlid: s.post.ulid, delivery: 1, counted: false, reason: 'Erro nosso' },
        NOW,
      ),
    );
    const decision = settle(
      decideByMagicLink(
        token,
        { postUlid: s.post.ulid, decision: ApprovalStatus.ChangesRequested, note: 'De novo' },
        NOW,
      ),
    );
    await waitForLockWaiters(2);
    await held.release();
    for (const result of [await mark, await decision]) {
      if (!result.ok) throw result.error;
    }
    const rows = await approvalRows(s.post.id);
    expect(rows.map((row) => [row.postVersion, row.status, row.roundExcludedAt !== null])).toEqual([
      [1, ApprovalStatus.ChangesRequested, true],
      [2, ApprovalStatus.ChangesRequested, false],
    ]);
    const state = await revisionStateOfPost(getDb(), await reloadPost(s.post));
    expect(state.rounds).toMatchObject({ used: 1, limit: 1, isExtra: false });
  });

  it('decisão acima do combinado avisa a equipe ("Rodadas: 2ª rodada; o combinado é 1.") no e-mail e no aviso do sistema; o cliente não recebe a linha; dentro do limite, nada', async () => {
    const s = await scenario(1);
    await deliver(s, ApprovalStatus.ChangesRequested);
    const firstTeamMails = mailsTo(s.gestor.email);
    expect(firstTeamMails.length).toBeGreaterThan(0);
    expect(firstTeamMails.some((mail) => mail.text.includes('Rodadas:'))).toBe(false);

    await deliver(s, ApprovalStatus.ChangesRequested);
    const teamMails = mailsTo(s.gestor.email);
    const flagged = teamMails.filter((mail) =>
      mail.text.includes('Rodadas: 2ª rodada; o combinado é 1.'),
    );
    expect(flagged).toHaveLength(1);
    expect(flagged[0]?.html).toContain('Rodadas:');
    for (const mail of mailsTo(s.approver.email)) {
      expect(mail.text).not.toContain('Rodadas:');
    }
    const notes = await notificationsOf(s.gestor.id);
    const withRound = notes.filter((note) => note.data.rodada !== undefined);
    expect(withRound.map((note) => note.data.rodada)).toEqual(['2ª rodada; o combinado é 1.']);
  });

  it('selo da fila "Rodada 1 de 2" → "Rodada 2 de 2" → "Rodada extra"; o cliente vê o contador e, quem decide, o aviso perto de "Solicitar ajustes" (portal e link); quem acompanha não vê o aviso', async () => {
    const s = await scenario(2);
    const badge = async () =>
      (await getApprovalQueue(s.ctx.gestor, 'agency', { cliente: s.client.ulid }, NOW)).cards.find(
        (card) => card.postUlid === s.post.ulid,
      );
    const portalCard = async () =>
      (await getApprovalQueue(s.approverCtx, 'portal', {}, NOW)).cards.find(
        (card) => card.postUlid === s.post.ulid,
      );

    const t1 = await deliver(s);
    expect((await badge())?.roundBadge).toBe('Rodada 1 de 2');
    expect((await portalCard())?.rounds).toEqual({
      counter: 'Este post inclui 2 rodadas de ajuste.',
      extraWarning: null,
    });
    expect((await badge())?.deliveryLabel).toBe('V1');
    await decideByMagicLink(
      t1,
      { postUlid: s.post.ulid, decision: ApprovalStatus.ChangesRequested, note: 'Ajuste 1' },
      NOW,
    );
    await newVersionWith(s.post, [
      await createMediaAsset({ clientId: s.client.id, kind: 'video' }),
    ]);

    const t2 = await deliver(s);
    expect((await badge())?.roundBadge).toBe('Rodada 2 de 2');
    expect((await portalCard())?.rounds).toEqual({
      counter: 'Ajustes usados neste post: 1 de 2.',
      extraWarning: null,
    });
    await decideByMagicLink(
      t2,
      { postUlid: s.post.ulid, decision: ApprovalStatus.ChangesRequested, note: 'Ajuste 2' },
      NOW,
    );
    await newVersionWith(s.post, [
      await createMediaAsset({ clientId: s.client.id, kind: 'video' }),
    ]);

    const t3 = await deliver(s);
    expect((await badge())?.roundBadge).toBe('Rodada extra');
    const warning =
      'Os ajustes incluídos neste post já foram usados (2 de 2). Um novo pedido pode ser cobrado à parte, conforme o combinado com a agência.';
    expect((await portalCard())?.rounds).toEqual({ counter: warning, extraWarning: warning });
    expect((await getPortalPost(s.approverCtx, s.post.ulid)).rounds).toEqual({
      counter: warning,
      extraWarning: warning,
    });
    expect((await getPortalPost(s.ctx.viewer, s.post.ulid)).rounds).toEqual({
      counter: warning,
      extraWarning: null,
    });
    const view = await openMagicLinkPost(t3, { ip: nextIp(), now: NOW });
    if (view.kind !== 'post') throw new Error(`tela errada: ${view.kind}`);
    expect(view.rounds).toEqual({ counter: warning, extraWarning: warning });
    expect(view.deliveryLabel).toBe('V3');
    // Nenhum número interno de versão nem a fonte do limite chega ao cliente.
    expect(JSON.stringify(view.rounds)).not.toContain('configurações');
  });
});
