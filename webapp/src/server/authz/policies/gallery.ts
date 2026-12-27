import 'server-only';
import { AppModule, GalleryStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission, WebappPermission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency, isClient } from '../policy';
import type { GalleryRecord } from './records';

/**
 * Galerias de prova e entrega (ESPEC-FASES-2-4, F.4; só do webapp, sem model no Laravel).
 *
 * - Agência: ver com `galleries.view`; montar (fotos, marca, editadas) com `galleries.manage`;
 *   publicar, pessoas, links, PIN, reabrir, registrar e excluir com `galleries.share`; liberar e
 *   marcar extras pagas com `galleries.deliver`. Sempre no cliente alcançado (`allows`).
 * - Cliente (portal): vê a galeria publicada do próprio cliente; galeria com paciente só para
 *   quem decide (`approvals.decide`, o `client_admin`); decide com `approvals.decide`, sugere com
 *   `comments.create`. Nunca vê a atividade, os links nem os outros contatos.
 *
 * Módulo (ESPEC-FASE-5, A.3): tudo na área `galerias` — inclusive `approvals.decide` (escolha e
 * galeria com paciente) e `comments.create` (sugerir), que são compartilhadas.
 *
 * Fase 5 (G.4): prorrogar o prazo (`extendDeadline`) é `share`; apagar fotos do servidor, "Guardar
 * até eu excluir" e o tempo de guarda (`purgeMedia`) exigem `galleries.purge` (owner e admin). Sem a
 * galeria, `purgeMedia` é a checagem global (Configurações › Galerias).
 *
 * O visitante do link não tem usuário: o caso de uso confere o link e consulta com
 * `clientRestrictedContext` (F.4, "O link é a credencial").
 */
function view(ctx: RequestContext, gallery: GalleryRecord): boolean {
  if (!allows(ctx, WebappPermission.GalleriesView, gallery.clientId)) {
    return false;
  }
  if (!isClient(ctx)) {
    return true;
  }
  if (!GalleryStatus.clientCanSee(gallery.status)) {
    return false;
  }
  return (
    !gallery.containsPatients ||
    allows(ctx, Permission.ApprovalsDecide, gallery.clientId, AppModule.Galerias)
  );
}

function update(ctx: RequestContext, gallery: GalleryRecord): boolean {
  return isAgency(ctx) && allows(ctx, WebappPermission.GalleriesManage, gallery.clientId);
}

function share(ctx: RequestContext, gallery: GalleryRecord): boolean {
  return isAgency(ctx) && allows(ctx, WebappPermission.GalleriesShare, gallery.clientId);
}

function deliver(ctx: RequestContext, gallery: GalleryRecord): boolean {
  return isAgency(ctx) && allows(ctx, WebappPermission.GalleriesDeliver, gallery.clientId);
}

function purgeMedia(ctx: RequestContext, gallery?: GalleryRecord): boolean {
  if (!isAgency(ctx)) {
    return false;
  }
  return gallery === undefined
    ? allowsGlobally(ctx, WebappPermission.GalleriesPurge)
    : allows(ctx, WebappPermission.GalleriesPurge, gallery.clientId);
}

/** Quem abriu, o que escolheu, as pessoas e os links: só a agência. */
function viewActivity(ctx: RequestContext, gallery: GalleryRecord): boolean {
  return isAgency(ctx) && allows(ctx, WebappPermission.GalleriesView, gallery.clientId);
}

export const galleryPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, WebappPermission.GalleriesView),
  view,
  create: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.GalleriesManage),
  update,
  /** Excluir de vez (só rascunho ou encerrada, conferido no caso de uso). */
  delete: share,
  share,
  deliver,
  viewActivity,
  extendDeadline: share,
  purgeMedia,
  /** No portal: monta a escolha e envia (o `client_admin`). */
  decide: (ctx, gallery: GalleryRecord) =>
    isClient(ctx) &&
    view(ctx, gallery) &&
    allows(ctx, Permission.ApprovalsDecide, gallery.clientId, AppModule.Galerias),
  /** No portal: sugere e pede ajuste (o `client_viewer`, e quem decide também comenta). */
  suggest: (ctx, gallery: GalleryRecord) =>
    isClient(ctx) &&
    view(ctx, gallery) &&
    allows(ctx, Permission.CommentsCreate, gallery.clientId, AppModule.Galerias),
  /** Baixar: quem vê a galeria; a liberação de cada foto é conferida no caso de uso. */
  download: view,
});
