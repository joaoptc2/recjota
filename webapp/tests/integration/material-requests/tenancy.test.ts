import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as mediaRoute } from '@/app/api/midia/[ulid]/[variante]/route';
import { POST as uploadRoute } from '@/app/api/midia/enviar/route';
import {
  markMaterialItem,
  reviewMaterialItem,
} from '@/server/modules/material-requests/actions/items';
import {
  getMaterialRequestDetail,
  getMaterialRequestsPage,
  getPortalMaterialRequest,
  getPortalMaterialRequests,
} from '@/server/modules/material-requests/queries';
import { MaterialItemKind, RoleName } from '@/shared/enums';
import { MATERIAL_MESSAGES } from '@/shared/rules/material-requests';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { createMaterialRequest, createMaterialRequestItem } from '../../helpers/fase5';
import { jpeg, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-pedidos-tenancy-');

async function upload(params: Record<string, string>, filename = 'logo.jpg') {
  const body = Uint8Array.from(await jpeg(200, 200));
  const response = await uploadRoute(
    new Request(
      `http://localhost:3000/api/midia/enviar?${new URLSearchParams(params).toString()}`,
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          origin: 'http://localhost:3000',
          'x-filename': encodeURIComponent(filename),
          'content-type': 'image/jpeg',
        },
        body,
        duplex: 'half',
      } as RequestInit,
    ),
  );
  return {
    response,
    json: (await response.json()) as { ok: boolean; message: string; data?: { ulid: string } },
  };
}

/** Dois clientes, cada um com um pedido aberto, a equipe e quem envia no portal. */
async function twoClients() {
  const clientA = await createClient({ name: 'Cliente A' });
  const clientB = await createClient({ name: 'Cliente B' });
  const requestA = await createMaterialRequest({ clientId: clientA.id, state: 'open' });
  const itemA = await createMaterialRequestItem({ request: requestA });
  const textA = await createMaterialRequestItem({ request: requestA, kind: MaterialItemKind.Text });
  const requestB = await createMaterialRequest({ clientId: clientB.id, state: 'open' });
  const itemB = await createMaterialRequestItem({ request: requestB });
  return {
    clientA,
    clientB,
    requestA,
    itemA,
    textA,
    requestB,
    itemB,
    gestorA: await createUser({ role: RoleName.Gestor, clients: [clientA] }),
    senderA: await createUser({ role: RoleName.ClientAdmin, clients: [clientA] }),
    viewerA: await createUser({ role: RoleName.ClientViewer, clients: [clientA] }),
    senderB: await createUser({ role: RoleName.ClientAdmin, clients: [clientB] }),
  };
}

describe('pedidos de material: tenancy e papéis', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('pessoa de outro cliente: detalhe, marcar e enviar arquivo → 403 (por ULID, sem escopo: a policy nega)', async () => {
    const s = await twoClients();
    const ctxB = await contextFor(s.senderB);
    await expect(getPortalMaterialRequest(ctxB, s.requestA.ulid)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      markMaterialItem(ctxB, { itemUlid: s.textA.ulid, outcome: 'sent', text: 'x', note: null }),
    ).rejects.toMatchObject({ status: 403 });

    await signIn(s.senderB.id);
    const refused = await upload({ cliente: s.clientA.ulid, pedido: s.itemA.ulid });
    expect(refused.response.status).toBe(403);

    const list = await getPortalMaterialRequests(ctxB);
    expect(list.rows.map((row) => row.ulid)).toEqual([s.requestB.ulid]);
  });

  it('item de um cliente com o ?cliente= de outro → 404 (não se confirma a existência)', async () => {
    const s = await twoClients();
    await signIn(s.senderA.id);
    const mixed = await upload({ cliente: s.clientB.ulid, pedido: s.itemA.ulid });
    expect(mixed.response.status).toBe(404);
    expect(mixed.json.message).toBe(MATERIAL_MESSAGES.itemNotFound);
  });

  it('ULID malformado ou inexistente → 404', async () => {
    const s = await twoClients();
    const ctx = await contextFor(s.senderA);
    await expect(getPortalMaterialRequest(ctx, 'nao-e-ulid')).rejects.toMatchObject({
      status: 404,
    });
    await expect(getPortalMaterialRequest(ctx, '01JZZZZZZZZZZZZZZZZZZZZZZZ')).rejects.toMatchObject(
      { status: 404 },
    );
    await signIn(s.senderA.id);
    const bad = await upload({ cliente: s.clientA.ulid, pedido: 'nao-e-ulid' });
    expect(bad.response.status).toBe(404);
  });

  it('quem só acompanha (client_viewer) vê o pedido, mas não marca nem envia (403)', async () => {
    const s = await twoClients();
    const ctx = await contextFor(s.viewerA);
    const detail = await getPortalMaterialRequest(ctx, s.requestA.ulid);
    expect(detail.items.every((item) => !item.canMark && item.uploadUrl === null)).toBe(true);
    await expect(
      markMaterialItem(ctx, { itemUlid: s.textA.ulid, outcome: 'sent', text: 'x', note: null }),
    ).rejects.toMatchObject({ status: 403 });
    await signIn(s.viewerA.id);
    const refused = await upload({ cliente: s.clientA.ulid, pedido: s.itemA.ulid });
    expect(refused.response.status).toBe(403);
  });

  it('pelo portal, arquivo só entra por pedido: envio sem ?pedido= → 403 com o caminho', async () => {
    const s = await twoClients();
    await signIn(s.senderA.id);
    const refused = await upload({ cliente: s.clientA.ulid });
    expect(refused.response.status).toBe(403);
    expect(refused.json.message).toBe(MATERIAL_MESSAGES.noOrder);
  });

  it('rascunho não aparece no portal (lista) e o acesso direto é negado', async () => {
    const s = await twoClients();
    const draft = await createMaterialRequest({ clientId: s.clientA.id, state: 'draft' });
    const ctx = await contextFor(s.senderA);
    const list = await getPortalMaterialRequests(ctx);
    expect(list.rows.map((row) => row.ulid)).not.toContain(draft.ulid);
    await expect(getPortalMaterialRequest(ctx, draft.ulid)).rejects.toMatchObject({ status: 403 });
  });

  it('agência: gestor de outro cliente → 403 no detalhe e na conferência; criador vê, mas não confere', async () => {
    const s = await twoClients();
    const gestorB = await createUser({ role: RoleName.Gestor, clients: [s.clientB] });
    const ctxGestorB = await contextFor(gestorB);
    await expect(getMaterialRequestDetail(ctxGestorB, s.requestA.ulid)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      reviewMaterialItem(ctxGestorB, { itemUlid: s.itemA.ulid, outcome: 'dismiss', note: null }),
    ).rejects.toMatchObject({ status: 403 });
    const page = await getMaterialRequestsPage(ctxGestorB, {});
    expect(page.rows.map((row) => row.ulid)).toEqual([s.requestB.ulid]);

    const criador = await createUser({ role: RoleName.Criador, clients: [s.clientA] });
    const ctxCriador = await contextFor(criador);
    const detail = await getMaterialRequestDetail(ctxCriador, s.requestA.ulid);
    expect(detail.can).toEqual({ edit: false, send: false, cancel: false, complete: false });
    expect(detail.items.every((item) => !item.review.dismiss)).toBe(true);
    await expect(
      reviewMaterialItem(ctxCriador, { itemUlid: s.itemA.ulid, outcome: 'dismiss', note: null }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('o arquivo do item é entregue a quem envia no portal (rota autenticada) e negado à pessoa de outro cliente', async () => {
    const s = await twoClients();
    await signIn(s.senderA.id);
    const sent = await upload({ cliente: s.clientA.ulid, pedido: s.itemA.ulid });
    expect(sent.response.status).toBe(200);
    const ulid = sent.json.data?.ulid ?? '';

    const own = await mediaRoute(new Request(`http://localhost:3000/api/midia/${ulid}/original`), {
      params: Promise.resolve({ ulid, variante: 'original' }),
    });
    expect(own.status).toBe(200);
    expect(own.headers.get('content-type')).toBe('image/jpeg');

    resetFakeRequest();
    await signIn(s.senderB.id);
    const other = await mediaRoute(
      new Request(`http://localhost:3000/api/midia/${ulid}/original`),
      {
        params: Promise.resolve({ ulid, variante: 'original' }),
      },
    );
    expect([403, 404]).toContain(other.status);
  });
});
