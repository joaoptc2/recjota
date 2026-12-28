import { beforeEach, describe, expect, it } from 'vitest';
import {
  cloudConnectionPolicy,
  mediaAssetPolicy,
  mediaFolderPolicy,
  postMediaPolicy,
  postPolicy,
} from '@/server/authz/policies';
import { can } from '@/server/authz/policy';
import { PostStatus, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createPost, createUser } from '../../helpers/factories';

/**
 * Policies do subsistema de mídia por papel (MIDIA-177 a MIDIA-181),
 * equivalentes a `MediaAssetPolicy`, `MediaFolderPolicy` e
 * `CloudConnectionPolicy` do Laravel: ações sem registro checam só a
 * permissão; com registro, também o alcance do cliente (TenantAware).
 */

type Row = Record<string, boolean>;

describe('policies de mídia, pasta e conexão de nuvem por papel', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('matriz: ver todos; enviar sem o visualizador; excluir e conectar nuvem só owner, admin e gestor (MIDIA-177, MIDIA-179 a MIDIA-181)', async () => {
    const client = await createClient();
    const record = { clientId: client.id };
    const roles = [
      RoleName.Owner,
      RoleName.Admin,
      RoleName.Gestor,
      RoleName.Criador,
      RoleName.ClientAdmin,
      RoleName.ClientViewer,
    ] as const;

    const table: Record<string, Row> = {};
    for (const role of roles) {
      const seesAll = role === RoleName.Owner || role === RoleName.Admin;
      const user = await createUser({ role, clients: seesAll ? [] : [client] });
      const ctx = await contextFor(user);
      table[role] = {
        assetViewAny: can(ctx, mediaAssetPolicy, 'viewAny'),
        assetView: can(ctx, mediaAssetPolicy, 'view', record),
        assetCreate: can(ctx, mediaAssetPolicy, 'create'),
        assetUpdate: can(ctx, mediaAssetPolicy, 'update', record),
        assetDelete: can(ctx, mediaAssetPolicy, 'delete', record),
        folderCreate: can(ctx, mediaFolderPolicy, 'create'),
        folderUpdate: can(ctx, mediaFolderPolicy, 'update', record),
        folderDelete: can(ctx, mediaFolderPolicy, 'delete', record),
        cloudView: can(ctx, cloudConnectionPolicy, 'view', record),
        cloudCreate: can(ctx, cloudConnectionPolicy, 'create'),
        cloudDelete: can(ctx, cloudConnectionPolicy, 'delete', record),
      };
    }

    const all = (value: boolean): Row => ({
      assetViewAny: true,
      assetView: true,
      assetCreate: value,
      assetUpdate: value,
      assetDelete: value,
      folderCreate: value,
      folderUpdate: value,
      folderDelete: value,
      cloudView: true,
      cloudCreate: value,
      cloudDelete: value,
    });
    expect(table[RoleName.Owner]).toEqual(all(true));
    expect(table[RoleName.Admin]).toEqual(all(true));
    expect(table[RoleName.Gestor]).toEqual(all(true));
    // Criador envia e organiza (media.upload), mas não exclui nem conecta nuvem.
    expect(table[RoleName.Criador]).toEqual({
      ...all(true),
      assetDelete: false,
      cloudCreate: false,
      cloudDelete: false,
    });
    // O aprovador tem media.upload, mas a área padrão é a Biblioteca, que o portal não tem
    // (ESPEC-FASE-5, P-D6; o portal nunca teve biblioteca, MIDIA-184): com a origem da galeria ou
    // do composer, a permissão passa (o envio pelo portal só existe pelo pedido de material, A2).
    expect(table[RoleName.ClientAdmin]).toEqual({
      ...all(false),
      cloudCreate: false,
      cloudDelete: false,
    });
    expect(table[RoleName.ClientViewer]).toEqual(all(false));
  });

  it('com registro, alcance do cliente primeiro: gestor de outro cliente só passa nas ações sem registro; client_id nulo nega (MIDIA-178)', async () => {
    const mine = await createClient();
    const other = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
    const ctx = await contextFor(gestor);

    expect(can(ctx, mediaAssetPolicy, 'viewAny')).toBe(true);
    expect(can(ctx, mediaAssetPolicy, 'create')).toBe(true);
    for (const action of ['view', 'update', 'delete'] as const) {
      expect(can(ctx, mediaAssetPolicy, action, { clientId: mine.id }), action).toBe(true);
      expect(can(ctx, mediaAssetPolicy, action, { clientId: other.id }), action).toBe(false);
      expect(can(ctx, mediaFolderPolicy, action, { clientId: other.id }), action).toBe(false);
      expect(can(ctx, cloudConnectionPolicy, action, { clientId: other.id }), action).toBe(false);
    }
    // Conexão "da agência" (`client_id` nulo no banco): negada até para o owner.
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const agencyConnection = { clientId: null } as unknown as { clientId: number };
    expect(can(owner, cloudConnectionPolicy, 'view', agencyConnection)).toBe(false);
  });

  it('mídia do post segue o post pai: viewAny = posts.view, create = posts.update, update/delete = update do post (MIDIA-182)', async () => {
    const client = await createClient();
    const draft = await createPost({ clientId: client.id });
    const published = await createPost({ clientId: client.id, status: PostStatus.Published });
    const criador = await contextFor(
      await createUser({ role: RoleName.Criador, clients: [client] }),
    );
    const viewer = await contextFor(
      await createUser({ role: RoleName.ClientViewer, clients: [client] }),
    );

    expect(can(criador, postMediaPolicy, 'viewAny')).toBe(true);
    expect(can(criador, postMediaPolicy, 'create')).toBe(true);
    for (const action of ['update', 'delete'] as const) {
      expect(can(criador, postMediaPolicy, action, { post: draft }), action).toBe(
        can(criador, postPolicy, 'update', draft),
      );
      expect(can(criador, postMediaPolicy, action, { post: draft }), action).toBe(true);
      // Post publicado não se edita: a mídia dele também não.
      expect(can(criador, postMediaPolicy, action, { post: published }), action).toBe(false);
    }
    expect(can(viewer, postMediaPolicy, 'viewAny')).toBe(true);
    expect(can(viewer, postMediaPolicy, 'view', { post: draft })).toBe(true);
    expect(can(viewer, postMediaPolicy, 'create')).toBe(false);
    expect(can(viewer, postMediaPolicy, 'update', { post: draft })).toBe(false);
  });
});
