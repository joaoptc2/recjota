import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as uploadRoute } from '@/app/api/midia/enviar/route';
import { getDb } from '@/server/db/client';
import {
  materialRequestItems,
  materialRequests,
  mediaAssets,
  mediaFolders,
  NotificationType,
  notifications,
} from '@/server/db/schema';
import {
  markMaterialItem,
  registerMaterialOnBehalf,
  reviewMaterialItem,
} from '@/server/modules/material-requests/actions/items';
import {
  cancelMaterialRequest,
  completeMaterialRequest,
  saveMaterialRequest,
  sendMaterialRequest,
} from '@/server/modules/material-requests/actions/requests';
import { exportMaterialRequestRows } from '@/server/modules/material-requests/lgpd';
import {
  getMaterialRequestDetail,
  getPortalMaterialRequest,
  getPortalMaterialRequests,
} from '@/server/modules/material-requests/queries';
import {
  MaterialItemKind,
  MaterialItemStatus,
  MaterialRequestStatus,
  RoleName,
} from '@/shared/enums';
import { MATERIAL_MESSAGES, MATERIAL_ROOT_FOLDER } from '@/shared/rules/material-requests';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { createContentIdea } from '../../helpers/fase5';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { jpeg, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-pedidos-');
function futureDate(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

interface UploadJson {
  ok: boolean;
  message: string;
  status?: number;
  data?: { ulid: string; filename: string; duplicate: boolean; attached: boolean };
}

/** POST do envio por pedido como o navegador manda (corpo cru, nome em X-Filename). */
async function uploadToItem(
  params: { cliente?: string | null; pedido?: string | null },
  body: Uint8Array<ArrayBuffer>,
  filename = 'fachada.jpg',
) {
  const search = new URLSearchParams();
  if (params.cliente) search.set('cliente', params.cliente);
  if (params.pedido) search.set('pedido', params.pedido);
  const response = await uploadRoute(
    new Request(`http://localhost:3000/api/midia/enviar?${search.toString()}`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        origin: 'http://localhost:3000',
        'x-filename': encodeURIComponent(filename),
        'content-type': 'image/jpeg',
      },
      body,
      duplex: 'half',
    } as RequestInit),
  );
  return { response, json: (await response.json()) as UploadJson };
}

async function photo(): Promise<Uint8Array<ArrayBuffer>> {
  return Uint8Array.from(await jpeg(400, 300));
}

/** Agência (gestor do cliente), quem envia no portal (client_admin) e quem só acompanha. */
async function scenario() {
  const client = await createClient({ name: 'Clínica Sorriso' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  const sender = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
  const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
  return { client, gestor, sender, viewer };
}

async function openRequest(
  gestor: Awaited<ReturnType<typeof createUser>>,
  clientUlid: string,
  items: Array<{ label: string; kind: MaterialItemKind; required?: boolean }> = [
    { label: 'Fotos da fachada', kind: MaterialItemKind.Media },
    { label: 'Horário de atendimento', kind: MaterialItemKind.Text },
  ],
) {
  const ctx = await contextFor(gestor);
  const saved = await saveMaterialRequest(ctx, {
    clientUlid,
    title: 'Material de março',
    message: 'Precisamos disto para os posts de março.',
    dueOn: futureDate(10),
    items: items.map((item) => ({ hint: '', required: true, ...item })),
  });
  const sent = await sendMaterialRequest(ctx, { requestUlid: saved.request.ulid });
  const rows = await getDb()
    .select()
    .from(materialRequestItems)
    .where(eq(materialRequestItems.requestId, sent.request.id))
    .orderBy(materialRequestItems.position);
  return { request: sent.request, items: rows, sent };
}

describe('pedidos de material: fluxo', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('rascunho → enviar: abre o pedido, cria a pasta na biblioteca, avisa quem envia (notificação e e-mail), não avisa quem só acompanha', async () => {
    const { client, gestor, sender, viewer } = await scenario();
    const { request, sent } = await openRequest(gestor, client.ulid);

    expect(request.status).toBe(MaterialRequestStatus.Open);
    expect(sent.message).toBe(MATERIAL_MESSAGES.sent('Material de março'));
    expect(request.folderId).not.toBeNull();
    const [folder] = await getDb()
      .select()
      .from(mediaFolders)
      .where(eq(mediaFolders.id, request.folderId ?? 0));
    expect(folder?.clientId).toBe(client.id);
    const [root] = await getDb()
      .select()
      .from(mediaFolders)
      .where(eq(mediaFolders.id, folder?.parentId ?? 0));
    expect(root?.name).toBe(MATERIAL_ROOT_FOLDER);

    const notified = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.MaterialRequested));
    expect(notified.map((row) => Number(row.notifiableId))).toEqual([sender.id]);
    expect(notified[0]?.data).toMatchObject({
      client_ulid: client.ulid,
      request_ulid: request.ulid,
    });
    expect(mailsTo(sender.email)).toHaveLength(1);
    expect(mailsTo(sender.email)[0]?.subject).toContain('Material de março');
    expect(mailsTo(viewer.email)).toHaveLength(0);
  });

  it('cliente envia a foto pelo item (?pedido=) para a pasta do pedido, escreve o texto e marca; a agência aceita e o pedido se conclui sozinho', async () => {
    const { client, gestor, sender } = await scenario();
    const { request, items } = await openRequest(gestor, client.ulid);
    const [mediaItem, textItem] = items;
    if (mediaItem === undefined || textItem === undefined) throw new Error('itens não criados');

    await signIn(sender.id);
    const { response, json } = await uploadToItem(
      { cliente: client.ulid, pedido: mediaItem.ulid },
      await photo(),
    );
    expect(response.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.message).toBe(MATERIAL_MESSAGES.uploaded);
    const [asset] = await getDb()
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.ulid, json.data?.ulid ?? ''));
    expect(asset?.materialRequestItemId).toBe(mediaItem.id);
    expect(asset?.folderId).toBe(request.folderId);
    expect(asset?.uploadedBy).toBe(sender.id);
    expect(asset?.clientId).toBe(client.id);

    const senderCtx = await contextFor(sender);
    const portal = await getPortalMaterialRequest(senderCtx, request.ulid);
    expect(portal.progressLabel).toContain('Faltam 2 de 2');
    expect(portal.items[0]?.files.map((file) => file.ulid)).toEqual([json.data?.ulid]);
    expect(portal.items[0]?.files[0]?.canRemove).toBe(true);

    const markedPhoto = await markMaterialItem(senderCtx, {
      itemUlid: mediaItem.ulid,
      outcome: 'sent',
      text: null,
      note: null,
    });
    expect(markedPhoto.item.status).toBe(MaterialItemStatus.Sent);
    expect(markedPhoto.ready).toBe(false);
    const markedText = await markMaterialItem(senderCtx, {
      itemUlid: textItem.ulid,
      outcome: 'sent',
      text: 'Segunda a sexta, das 8h às 18h.',
      note: 'Sábado só com hora marcada.',
    });
    expect(markedText.item.responseText).toBe('Segunda a sexta, das 8h às 18h.');
    expect(markedText.ready).toBe(true);
    expect(
      mailsTo(gestor.email).some((mail) => mail.subject.includes('pronto para conferir')),
    ).toBe(true);

    const gestorCtx = await contextFor(gestor);
    const detail = await getMaterialRequestDetail(gestorCtx, request.ulid);
    expect(detail.items.map((item) => item.review.accept)).toEqual([true, true]);
    await reviewMaterialItem(gestorCtx, {
      itemUlid: mediaItem.ulid,
      outcome: 'accept',
      note: null,
    });
    const last = await reviewMaterialItem(gestorCtx, {
      itemUlid: textItem.ulid,
      outcome: 'accept',
      note: null,
    });
    expect(last.completed).toBe(true);
    expect(last.request.status).toBe(MaterialRequestStatus.Completed);
    expect(last.message).toBe(
      MATERIAL_MESSAGES.autoCompleted('Horário de atendimento', 'Material de março'),
    );
  });

  it('"Marcar como enviado" sem arquivo → 422 com o próximo passo; texto vazio → 422 no campo', async () => {
    const { client, gestor, sender } = await scenario();
    const { items } = await openRequest(gestor, client.ulid);
    const ctx = await contextFor(sender);

    await expect(
      markMaterialItem(ctx, { itemUlid: items[0]?.ulid, outcome: 'sent', text: null, note: null }),
    ).rejects.toMatchObject({ status: 422, message: MATERIAL_MESSAGES.needsFile });
    await expect(
      markMaterialItem(ctx, { itemUlid: items[1]?.ulid, outcome: 'sent', text: '   ', note: null }),
    ).rejects.toMatchObject({ status: 422, fieldErrors: { text: [MATERIAL_MESSAGES.needsText] } });

    const unavailable = await markMaterialItem(ctx, {
      itemUlid: items[0]?.ulid,
      outcome: 'unavailable',
      text: null,
      note: 'Não temos foto da fachada.',
    });
    expect(unavailable.item.status).toBe(MaterialItemStatus.Unavailable);
    expect(unavailable.item.clientNote).toBe('Não temos foto da fachada.');
  });

  it('item aceito não muda mais pelo portal (409) e não recebe arquivo (409); "Pedir de novo" exige recado e reabre o item', async () => {
    const { client, gestor, sender } = await scenario();
    const { items } = await openRequest(gestor, client.ulid);
    const textItem = items[1];
    if (textItem === undefined) throw new Error('item não criado');
    const senderCtx = await contextFor(sender);
    const gestorCtx = await contextFor(gestor);
    await markMaterialItem(senderCtx, {
      itemUlid: textItem.ulid,
      outcome: 'sent',
      text: 'Das 8h às 18h.',
      note: null,
    });

    await expect(
      reviewMaterialItem(gestorCtx, { itemUlid: textItem.ulid, outcome: 'redo', note: '' }),
    ).rejects.toMatchObject({
      status: 422,
      fieldErrors: { note: [MATERIAL_MESSAGES.redoNoteRequired] },
    });
    const redone = await reviewMaterialItem(gestorCtx, {
      itemUlid: textItem.ulid,
      outcome: 'redo',
      note: 'Inclua o horário de sábado.',
    });
    expect(redone.item.status).toBe(MaterialItemStatus.Pending);
    expect(redone.item.agencyNote).toBe('Inclua o horário de sábado.');

    await markMaterialItem(senderCtx, {
      itemUlid: textItem.ulid,
      outcome: 'sent',
      text: 'Das 8h às 18h; sábado das 8h às 12h.',
      note: null,
    });
    await reviewMaterialItem(gestorCtx, { itemUlid: textItem.ulid, outcome: 'accept', note: null });
    await expect(
      markMaterialItem(senderCtx, {
        itemUlid: textItem.ulid,
        outcome: 'unavailable',
        text: null,
        note: null,
      }),
    ).rejects.toMatchObject({ status: 409, message: MATERIAL_MESSAGES.itemAccepted });

    const mediaItem = items[0];
    if (mediaItem === undefined) throw new Error('item não criado');
    await getDb()
      .update(materialRequestItems)
      .set({ status: MaterialItemStatus.Accepted })
      .where(eq(materialRequestItems.id, mediaItem.id));
    await signIn(sender.id);
    const refused = await uploadToItem(
      { cliente: client.ulid, pedido: mediaItem.ulid },
      await photo(),
    );
    expect(refused.response.status).toBe(409);
    expect(refused.json.message).toBe(MATERIAL_MESSAGES.itemAccepted);
  });

  it('pedido cancelado: o cliente não envia nem marca (409 com o motivo) e o pedido sai da lista depois de 60 dias', async () => {
    const { client, gestor, sender } = await scenario();
    const { request, items } = await openRequest(gestor, client.ulid);
    const canceled = await cancelMaterialRequest(await contextFor(gestor), {
      requestUlid: request.ulid,
    });
    expect(canceled.request.status).toBe(MaterialRequestStatus.Canceled);

    await signIn(sender.id);
    const upload = await uploadToItem(
      { cliente: client.ulid, pedido: items[0]?.ulid },
      await photo(),
    );
    expect(upload.response.status).toBe(409);
    expect(upload.json.message).toBe(MATERIAL_MESSAGES.canceled);
    await expect(
      markMaterialItem(await contextFor(sender), {
        itemUlid: items[1]?.ulid,
        outcome: 'sent',
        text: 'x',
        note: null,
      }),
    ).rejects.toMatchObject({ status: 409, message: MATERIAL_MESSAGES.canceled });

    const portal = await getPortalMaterialRequest(await contextFor(sender), request.ulid);
    expect(portal.notice).toBe(MATERIAL_MESSAGES.canceled);
    expect(portal.items.every((item) => item.uploadUrl === null && !item.canMark)).toBe(true);
    const later = new Date(Date.now() + 61 * 24 * 60 * 60 * 1000);
    expect((await getPortalMaterialRequests(await contextFor(sender), later)).rows).toEqual([]);
  });

  it('"Concluir" fecha o pedido aberto com item faltando; concluir de novo → 409', async () => {
    const { client, gestor } = await scenario();
    const { request } = await openRequest(gestor, client.ulid);
    const ctx = await contextFor(gestor);
    const done = await completeMaterialRequest(ctx, { requestUlid: request.ulid });
    expect(done.request.status).toBe(MaterialRequestStatus.Completed);
    await expect(completeMaterialRequest(ctx, { requestUlid: request.ulid })).rejects.toMatchObject(
      {
        status: 409,
        message: MATERIAL_MESSAGES.completedAgency,
      },
    );
  });

  it('"Registrar em nome do cliente": a agência envia o arquivo pelo item e registra; texto exige a resposta', async () => {
    const { client, gestor } = await scenario();
    const { items } = await openRequest(gestor, client.ulid);
    const ctx = await contextFor(gestor);
    await expect(
      registerMaterialOnBehalf(ctx, { itemUlid: items[0]?.ulid, text: null, note: null }),
    ).rejects.toMatchObject({ status: 422, message: MATERIAL_MESSAGES.needsFileAgency });

    await signIn(gestor.id);
    const upload = await uploadToItem(
      { cliente: client.ulid, pedido: items[0]?.ulid },
      await photo(),
    );
    expect(upload.response.status).toBe(200);
    const registered = await registerMaterialOnBehalf(ctx, {
      itemUlid: items[0]?.ulid,
      text: null,
      note: 'Chegou pelo WhatsApp.',
    });
    expect(registered.item.status).toBe(MaterialItemStatus.Sent);
    expect(registered.item.markedBy).toBe(gestor.id);

    await expect(
      registerMaterialOnBehalf(ctx, { itemUlid: items[1]?.ulid, text: '', note: null }),
    ).rejects.toMatchObject({
      status: 422,
      fieldErrors: { text: [MATERIAL_MESSAGES.needsTextAgency] },
    });
  });

  it('enviar sem ninguém do cliente para responder abre o pedido e diz o próximo passo', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const { sent } = await openRequest(gestor, client.ulid);
    expect(sent.recipients).toBe(0);
    expect(sent.message).toBe(MATERIAL_MESSAGES.sentNoRecipient('Material de março'));
  });

  it('tema da pauta de outro cliente → 422 "Escolha um item deste cliente."', async () => {
    const { client, gestor } = await scenario();
    const other = await createClient();
    const idea = await createContentIdea({ clientId: other.id });
    await expect(
      saveMaterialRequest(await contextFor(gestor), {
        clientUlid: client.ulid,
        title: 'Pedido com tema alheio',
        dueOn: futureDate(5),
        contentIdeaUlid: idea.ulid,
        items: [{ label: 'Logo', hint: '', kind: MaterialItemKind.Media, required: true }],
      }),
    ).rejects.toMatchObject({
      status: 422,
      fieldErrors: { contentIdeaUlid: [MATERIAL_MESSAGES.otherClientReference] },
    });
    expect(await getDb().select().from(materialRequests)).toEqual([]);
  });

  it('exportação LGPD traz os pedidos com os itens e os arquivos do cliente, e nada de outro cliente', async () => {
    const { client, gestor, sender } = await scenario();
    const { request, items } = await openRequest(gestor, client.ulid);
    await signIn(sender.id);
    const upload = await uploadToItem(
      { cliente: client.ulid, pedido: items[0]?.ulid },
      await photo(),
    );
    const other = await scenario();
    await openRequest(other.gestor, other.client.ulid);

    const rows = await exportMaterialRequestRows(getDb(), client.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ulid: request.ulid, title: 'Material de março' });
    const exportedItems = (rows[0] as { itens: Array<{ ulid: string; arquivos: unknown[] }> })
      .itens;
    expect(exportedItems.map((item) => item.ulid)).toEqual(items.map((item) => item.ulid));
    expect(exportedItems[0]?.arquivos).toEqual([
      { ulid: upload.json.data?.ulid, nome: upload.json.data?.filename },
    ]);
    const files = await getDb()
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(and(eq(mediaAssets.clientId, client.id)));
    expect(files).toHaveLength(1);
  });
});
