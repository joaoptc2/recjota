import { describe, expect, it } from 'vitest';
import type { AuthUser } from '@/server/auth/auth-user';
import type { RequestContext } from '@/server/authz/context';
import { clientRestrictedContext, systemContext } from '@/server/authz/context';
import {
  approvalGuestPolicy,
  approvalPolicy,
  clientCompliancePolicy,
  contentIdeaPolicy,
  galleryPolicy,
  gallerySubmissionPolicy,
  imageConsentPolicy,
  materialRequestItemPolicy,
  materialRequestPolicy,
  mediaAssetPolicy,
  postCompliancePolicy,
} from '@/server/authz/policies';
import type {
  ContentIdeaRecord,
  GalleryChild,
  GalleryRecord,
  MaterialRequestItemRecord,
  MaterialRequestRecord,
} from '@/server/authz/policies/records';
import {
  AppModule,
  ApprovalRole,
  ContentIdeaStatus,
  GalleryStatus,
  MaterialItemStatus,
  MaterialRequestStatus,
  RoleName,
  UserType,
} from '@/shared/enums';
import { contextExtras } from '../../helpers/unit-context';

/**
 * As 7 policies novas e as ações novas em policies existentes da Fase 5 (ESPEC-FASE-5, A.7 e F0),
 * por papel: owner, admin, gestor, criador, `client_admin`, `client_viewer`, o link mágico e o
 * sistema. Inclui a revisão adversarial: `classifyPatient` só para a agência (o `client_admin` tem
 * `media.upload` e `conteudo`) e `removeFile` do item do pedido (A-D22).
 */

const CLIENT = 10;
const OTHER = 20;
const ME = 1;

function user(role: RoleName, modules: AuthUser['modules'] = null): AuthUser {
  const client = role === RoleName.ClientAdmin || role === RoleName.ClientViewer;
  return {
    id: ME,
    ulid: '01JTESTE0000000000000000AA',
    name: 'Pessoa',
    email: 'p@x.test',
    type: client ? UserType.Client : UserType.Agency,
    role,
    isActive: true,
    timezone: 'America/Recife',
    locale: 'pt_BR',
    avatarPath: null,
    lastLoginAt: null,
    modules,
  };
}

function ctx(
  role: RoleName,
  clientIds: readonly number[] | 'all' = [CLIENT],
  options: {
    approvalRoles?: Readonly<Record<number, ApprovalRole | null>>;
    modules?: AuthUser['modules'];
  } = {},
): RequestContext {
  const u = user(role, options.modules ?? null);
  return {
    user: u,
    roles: [role],
    accessibleClientIds: clientIds,
    activeClientId: null,
    system: false,
    ...contextExtras(u, clientIds, options.approvalRoles ?? {}),
  };
}

const owner = ctx(RoleName.Owner, 'all');
const admin = ctx(RoleName.Admin, 'all');
const gestor = ctx(RoleName.Gestor);
const criador = ctx(RoleName.Criador);
const clientAdmin = ctx(RoleName.ClientAdmin);
const clientViewer = ctx(RoleName.ClientViewer);
const magicLink = clientRestrictedContext(CLIENT);
const system = systemContext();

const mine = { clientId: CLIENT };
const others = { clientId: OTHER };

function idea(status: ContentIdeaStatus, clientId = CLIENT): ContentIdeaRecord {
  return { clientId, status };
}

function request(status: MaterialRequestStatus, clientId = CLIENT): MaterialRequestRecord {
  return { clientId, status };
}

function item(
  requestStatus: MaterialRequestStatus | null,
  status: MaterialItemStatus = MaterialItemStatus.Pending,
  clientId = CLIENT,
): MaterialRequestItemRecord {
  return { request: requestStatus === null ? null : request(requestStatus, clientId), status };
}

describe('approvalGuestPolicy (pessoa sem conta, A1)', () => {
  it('gerencia quem tem clients.manage_team no módulo Clientes: owner, admin e gestor do cliente', () => {
    for (const who of [owner, admin, gestor]) {
      expect(approvalGuestPolicy.viewAny(who)).toBe(true);
      expect(approvalGuestPolicy.create(who)).toBe(true);
      expect(approvalGuestPolicy.view(who, mine)).toBe(true);
      expect(approvalGuestPolicy.update(who, mine)).toBe(true);
      expect(approvalGuestPolicy.delete(who, mine)).toBe(true);
    }
  });

  it('criador, usuários do cliente, link mágico e outro cliente: não', () => {
    for (const who of [criador, clientAdmin, clientViewer, magicLink]) {
      expect(approvalGuestPolicy.viewAny(who)).toBe(false);
      expect(approvalGuestPolicy.create(who)).toBe(false);
      expect(approvalGuestPolicy.view(who, mine)).toBe(false);
      expect(approvalGuestPolicy.update(who, mine)).toBe(false);
    }
    expect(approvalGuestPolicy.update(gestor, others)).toBe(false);
  });

  it('sem o módulo Clientes, o gestor não gerencia (a permissão é da área Clientes)', () => {
    const noClients = ctx(RoleName.Gestor, [CLIENT], { modules: [AppModule.Conteudo] });
    expect(approvalGuestPolicy.update(noClients, mine)).toBe(false);
    expect(approvalGuestPolicy.viewAny(noClients)).toBe(false);
  });
});

describe('contentIdeaPolicy (pauta, A3)', () => {
  it('a agência vê tudo; o cliente nunca vê rascunho', () => {
    expect(contentIdeaPolicy.view(criador, idea(ContentIdeaStatus.Draft))).toBe(true);
    expect(contentIdeaPolicy.view(clientAdmin, idea(ContentIdeaStatus.Draft))).toBe(false);
    expect(contentIdeaPolicy.view(clientViewer, idea(ContentIdeaStatus.Draft))).toBe(false);
    expect(contentIdeaPolicy.view(clientViewer, idea(ContentIdeaStatus.AwaitingClient))).toBe(true);
    expect(contentIdeaPolicy.view(clientAdmin, idea(ContentIdeaStatus.Approved, OTHER))).toBe(
      false,
    );
    expect(contentIdeaPolicy.viewAny(clientViewer)).toBe(true);
  });

  it('cria, edita e vira post quem cria post na agência; o cliente não', () => {
    for (const who of [owner, admin, gestor, criador]) {
      expect(contentIdeaPolicy.create(who)).toBe(true);
      expect(contentIdeaPolicy.update(who, idea(ContentIdeaStatus.Approved))).toBe(true);
      expect(contentIdeaPolicy.createPost(who, idea(ContentIdeaStatus.Approved))).toBe(true);
    }
    for (const who of [clientAdmin, clientViewer, magicLink]) {
      expect(contentIdeaPolicy.create(who)).toBe(false);
      expect(contentIdeaPolicy.update(who, idea(ContentIdeaStatus.Approved))).toBe(false);
      expect(contentIdeaPolicy.createPost(who, idea(ContentIdeaStatus.Approved))).toBe(false);
    }
  });

  it('só se apaga rascunho ou cancelado', () => {
    expect(contentIdeaPolicy.delete(criador, idea(ContentIdeaStatus.Draft))).toBe(true);
    expect(contentIdeaPolicy.delete(criador, idea(ContentIdeaStatus.Canceled))).toBe(true);
    for (const status of [
      ContentIdeaStatus.AwaitingClient,
      ContentIdeaStatus.Approved,
      ContentIdeaStatus.ChangesRequested,
      ContentIdeaStatus.Rejected,
    ]) {
      expect(contentIdeaPolicy.delete(owner, idea(status)), status).toBe(false);
    }
  });

  it('envia para o cliente quem pede aprovação (o criador não)', () => {
    expect(contentIdeaPolicy.send(gestor, idea(ContentIdeaStatus.Draft))).toBe(true);
    expect(contentIdeaPolicy.send(criador, idea(ContentIdeaStatus.Draft))).toBe(false);
    expect(contentIdeaPolicy.send(clientAdmin, idea(ContentIdeaStatus.Draft))).toBe(false);
  });

  it('decide o usuário do cliente com papel "Decide" na aprovação (A-D1)', () => {
    const awaiting = idea(ContentIdeaStatus.AwaitingClient);
    expect(contentIdeaPolicy.decide(clientAdmin, awaiting)).toBe(true);
    // O visualizador é "Revisa" por padrão: comenta, não decide.
    expect(contentIdeaPolicy.decide(clientViewer, awaiting)).toBe(false);
    // O client_admin rebaixado para "Acompanha" no vínculo não decide.
    const follower = ctx(RoleName.ClientAdmin, [CLIENT], {
      approvalRoles: { [CLIENT]: ApprovalRole.Follower },
    });
    expect(contentIdeaPolicy.decide(follower, awaiting)).toBe(false);
    // A agência nunca decide pela pauta do cliente; o link mágico não tem usuário.
    expect(contentIdeaPolicy.decide(owner, awaiting)).toBe(false);
    expect(contentIdeaPolicy.decide(magicLink, awaiting)).toBe(false);
    // Rascunho não é visto, logo não é decidido; outro cliente também não.
    expect(contentIdeaPolicy.decide(clientAdmin, idea(ContentIdeaStatus.Draft))).toBe(false);
    expect(
      contentIdeaPolicy.decide(clientAdmin, idea(ContentIdeaStatus.AwaitingClient, OTHER)),
    ).toBe(false);
  });

  it('sem o módulo Aprovações, o client_admin não decide', () => {
    const noApprovals = ctx(RoleName.ClientAdmin, [CLIENT], { modules: [AppModule.Conteudo] });
    expect(contentIdeaPolicy.decide(noApprovals, idea(ContentIdeaStatus.AwaitingClient))).toBe(
      false,
    );
  });
});

describe('materialRequestPolicy e materialRequestItemPolicy (pedidos de material, A2)', () => {
  it('a agência com briefs.manage cria, edita, envia, revisa e apaga; o criador só vê', () => {
    for (const who of [owner, admin, gestor]) {
      expect(materialRequestPolicy.create(who)).toBe(true);
      for (const action of ['update', 'delete', 'send', 'review'] as const) {
        expect(materialRequestPolicy[action](who, request(MaterialRequestStatus.Open))).toBe(true);
      }
    }
    expect(materialRequestPolicy.view(criador, request(MaterialRequestStatus.Draft))).toBe(true);
    expect(materialRequestPolicy.create(criador)).toBe(false);
    expect(materialRequestPolicy.update(criador, request(MaterialRequestStatus.Draft))).toBe(false);
    expect(materialRequestPolicy.update(clientAdmin, request(MaterialRequestStatus.Open))).toBe(
      false,
    );
  });

  it('o cliente nunca vê rascunho; marca item só de pedido aberto e com briefs.create', () => {
    expect(materialRequestPolicy.view(clientViewer, request(MaterialRequestStatus.Draft))).toBe(
      false,
    );
    expect(materialRequestPolicy.view(clientViewer, request(MaterialRequestStatus.Open))).toBe(
      true,
    );
    expect(materialRequestPolicy.mark(clientAdmin, request(MaterialRequestStatus.Open))).toBe(true);
    expect(materialRequestPolicy.mark(clientViewer, request(MaterialRequestStatus.Open))).toBe(
      false,
    );
    for (const status of [
      MaterialRequestStatus.Draft,
      MaterialRequestStatus.Completed,
      MaterialRequestStatus.Canceled,
    ]) {
      expect(materialRequestPolicy.mark(clientAdmin, request(status)), status).toBe(false);
    }
    expect(
      materialRequestPolicy.mark(clientAdmin, request(MaterialRequestStatus.Open, OTHER)),
    ).toBe(false);
    // A agência não marca pelo cliente.
    expect(materialRequestPolicy.mark(owner, request(MaterialRequestStatus.Open))).toBe(false);
  });

  it('o item segue o pedido pai; sem pai, nega', () => {
    expect(materialRequestItemPolicy.view(clientViewer, item(MaterialRequestStatus.Open))).toBe(
      true,
    );
    expect(materialRequestItemPolicy.view(clientViewer, item(MaterialRequestStatus.Draft))).toBe(
      false,
    );
    expect(materialRequestItemPolicy.update(gestor, item(MaterialRequestStatus.Draft))).toBe(true);
    expect(materialRequestItemPolicy.delete(gestor, item(MaterialRequestStatus.Draft))).toBe(true);
    expect(materialRequestItemPolicy.review(gestor, item(MaterialRequestStatus.Open))).toBe(true);
    expect(materialRequestItemPolicy.mark(clientAdmin, item(MaterialRequestStatus.Open))).toBe(
      true,
    );
    for (const action of ['view', 'update', 'delete', 'mark', 'review', 'upload'] as const) {
      expect(materialRequestItemPolicy[action](owner, item(null)), action).toBe(false);
      expect(materialRequestItemPolicy[action](clientAdmin, item(null)), action).toBe(false);
    }
  });

  it('enviar arquivo: o client_admin com media.upload na área Briefings, em pedido aberto', () => {
    expect(materialRequestItemPolicy.upload(clientAdmin, item(MaterialRequestStatus.Open))).toBe(
      true,
    );
    expect(materialRequestItemPolicy.upload(clientViewer, item(MaterialRequestStatus.Open))).toBe(
      false,
    );
    expect(
      materialRequestItemPolicy.upload(clientAdmin, item(MaterialRequestStatus.Completed)),
    ).toBe(false);
    const noBriefings = ctx(RoleName.ClientAdmin, [CLIENT], { modules: [AppModule.Conteudo] });
    expect(materialRequestItemPolicy.upload(noBriefings, item(MaterialRequestStatus.Open))).toBe(
      false,
    );
  });

  it('removeFile (A-D22): quem enviou remove enquanto o item está pendente ou enviado', () => {
    const mineFile = { uploadedBy: ME };
    const theirFile = { uploadedBy: 99 };
    for (const status of [MaterialItemStatus.Pending, MaterialItemStatus.Sent]) {
      expect(
        materialRequestItemPolicy.removeFile(
          clientAdmin,
          item(MaterialRequestStatus.Open, status),
          mineFile,
        ),
        status,
      ).toBe(true);
    }
    // Arquivo de outra pessoa: o cliente não remove.
    expect(
      materialRequestItemPolicy.removeFile(
        clientAdmin,
        item(MaterialRequestStatus.Open),
        theirFile,
      ),
    ).toBe(false);
    // Conta apagada (uploaded_by nulo): só a agência remove.
    expect(
      materialRequestItemPolicy.removeFile(clientAdmin, item(MaterialRequestStatus.Open), {
        uploadedBy: null,
      }),
    ).toBe(false);
    expect(
      materialRequestItemPolicy.removeFile(gestor, item(MaterialRequestStatus.Open), {
        uploadedBy: null,
      }),
    ).toBe(true);
  });

  it('removeFile: a agência com media.delete remove; o criador (sem media.delete) não', () => {
    expect(
      materialRequestItemPolicy.removeFile(gestor, item(MaterialRequestStatus.Open), {
        uploadedBy: 99,
      }),
    ).toBe(true);
    expect(
      materialRequestItemPolicy.removeFile(criador, item(MaterialRequestStatus.Open), {
        uploadedBy: 99,
      }),
    ).toBe(false);
    expect(
      materialRequestItemPolicy.removeFile(
        gestor,
        item(MaterialRequestStatus.Open, undefined, OTHER),
        {
          uploadedBy: 99,
        },
      ),
    ).toBe(false);
  });

  it('removeFile: pedido cancelado, item aceito/dispensado/indisponível ou sem pai, ninguém remove', () => {
    const file = { uploadedBy: ME };
    expect(
      materialRequestItemPolicy.removeFile(owner, item(MaterialRequestStatus.Canceled), file),
    ).toBe(false);
    expect(materialRequestItemPolicy.removeFile(owner, item(null), file)).toBe(false);
    for (const status of [
      MaterialItemStatus.Accepted,
      MaterialItemStatus.Dismissed,
      MaterialItemStatus.Unavailable,
    ]) {
      expect(
        materialRequestItemPolicy.removeFile(owner, item(MaterialRequestStatus.Open, status), file),
        status,
      ).toBe(false);
      expect(
        materialRequestItemPolicy.removeFile(
          clientAdmin,
          item(MaterialRequestStatus.Open, status),
          file,
        ),
        status,
      ).toBe(false);
    }
    // Quem enviou mas perdeu o acesso ao cliente (não vê mais o pedido): não remove.
    const lostAccess = ctx(RoleName.ClientAdmin, [OTHER]);
    expect(
      materialRequestItemPolicy.removeFile(lostAccess, item(MaterialRequestStatus.Open), file),
    ).toBe(false);
  });
});

describe('clientCompliancePolicy (perfil CFM, C2)', () => {
  it('vê quem vê o cliente na agência; edita e confere a bio quem edita o cliente', () => {
    expect(clientCompliancePolicy.view(criador, mine)).toBe(true);
    expect(clientCompliancePolicy.update(criador, mine)).toBe(false);
    for (const who of [owner, admin, gestor]) {
      expect(clientCompliancePolicy.create(who)).toBe(true);
      expect(clientCompliancePolicy.create(who, mine)).toBe(true);
      expect(clientCompliancePolicy.update(who, mine)).toBe(true);
      expect(clientCompliancePolicy.checkBio(who, mine)).toBe(true);
      expect(clientCompliancePolicy.delete(who, mine)).toBe(true);
    }
    expect(clientCompliancePolicy.update(gestor, others)).toBe(false);
  });

  it('o cliente nunca vê nem edita o perfil (tela técnica fora do portal)', () => {
    for (const who of [clientAdmin, clientViewer, magicLink]) {
      expect(clientCompliancePolicy.viewAny(who)).toBe(false);
      expect(clientCompliancePolicy.view(who, mine)).toBe(false);
      expect(clientCompliancePolicy.create(who, mine)).toBe(false);
      expect(clientCompliancePolicy.update(who, mine)).toBe(false);
    }
  });
});

describe('postCompliancePolicy (conferência CFM, C2)', () => {
  it('preenche quem edita o post; confirma quem tem compliance.check (o criador não)', () => {
    expect(postCompliancePolicy.fill(criador, mine)).toBe(true);
    expect(postCompliancePolicy.create(criador)).toBe(true);
    expect(postCompliancePolicy.create(criador, mine)).toBe(true);
    expect(postCompliancePolicy.confirm(criador, mine)).toBe(false);
    expect(postCompliancePolicy.update(criador, mine)).toBe(false);
    for (const who of [owner, admin, gestor]) {
      expect(postCompliancePolicy.confirm(who, mine)).toBe(true);
      expect(postCompliancePolicy.update(who, mine)).toBe(true);
    }
    expect(postCompliancePolicy.confirm(gestor, others)).toBe(false);
  });

  it('conferência nunca se apaga (só de inclusão para o papel de runtime)', () => {
    for (const who of [owner, admin, gestor, criador, system]) {
      expect(postCompliancePolicy.delete(who, mine)).toBe(false);
    }
  });

  it('o cliente não vê a conferência', () => {
    for (const who of [clientAdmin, clientViewer, magicLink]) {
      expect(postCompliancePolicy.viewAny(who)).toBe(false);
      expect(postCompliancePolicy.view(who, mine)).toBe(false);
      expect(postCompliancePolicy.fill(who, mine)).toBe(false);
    }
  });
});

describe('imageConsentPolicy (autorizações de imagem, C1)', () => {
  it('vê e gerencia quem tem consents.*: owner, admin e gestor do cliente', () => {
    for (const who of [owner, admin, gestor]) {
      expect(imageConsentPolicy.viewAny(who)).toBe(true);
      expect(imageConsentPolicy.create(who)).toBe(true);
      for (const action of [
        'view',
        'viewFile',
        'update',
        'link',
        'revoke',
        'delete',
        'acknowledgeTakedown',
      ] as const) {
        expect(imageConsentPolicy[action](who, mine), action).toBe(true);
      }
    }
    expect(imageConsentPolicy.view(gestor, others)).toBe(false);
  });

  it('criador, cliente e link mágico: nada (nome de paciente nunca fora de consents.view)', () => {
    for (const who of [criador, clientAdmin, clientViewer, magicLink]) {
      expect(imageConsentPolicy.viewAny(who)).toBe(false);
      expect(imageConsentPolicy.view(who, mine)).toBe(false);
      expect(imageConsentPolicy.viewFile(who, mine)).toBe(false);
      expect(imageConsentPolicy.create(who, mine)).toBe(false);
      expect(imageConsentPolicy.revoke(who, mine)).toBe(false);
    }
  });
});

describe('ações novas em policies existentes', () => {
  it('mediaAssetPolicy.classifyPatient: só a agência com media.upload na área (revisão adversarial)', () => {
    expect(mediaAssetPolicy.classifyPatient(criador, mine)).toBe(true);
    expect(mediaAssetPolicy.classifyPatient(criador, mine, AppModule.Conteudo)).toBe(true);
    // O client_admin tem media.upload e o módulo Conteúdo: sem o isAgency marcaria a mídia.
    expect(mediaAssetPolicy.classifyPatient(clientAdmin, mine, AppModule.Conteudo)).toBe(false);
    expect(mediaAssetPolicy.classifyPatient(clientAdmin, mine)).toBe(false);
    expect(mediaAssetPolicy.classifyPatient(clientViewer, mine, AppModule.Conteudo)).toBe(false);
    expect(mediaAssetPolicy.classifyPatient(criador, others)).toBe(false);
    // Sem o módulo da área de onde vem a marcação, não marca.
    const contentOnly = ctx(RoleName.Criador, [CLIENT], { modules: [AppModule.Conteudo] });
    expect(mediaAssetPolicy.classifyPatient(contentOnly, mine, AppModule.Biblioteca)).toBe(false);
    expect(mediaAssetPolicy.classifyPatient(contentOnly, mine, AppModule.Conteudo)).toBe(true);
  });

  it('mediaAssetPolicy.lowerPatientFlag: exige consents.manage (o criador não baixa)', () => {
    expect(mediaAssetPolicy.lowerPatientFlag(gestor, mine)).toBe(true);
    expect(mediaAssetPolicy.lowerPatientFlag(owner, mine)).toBe(true);
    expect(mediaAssetPolicy.lowerPatientFlag(criador, mine)).toBe(false);
    expect(mediaAssetPolicy.lowerPatientFlag(clientAdmin, mine)).toBe(false);
    expect(mediaAssetPolicy.lowerPatientFlag(gestor, others)).toBe(false);
  });

  it('approvalPolicy.manageRounds: quem pede aprovação no cliente (V-D8)', () => {
    expect(approvalPolicy.manageRounds(gestor, mine)).toBe(true);
    expect(approvalPolicy.manageRounds(admin, mine)).toBe(true);
    expect(approvalPolicy.manageRounds(criador, mine)).toBe(false);
    expect(approvalPolicy.manageRounds(clientAdmin, mine)).toBe(false);
    expect(approvalPolicy.manageRounds(gestor, others)).toBe(false);
  });

  const open: GalleryRecord = {
    clientId: CLIENT,
    status: GalleryStatus.Open,
    containsPatients: false,
  };

  it('galleryPolicy.purgeMedia: galleries.purge (owner e admin); sem galeria, a checagem global', () => {
    expect(galleryPolicy.purgeMedia(owner, open)).toBe(true);
    expect(galleryPolicy.purgeMedia(admin)).toBe(true);
    expect(galleryPolicy.purgeMedia(gestor, open)).toBe(false);
    expect(galleryPolicy.purgeMedia(gestor)).toBe(false);
    expect(galleryPolicy.purgeMedia(criador, open)).toBe(false);
    expect(galleryPolicy.purgeMedia(clientAdmin, open)).toBe(false);
    expect(galleryPolicy.purgeMedia(magicLink, open)).toBe(false);
    const ownerOfOne = ctx(RoleName.Owner, [OTHER]);
    expect(galleryPolicy.purgeMedia(ownerOfOne, open)).toBe(false);
  });

  it('galleryPolicy.extendDeadline: a mesma regra de share', () => {
    for (const who of [owner, admin, gestor, criador, clientAdmin, clientViewer, magicLink]) {
      expect(galleryPolicy.extendDeadline(who, open)).toBe(galleryPolicy.share(who, open));
    }
    expect(galleryPolicy.extendDeadline(gestor, open)).toBe(true);
    expect(galleryPolicy.extendDeadline(clientAdmin, open)).toBe(false);
  });

  it('gallerySubmissionPolicy.billExtras: a mesma regra de deliver; sem galeria, nega', () => {
    const submission: GalleryChild = { gallery: open };
    for (const who of [owner, admin, gestor, criador, clientAdmin, clientViewer, magicLink]) {
      expect(gallerySubmissionPolicy.billExtras(who, submission)).toBe(
        galleryPolicy.deliver(who, open),
      );
    }
    expect('markPaid' in gallerySubmissionPolicy).toBe(false);
    expect(gallerySubmissionPolicy.billExtras(gestor, submission)).toBe(true);
    expect(gallerySubmissionPolicy.billExtras(owner, { gallery: null })).toBe(false);
  });
});
