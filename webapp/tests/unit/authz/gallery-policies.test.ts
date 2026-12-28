import { describe, expect, it } from 'vitest';
import type { AuthUser } from '@/server/auth/auth-user';
import type { RequestContext } from '@/server/authz/context';
import { clientRestrictedContext, systemContext } from '@/server/authz/context';
import {
  galleryCommentPolicy,
  galleryDownloadPolicy,
  galleryItemPolicy,
  galleryPolicy,
  galleryReviewerPolicy,
  gallerySubmissionPolicy,
} from '@/server/authz/policies';
import type { GalleryChild, GalleryRecord } from '@/server/authz/policies/records';
import { GalleryStatus, RoleName, UserType } from '@/shared/enums';
import { contextExtras } from '../../helpers/unit-context';

/**
 * Policies das galerias por papel (ESPEC-FASES-2-4, F.4 e matriz A.1). A agência monta
 * (criador), publica e libera (gestor/admin/owner); no portal, o `client_admin` decide e o
 * `client_viewer` sugere; galeria com paciente só para quem decide; rascunho nunca no portal.
 */

const CLIENT = 10;
const OTHER = 20;

function user(role: RoleName, overrides: Partial<AuthUser> = {}): AuthUser {
  const client = role === RoleName.ClientAdmin || role === RoleName.ClientViewer;
  return {
    id: 1,
    ulid: '01JTESTE0000000000000000AA',
    name: 'Pessoa',
    email: 'p@x.test',
    type: client ? UserType.Client : UserType.Agency,
    role,
    isActive: true,
    timezone: 'America/Sao_Paulo',
    locale: 'pt_BR',
    avatarPath: null,
    lastLoginAt: null,
    modules: null,
    ...overrides,
  };
}

function ctx(
  role: RoleName,
  clientIds: readonly number[] | 'all' = [CLIENT],
  overrides: Partial<AuthUser> = {},
): RequestContext {
  const u = user(role, overrides);
  return {
    user: u,
    roles: [role],
    accessibleClientIds: clientIds,
    activeClientId: null,
    system: false,
    ...contextExtras(u, clientIds),
  };
}

function gallery(overrides: Partial<GalleryRecord> = {}): GalleryRecord {
  return { clientId: CLIENT, status: GalleryStatus.Open, containsPatients: false, ...overrides };
}

function child(overrides: Partial<GalleryRecord> = {}): GalleryChild {
  return { gallery: gallery(overrides) };
}

const owner = ctx(RoleName.Owner, 'all');
const admin = ctx(RoleName.Admin, 'all');
const gestor = ctx(RoleName.Gestor);
const criador = ctx(RoleName.Criador);
const clientAdmin = ctx(RoleName.ClientAdmin);
const clientViewer = ctx(RoleName.ClientViewer);

describe('galleryPolicy por papel', () => {
  it('viewAny: todo papel com galleries.view; conta inativa não', () => {
    for (const c of [owner, admin, gestor, criador, clientAdmin, clientViewer]) {
      expect(galleryPolicy.viewAny(c)).toBe(true);
    }
    expect(galleryPolicy.viewAny(ctx(RoleName.Gestor, [CLIENT], { isActive: false }))).toBe(false);
  });

  it('agência: criador monta; gestor/admin/owner montam, publicam, liberam e veem a atividade', () => {
    const g = gallery();
    for (const c of [owner, admin, gestor]) {
      expect(galleryPolicy.view(c, g)).toBe(true);
      expect(galleryPolicy.create(c)).toBe(true);
      expect(galleryPolicy.update(c, g)).toBe(true);
      expect(galleryPolicy.share(c, g)).toBe(true);
      expect(galleryPolicy.delete(c, g)).toBe(true);
      expect(galleryPolicy.deliver(c, g)).toBe(true);
      expect(galleryPolicy.viewActivity(c, g)).toBe(true);
      // Decidir e sugerir são do portal.
      expect(galleryPolicy.decide(c, g)).toBe(false);
      expect(galleryPolicy.suggest(c, g)).toBe(false);
    }
    expect(galleryPolicy.view(criador, g)).toBe(true);
    expect(galleryPolicy.create(criador)).toBe(true);
    expect(galleryPolicy.update(criador, g)).toBe(true);
    expect(galleryPolicy.viewActivity(criador, g)).toBe(true);
    expect(galleryPolicy.share(criador, g)).toBe(false);
    expect(galleryPolicy.delete(criador, g)).toBe(false);
    expect(galleryPolicy.deliver(criador, g)).toBe(false);
  });

  it('agência vê o rascunho e a galeria com paciente', () => {
    expect(galleryPolicy.view(criador, gallery({ status: GalleryStatus.Draft }))).toBe(true);
    expect(galleryPolicy.view(gestor, gallery({ containsPatients: true }))).toBe(true);
  });

  it('cliente fora do alcance: 403 para todos (gestor sem vínculo, portal de outro cliente)', () => {
    const elsewhere = gallery({ clientId: OTHER });
    for (const c of [gestor, criador, clientAdmin, clientViewer]) {
      expect(galleryPolicy.view(c, elsewhere)).toBe(false);
      expect(galleryPolicy.update(c, elsewhere)).toBe(false);
      expect(galleryPolicy.download(c, elsewhere)).toBe(false);
    }
    // Owner/admin alcançam todos os clientes.
    expect(galleryPolicy.share(admin, elsewhere)).toBe(true);
  });

  it('portal: client_admin decide, client_viewer sugere; nenhum monta, publica, libera ou vê a atividade', () => {
    const g = gallery();
    expect(galleryPolicy.view(clientAdmin, g)).toBe(true);
    expect(galleryPolicy.decide(clientAdmin, g)).toBe(true);
    expect(galleryPolicy.suggest(clientAdmin, g)).toBe(true);
    expect(galleryPolicy.download(clientAdmin, g)).toBe(true);

    expect(galleryPolicy.view(clientViewer, g)).toBe(true);
    expect(galleryPolicy.decide(clientViewer, g)).toBe(false);
    expect(galleryPolicy.suggest(clientViewer, g)).toBe(true);
    expect(galleryPolicy.download(clientViewer, g)).toBe(true);

    for (const c of [clientAdmin, clientViewer]) {
      expect(galleryPolicy.create(c)).toBe(false);
      expect(galleryPolicy.update(c, g)).toBe(false);
      expect(galleryPolicy.share(c, g)).toBe(false);
      expect(galleryPolicy.delete(c, g)).toBe(false);
      expect(galleryPolicy.deliver(c, g)).toBe(false);
      expect(galleryPolicy.viewActivity(c, g)).toBe(false);
    }
  });

  it('portal: rascunho nunca; enviada, entregue e encerrada aparecem', () => {
    expect(galleryPolicy.view(clientAdmin, gallery({ status: GalleryStatus.Draft }))).toBe(false);
    expect(galleryPolicy.decide(clientAdmin, gallery({ status: GalleryStatus.Draft }))).toBe(false);
    for (const status of [
      GalleryStatus.Open,
      GalleryStatus.Submitted,
      GalleryStatus.Delivered,
      GalleryStatus.Closed,
    ]) {
      expect(galleryPolicy.view(clientViewer, gallery({ status })), status).toBe(true);
    }
  });

  it('portal: galeria com paciente só para quem decide', () => {
    const patients = gallery({ containsPatients: true });
    expect(galleryPolicy.view(clientAdmin, patients)).toBe(true);
    expect(galleryPolicy.decide(clientAdmin, patients)).toBe(true);
    expect(galleryPolicy.view(clientViewer, patients)).toBe(false);
    expect(galleryPolicy.suggest(clientViewer, patients)).toBe(false);
    expect(galleryPolicy.download(clientViewer, patients)).toBe(false);
  });

  it('contexto de sistema passa; contexto do link (sem usuário) não decide pela policy', () => {
    const g = gallery({ status: GalleryStatus.Draft, containsPatients: true });
    expect(galleryPolicy.view(systemContext(), g)).toBe(true);
    expect(galleryPolicy.deliver(systemContext(), g)).toBe(true);
    // O visitante do link é conferido pelo caso de uso; a policy não lhe dá papel.
    const link = clientRestrictedContext(CLIENT);
    expect(galleryPolicy.update(link, g)).toBe(false);
    expect(galleryPolicy.decide(link, g)).toBe(false);
  });
});

describe('policies dos filhos da galeria (pai nulo nega)', () => {
  const orphan: GalleryChild = { gallery: null };

  it('galleryItemPolicy: vê quem vê a galeria; muda e remove quem monta', () => {
    expect(galleryItemPolicy.view(clientViewer, child())).toBe(true);
    expect(galleryItemPolicy.view(clientViewer, child({ status: GalleryStatus.Draft }))).toBe(
      false,
    );
    expect(galleryItemPolicy.update(criador, child())).toBe(true);
    expect(galleryItemPolicy.delete(criador, child())).toBe(true);
    expect(galleryItemPolicy.update(clientAdmin, child())).toBe(false);
    expect(galleryItemPolicy.create(criador)).toBe(true);
    expect(galleryItemPolicy.create(clientAdmin)).toBe(false);
    for (const action of ['view', 'update', 'delete'] as const) {
      expect(galleryItemPolicy[action](owner, orphan), action).toBe(false);
    }
  });

  it('galleryReviewerPolicy: só a agência vê; só quem publica cria, muda e remove', () => {
    expect(galleryReviewerPolicy.view(criador, child())).toBe(true);
    expect(galleryReviewerPolicy.view(clientAdmin, child())).toBe(false);
    expect(galleryReviewerPolicy.viewAny(clientAdmin)).toBe(false);
    expect(galleryReviewerPolicy.create(gestor)).toBe(true);
    expect(galleryReviewerPolicy.create(criador)).toBe(false);
    expect(galleryReviewerPolicy.update(gestor, child())).toBe(true);
    expect(galleryReviewerPolicy.update(criador, child())).toBe(false);
    expect(galleryReviewerPolicy.delete(criador, child())).toBe(false);
    expect(galleryReviewerPolicy.view(owner, orphan)).toBe(false);
    expect(galleryReviewerPolicy.update(owner, orphan)).toBe(false);
  });

  it('galleryCommentPolicy: comenta quem decide, sugere ou monta; resolver é da agência que monta', () => {
    expect(galleryCommentPolicy.comment(clientAdmin, child())).toBe(true);
    expect(galleryCommentPolicy.comment(clientViewer, child())).toBe(true);
    expect(galleryCommentPolicy.comment(criador, child())).toBe(true);
    expect(galleryCommentPolicy.comment(clientViewer, child({ containsPatients: true }))).toBe(
      false,
    );
    expect(galleryCommentPolicy.create(clientViewer)).toBe(true);
    expect(galleryCommentPolicy.create(criador)).toBe(true);
    expect(galleryCommentPolicy.resolve(criador, child())).toBe(true);
    expect(galleryCommentPolicy.update(gestor, child())).toBe(true);
    expect(galleryCommentPolicy.resolve(clientAdmin, child())).toBe(false);
    expect(galleryCommentPolicy.delete(clientAdmin, child())).toBe(false);
    expect(galleryCommentPolicy.comment(owner, orphan)).toBe(false);
    expect(galleryCommentPolicy.view(owner, orphan)).toBe(false);
  });

  it('gallerySubmissionPolicy: vê a agência e quem decide; nunca muda nem sai; lançar extras no financeiro é de quem libera', () => {
    expect(gallerySubmissionPolicy.view(criador, child())).toBe(true);
    expect(gallerySubmissionPolicy.view(clientAdmin, child())).toBe(true);
    expect(gallerySubmissionPolicy.view(clientViewer, child())).toBe(false);
    for (const c of [owner, gestor, clientAdmin]) {
      expect(gallerySubmissionPolicy.create(c)).toBe(false);
      expect(gallerySubmissionPolicy.update(c, child())).toBe(false);
      expect(gallerySubmissionPolicy.delete(c, child())).toBe(false);
    }
    expect(gallerySubmissionPolicy.billExtras(gestor, child())).toBe(true);
    expect(gallerySubmissionPolicy.billExtras(criador, child())).toBe(false);
    expect(gallerySubmissionPolicy.billExtras(clientAdmin, child())).toBe(false);
    expect(gallerySubmissionPolicy.view(owner, orphan)).toBe(false);
    expect(gallerySubmissionPolicy.billExtras(owner, orphan)).toBe(false);
    // "Marcar extras como pagas" saiu (ESPEC-FASE-5, G5-D19): quem marca pago é o financeiro.
    expect('markPaid' in gallerySubmissionPolicy).toBe(false);
  });

  it('galleryDownloadPolicy: pede e baixa quem baixa da galeria; expirar ou apagar é de quem libera', () => {
    expect(galleryDownloadPolicy.request(clientViewer, child())).toBe(true);
    expect(galleryDownloadPolicy.view(clientAdmin, child())).toBe(true);
    expect(galleryDownloadPolicy.request(clientViewer, child({ containsPatients: true }))).toBe(
      false,
    );
    expect(galleryDownloadPolicy.update(gestor, child())).toBe(true);
    expect(galleryDownloadPolicy.delete(criador, child())).toBe(false);
    expect(galleryDownloadPolicy.delete(clientAdmin, child())).toBe(false);
    expect(galleryDownloadPolicy.view(owner, orphan)).toBe(false);
    expect(galleryDownloadPolicy.update(owner, orphan)).toBe(false);
  });
});
