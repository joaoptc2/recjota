import { describe, expect, it } from 'vitest';
import type { AuthUser } from '@/server/auth/auth-user';
import type { RequestContext } from '@/server/authz/context';
import { clientRestrictedContext, systemContext } from '@/server/authz/context';
import {
  commercialLeadPolicy,
  commercialLinkPolicy,
  commercialSettingsPolicy,
  contractPolicy,
  contractSignerPolicy,
  contractVersionPolicy,
  quotePolicy,
  quoteVersionPolicy,
  serviceCatalogItemPolicy,
} from '@/server/authz/policies';
import type {
  CommercialLeadRecord,
  ContractRecord,
  QuoteRecord,
} from '@/server/authz/policies/records';
import { RoleName, UserType } from '@/shared/enums';
import { contextExtras } from '../../helpers/unit-context';

/**
 * Policies do comercial por papel (ESPEC-FASES-2-4, G.4, matriz A.1 e decisão E.1 I8): owner e
 * admin fazem tudo; o gestor vê e faz orçamentos e contratos dos clientes vinculados, mas não
 * configura, não assina pela agência e não converte contato; o criador não vê o comercial; no
 * portal só o `client_admin` vê (nunca o rascunho), aceita e assina com a própria conta.
 */

const CLIENT = 10;
const OTHER = 20;
const ME = 1;

function user(role: RoleName, overrides: Partial<AuthUser> = {}): AuthUser {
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

const owner = ctx(RoleName.Owner, 'all');
const admin = ctx(RoleName.Admin, 'all');
const gestor = ctx(RoleName.Gestor);
const criador = ctx(RoleName.Criador);
const clientAdmin = ctx(RoleName.ClientAdmin);
const clientViewer = ctx(RoleName.ClientViewer);

function quote(overrides: Partial<QuoteRecord> = {}): QuoteRecord {
  return {
    clientId: CLIENT,
    leadId: null,
    ownerUserId: null,
    leadOwnerUserId: null,
    status: 'sent',
    numberSeq: 113,
    ...overrides,
  };
}

function contract(overrides: Partial<ContractRecord> = {}): ContractRecord {
  return { clientId: CLIENT, status: 'awaiting_signatures', ...overrides };
}

describe('quotePolicy', () => {
  it('agência: owner, admin e gestor (vinculado) veem e fazem; o criador não vê o comercial', () => {
    for (const who of [owner, admin, gestor]) {
      expect(quotePolicy.viewAny(who)).toBe(true);
      expect(quotePolicy.view(who, quote())).toBe(true);
      expect(quotePolicy.create(who)).toBe(true);
      expect(quotePolicy.send(who, quote({ status: 'draft' }))).toBe(true);
    }
    expect(quotePolicy.viewAny(criador)).toBe(false);
    expect(quotePolicy.view(criador, quote())).toBe(false);
    expect(quotePolicy.create(criador)).toBe(false);
  });

  it('o gestor só alcança o orçamento de cliente vinculado (403 por ULID de outro cliente)', () => {
    expect(quotePolicy.view(gestor, quote({ clientId: OTHER }))).toBe(false);
    expect(quotePolicy.update(gestor, quote({ clientId: OTHER }))).toBe(false);
    expect(quotePolicy.view(owner, quote({ clientId: OTHER }))).toBe(true);
  });

  it('orçamento de contato: quem vê todos, o responsável pelo orçamento ou pelo contato', () => {
    const ofLead = quote({ clientId: null, leadId: 5 });
    expect(quotePolicy.view(owner, ofLead)).toBe(true);
    expect(quotePolicy.view(gestor, ofLead)).toBe(false);
    expect(quotePolicy.view(gestor, { ...ofLead, ownerUserId: ME })).toBe(true);
    expect(quotePolicy.update(gestor, { ...ofLead, leadOwnerUserId: ME })).toBe(true);
    expect(quotePolicy.view(clientAdmin, ofLead)).toBe(false);
    expect(quotePolicy.view(gestor, quote({ clientId: null, leadId: null }))).toBe(false);
  });

  it('aceito e cancelado não mudam; só o rascunho sem número se apaga', () => {
    expect(quotePolicy.update(owner, quote({ status: 'accepted' }))).toBe(false);
    expect(quotePolicy.update(owner, quote({ status: 'canceled' }))).toBe(false);
    expect(quotePolicy.update(owner, quote({ status: 'expired' }))).toBe(true);
    expect(quotePolicy.delete(owner, quote({ status: 'draft', numberSeq: null }))).toBe(true);
    expect(quotePolicy.delete(owner, quote({ status: 'draft', numberSeq: 112 }))).toBe(false);
    expect(quotePolicy.delete(owner, quote({ status: 'sent' }))).toBe(false);
  });

  it('nova versão só de enviado, recusado ou vencido; cancelar até aceito, nunca o cancelado', () => {
    expect(quotePolicy.revise(gestor, quote({ status: 'sent' }))).toBe(true);
    expect(quotePolicy.revise(gestor, quote({ status: 'declined' }))).toBe(true);
    expect(quotePolicy.revise(gestor, quote({ status: 'accepted' }))).toBe(false);
    expect(quotePolicy.cancel(gestor, quote({ status: 'accepted' }))).toBe(true);
    expect(quotePolicy.cancel(gestor, quote({ status: 'canceled' }))).toBe(false);
  });

  it('aceite informado (C-D12) só owner e admin', () => {
    expect(quotePolicy.registerReportedAcceptance(owner, quote())).toBe(true);
    expect(quotePolicy.registerReportedAcceptance(admin, quote())).toBe(true);
    expect(quotePolicy.registerReportedAcceptance(gestor, quote())).toBe(false);
  });

  it('portal: o client_admin vê (nunca o rascunho) e aceita o enviado; o client_viewer não vê', () => {
    expect(quotePolicy.viewAny(clientAdmin)).toBe(true);
    expect(quotePolicy.view(clientAdmin, quote())).toBe(true);
    expect(quotePolicy.view(clientAdmin, quote({ status: 'draft' }))).toBe(false);
    expect(quotePolicy.view(clientAdmin, quote({ clientId: OTHER }))).toBe(false);
    expect(quotePolicy.acceptInPortal(clientAdmin, quote())).toBe(true);
    expect(quotePolicy.acceptInPortal(clientAdmin, quote({ status: 'expired' }))).toBe(false);
    expect(quotePolicy.viewTrail(clientAdmin, quote())).toBe(false);
    expect(quotePolicy.update(clientAdmin, quote())).toBe(false);
    expect(quotePolicy.viewAny(clientViewer)).toBe(false);
    expect(quotePolicy.view(clientViewer, quote())).toBe(false);
  });

  it('usuário inativo e contexto restrito do link não alcançam pela policy da agência', () => {
    expect(quotePolicy.view(ctx(RoleName.Owner, 'all', { isActive: false }), quote())).toBe(false);
    expect(quotePolicy.view(clientRestrictedContext(CLIENT), quote())).toBe(false);
    expect(quotePolicy.view(systemContext(), quote())).toBe(true);
  });
});

describe('contractPolicy', () => {
  it('agência vê e mexe no cliente vinculado; nunca se apaga', () => {
    expect(contractPolicy.view(gestor, contract())).toBe(true);
    expect(contractPolicy.view(gestor, contract({ clientId: OTHER }))).toBe(false);
    expect(contractPolicy.update(gestor, contract({ status: 'draft' }))).toBe(true);
    expect(contractPolicy.update(gestor, contract())).toBe(false);
    expect(contractPolicy.delete(owner, contract({ status: 'draft' }))).toBe(false);
    expect(contractPolicy.create(gestor, { clientId: CLIENT })).toBe(true);
    expect(contractPolicy.create(gestor, { clientId: OTHER })).toBe(false);
    expect(contractPolicy.create(criador)).toBe(false);
  });

  it('corrigir só aguardando assinaturas; cancelar antes de assinado', () => {
    expect(contractPolicy.correct(gestor, contract())).toBe(true);
    expect(contractPolicy.correct(gestor, contract({ status: 'signed' }))).toBe(false);
    expect(contractPolicy.cancel(gestor, contract({ status: 'draft' }))).toBe(true);
    expect(contractPolicy.cancel(gestor, contract({ status: 'signed' }))).toBe(false);
  });

  it('assinar pela agência: owner e admin (contracts.sign_for_agency), nunca o gestor', () => {
    expect(contractPolicy.signAsAgency(owner, contract())).toBe(true);
    expect(contractPolicy.signAsAgency(admin, contract())).toBe(true);
    expect(contractPolicy.signAsAgency(gestor, contract())).toBe(false);
    expect(contractPolicy.signAsAgency(owner, contract({ status: 'draft' }))).toBe(false);
  });

  it('portal: o client_admin assina só com o e-mail do signatário; PDF final só assinado', () => {
    const signer = { email: 'P@X.test ' };
    expect(contractPolicy.view(clientAdmin, contract({ status: 'draft' }))).toBe(false);
    expect(contractPolicy.signInPortal(clientAdmin, contract(), signer)).toBe(true);
    expect(contractPolicy.signInPortal(clientAdmin, contract(), { email: 'outro@x.test' })).toBe(
      false,
    );
    expect(contractPolicy.signInPortal(clientViewer, contract(), signer)).toBe(false);
    expect(contractPolicy.downloadFinal(clientAdmin, contract({ status: 'signed' }))).toBe(true);
    expect(contractPolicy.downloadFinal(clientAdmin, contract())).toBe(false);
  });
});

describe('catálogo, contatos e configurações', () => {
  it('catálogo: quem vê o comercial vê; só owner e admin configuram', () => {
    expect(serviceCatalogItemPolicy.view(gestor, {})).toBe(true);
    expect(serviceCatalogItemPolicy.create(gestor)).toBe(false);
    expect(serviceCatalogItemPolicy.create(admin)).toBe(true);
    expect(serviceCatalogItemPolicy.viewAny(criador)).toBe(false);
    expect(serviceCatalogItemPolicy.viewAny(clientAdmin)).toBe(false);
  });

  it('configurações: o gestor lê, só owner e admin salvam; nunca se cria nem apaga por aqui', () => {
    expect(commercialSettingsPolicy.view(gestor, {})).toBe(true);
    expect(commercialSettingsPolicy.update(gestor, {})).toBe(false);
    expect(commercialSettingsPolicy.update(owner, {})).toBe(true);
    expect(commercialSettingsPolicy.create(owner)).toBe(false);
    expect(commercialSettingsPolicy.delete(owner, {})).toBe(false);
  });

  it('contato: responsável ou criador; excluir só owner/admin e sem conversão; converter exige clients.create', () => {
    const lead: CommercialLeadRecord = { ownerUserId: 99, createdBy: 98, status: 'open' };
    expect(commercialLeadPolicy.view(gestor, lead)).toBe(false);
    expect(commercialLeadPolicy.view(gestor, { ...lead, createdBy: ME })).toBe(true);
    expect(commercialLeadPolicy.view(owner, lead)).toBe(true);
    expect(commercialLeadPolicy.delete(gestor, { ...lead, ownerUserId: ME })).toBe(false);
    expect(commercialLeadPolicy.delete(admin, lead)).toBe(true);
    expect(commercialLeadPolicy.delete(admin, { ...lead, status: 'converted' })).toBe(false);
    expect(commercialLeadPolicy.convert(owner, lead)).toBe(true);
    expect(commercialLeadPolicy.convert(gestor, { ...lead, ownerUserId: ME })).toBe(false);
    expect(commercialLeadPolicy.viewAny(criador)).toBe(false);
  });
});

describe('policies filhas delegam ao pai e, sem pai, negam', () => {
  it('versão do orçamento: o cliente vê enviada e substituída, nunca rascunho nem descartada', () => {
    expect(quoteVersionPolicy.view(clientAdmin, { quote: quote(), status: 'sent' })).toBe(true);
    expect(quoteVersionPolicy.view(clientAdmin, { quote: quote(), status: 'draft' })).toBe(false);
    expect(quoteVersionPolicy.view(clientAdmin, { quote: quote(), status: 'discarded' })).toBe(
      false,
    );
    expect(quoteVersionPolicy.view(gestor, { quote: quote(), status: 'draft' })).toBe(true);
    expect(quoteVersionPolicy.update(gestor, { quote: quote(), status: 'sent' })).toBe(false);
    expect(quoteVersionPolicy.update(gestor, { quote: quote(), status: 'draft' })).toBe(true);
    expect(quoteVersionPolicy.view(owner, { quote: null, status: 'sent' })).toBe(false);
  });

  it('versão do contrato e signatário', () => {
    expect(contractVersionPolicy.view(clientAdmin, { contract: contract(), status: 'draft' })).toBe(
      false,
    );
    expect(contractVersionPolicy.view(clientAdmin, { contract: contract(), status: 'sent' })).toBe(
      true,
    );
    expect(contractVersionPolicy.view(owner, { contract: null, status: 'sent' })).toBe(false);
    const signer = { contract: contract(), party: 'contratante' as const, email: 'p@x.test' };
    expect(contractSignerPolicy.update(gestor, signer)).toBe(true);
    expect(
      contractSignerPolicy.update(gestor, { ...signer, contract: contract({ status: 'signed' }) }),
    ).toBe(false);
    expect(contractSignerPolicy.signInPortal(clientAdmin, signer)).toBe(true);
    expect(contractSignerPolicy.view(owner, { ...signer, contract: null })).toBe(false);
  });

  it('link: só a agência vê e revoga; o cliente nunca vê os links', () => {
    expect(commercialLinkPolicy.view(gestor, { quote: quote(), contract: null })).toBe(true);
    expect(commercialLinkPolicy.revoke(gestor, { quote: quote(), contract: null })).toBe(true);
    expect(commercialLinkPolicy.revoke(gestor, { quote: null, contract: contract() })).toBe(true);
    expect(commercialLinkPolicy.view(clientAdmin, { quote: quote(), contract: null })).toBe(false);
    expect(commercialLinkPolicy.viewAny(clientAdmin)).toBe(false);
    expect(commercialLinkPolicy.view(owner, { quote: null, contract: null })).toBe(false);
  });
});
