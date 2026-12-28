import { describe, expect, it } from 'vitest';
import type { AuthUser } from '@/server/auth/auth-user';
import type { RequestContext } from '@/server/authz/context';
import { clientRestrictedContext, systemContext } from '@/server/authz/context';
import {
  financeAccountPolicy,
  financeCategoryPolicy,
  financeChargeLinkPolicy,
  financeClientProfilePolicy,
  financeCollectionEventPolicy,
  financeEntryPolicy,
  financeFilePolicy,
  financeInvoicePolicy,
  financePaymentPolicy,
  financeRecurrencePolicy,
  settingPolicy,
} from '@/server/authz/policies';
import {
  agencyCollectsFinanceEntry,
  agencyManagesFinanceEntry,
} from '@/server/authz/policies/finance-entry';
import type {
  FinanceEntryRecord,
  FinanceFileRecord,
  FinanceInvoiceRecord,
  FinancePaymentRecord,
  FinanceRecurrenceRecord,
} from '@/server/authz/policies/records';
import { RoleName, UserType } from '@/shared/enums';
import { contextExtras } from '../../helpers/unit-context';

/**
 * Policies do financeiro por papel (ESPEC-FASES-2-4, H.4, matriz A.1 e decisão E.1 I8): owner e
 * admin veem e fazem tudo; o gestor só vê e cobra o a receber dos clientes vinculados (sem caixa,
 * a pagar, contas, notas nem recebimento); o criador não vê; no portal só o `client_admin` vê o a
 * receber marcado "Mostrar ao cliente no portal" e as notas visíveis; a chave Pix, a alíquota e a
 * régua são do owner (`billing.manage`).
 */

const CLIENT = 10;
const OTHER = 20;
const ME = 1;

function user(role: RoleName): AuthUser {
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
  };
}

function ctx(role: RoleName, clientIds: readonly number[] | 'all' = [CLIENT]): RequestContext {
  const u = user(role);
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
const magicLink = clientRestrictedContext(CLIENT);

function receivable(overrides: Partial<FinanceEntryRecord> = {}): FinanceEntryRecord {
  return {
    direction: 'receivable',
    clientId: CLIENT,
    status: 'open',
    clientVisible: true,
    anonymizedAt: null,
    ...overrides,
  };
}

function payable(overrides: Partial<FinanceEntryRecord> = {}): FinanceEntryRecord {
  return {
    direction: 'payable',
    clientId: null,
    status: 'open',
    clientVisible: false,
    anonymizedAt: null,
    ...overrides,
  };
}

function invoice(overrides: Partial<FinanceInvoiceRecord> = {}): FinanceInvoiceRecord {
  return { clientId: CLIENT, status: 'issued', visibleToClient: true, ...overrides };
}

function recurrence(overrides: Partial<FinanceRecurrenceRecord> = {}): FinanceRecurrenceRecord {
  return { clientId: CLIENT, status: 'active', ...overrides };
}

describe('financeEntryPolicy: a receber', () => {
  it('owner e admin veem, editam, cancelam, recebem, mexem na nota e cobram', () => {
    for (const who of [owner, admin]) {
      const entry = receivable({ clientId: OTHER });
      expect(financeEntryPolicy.viewAny(who)).toBe(true);
      expect(financeEntryPolicy.viewAnyReceivables(who)).toBe(true);
      expect(financeEntryPolicy.viewAnyPayables(who)).toBe(true);
      expect(financeEntryPolicy.view(who, entry)).toBe(true);
      expect(financeEntryPolicy.create(who)).toBe(true);
      expect(financeEntryPolicy.create(who, { direction: 'receivable', clientId: OTHER })).toBe(
        true,
      );
      expect(financeEntryPolicy.update(who, entry)).toBe(true);
      expect(financeEntryPolicy.cancel(who, entry)).toBe(true);
      expect(financeEntryPolicy.registerPayment(who, entry)).toBe(true);
      expect(financeEntryPolicy.manageInvoice(who, entry)).toBe(true);
      expect(financeEntryPolicy.collect(who, entry)).toBe(true);
      expect(financeEntryPolicy.recordContact(who, entry)).toBe(true);
      expect(financeEntryPolicy.viewHistory(who, entry)).toBe(true);
      expect(financeEntryPolicy.payInPortal(who, entry)).toBe(false);
    }
  });

  it('o gestor vê e cobra o a receber do vinculado, mas não cria, edita, cancela nem recebe', () => {
    const entry = receivable();
    expect(financeEntryPolicy.viewAny(gestor)).toBe(true);
    expect(financeEntryPolicy.viewAnyReceivables(gestor)).toBe(true);
    expect(financeEntryPolicy.viewAnyPayables(gestor)).toBe(false);
    expect(financeEntryPolicy.view(gestor, entry)).toBe(true);
    expect(financeEntryPolicy.collect(gestor, entry)).toBe(true);
    expect(financeEntryPolicy.recordContact(gestor, entry)).toBe(true);
    expect(financeEntryPolicy.viewHistory(gestor, entry)).toBe(true);
    expect(financeEntryPolicy.create(gestor)).toBe(false);
    expect(financeEntryPolicy.create(gestor, { direction: 'receivable', clientId: CLIENT })).toBe(
      false,
    );
    expect(financeEntryPolicy.update(gestor, entry)).toBe(false);
    expect(financeEntryPolicy.cancel(gestor, entry)).toBe(false);
    expect(financeEntryPolicy.reopen(gestor, receivable({ status: 'canceled' }))).toBe(false);
    expect(financeEntryPolicy.registerPayment(gestor, entry)).toBe(false);
    expect(financeEntryPolicy.manageInvoice(gestor, entry)).toBe(false);
  });

  it('o gestor não alcança o a receber de cliente não vinculado (403 por ULID)', () => {
    const entry = receivable({ clientId: OTHER });
    expect(financeEntryPolicy.view(gestor, entry)).toBe(false);
    expect(financeEntryPolicy.collect(gestor, entry)).toBe(false);
    expect(financeEntryPolicy.recordContact(gestor, entry)).toBe(false);
    expect(financeEntryPolicy.viewHistory(gestor, entry)).toBe(false);
  });

  it('o criador não vê o financeiro', () => {
    const entry = receivable();
    expect(financeEntryPolicy.viewAny(criador)).toBe(false);
    expect(financeEntryPolicy.viewAnyReceivables(criador)).toBe(false);
    expect(financeEntryPolicy.view(criador, entry)).toBe(false);
    expect(financeEntryPolicy.collect(criador, entry)).toBe(false);
    expect(financeEntryPolicy.create(criador)).toBe(false);
  });

  it('a situação decide: cancelar só o em aberto, reabrir só o cancelado, receber e cobrar só o em aberto', () => {
    const paid = receivable({ status: 'paid' });
    const canceled = receivable({ status: 'canceled' });
    expect(financeEntryPolicy.cancel(owner, paid)).toBe(false);
    expect(financeEntryPolicy.cancel(owner, canceled)).toBe(false);
    expect(financeEntryPolicy.reopen(owner, canceled)).toBe(true);
    expect(financeEntryPolicy.reopen(owner, receivable())).toBe(false);
    expect(financeEntryPolicy.reopen(owner, paid)).toBe(false);
    expect(financeEntryPolicy.update(owner, paid)).toBe(true);
    expect(financeEntryPolicy.update(owner, canceled)).toBe(false);
    expect(financeEntryPolicy.registerPayment(owner, paid)).toBe(false);
    expect(financeEntryPolicy.registerPayment(owner, canceled)).toBe(false);
    expect(financeEntryPolicy.collect(owner, paid)).toBe(false);
    expect(financeEntryPolicy.collect(gestor, canceled)).toBe(false);
    expect(financeEntryPolicy.recordContact(gestor, paid)).toBe(true);
  });

  it('nunca se apaga pela tela (nem pelo sistema): sai cancelado; a exclusão é a da LGPD', () => {
    for (const who of [owner, admin, systemContext()]) {
      expect(financeEntryPolicy.delete(who, receivable())).toBe(false);
      expect(financeEntryPolicy.delete(who, payable())).toBe(false);
    }
  });

  it('o anonimizado pela LGPD (sem cliente) só quem vê o financeiro inteiro vê, e nada muda nele', () => {
    const anonymized = receivable({ clientId: null, anonymizedAt: new Date('2027-01-01') });
    expect(financeEntryPolicy.view(owner, anonymized)).toBe(true);
    expect(financeEntryPolicy.view(admin, anonymized)).toBe(true);
    expect(financeEntryPolicy.view(gestor, anonymized)).toBe(false);
    expect(financeEntryPolicy.view(clientAdmin, anonymized)).toBe(false);
    for (const action of [
      'update',
      'cancel',
      'registerPayment',
      'manageInvoice',
      'collect',
      'recordContact',
    ] as const) {
      expect(financeEntryPolicy[action](owner, anonymized), action).toBe(false);
    }
    expect(financeEntryPolicy.reopen(owner, { ...anonymized, status: 'canceled' })).toBe(false);
  });

  it('anonimizado não muda por ninguém, nem pela rotina (sistema alcança tudo) nem com o cliente ainda gravado (F415-03, mutação M29)', () => {
    const system = systemContext();
    const erased = receivable({ clientId: null, anonymizedAt: new Date('2027-01-01') });
    // No meio da exclusão o título já tem `anonymized_at` com o cliente ainda gravado: a checagem do
    // anonimizado é a única que segura a edição (o alcance do cliente passaria).
    const midErase = receivable({ anonymizedAt: new Date('2027-01-01') });
    for (const [who, entry] of [
      [system, erased],
      [system, midErase],
      [owner, midErase],
      [admin, midErase],
    ] as const) {
      expect(agencyManagesFinanceEntry(who, entry)).toBe(false);
      expect(agencyCollectsFinanceEntry(who, entry)).toBe(false);
      for (const action of ['update', 'cancel', 'registerPayment', 'manageInvoice'] as const) {
        expect(financeEntryPolicy[action](who, entry), action).toBe(false);
      }
      expect(financeEntryPolicy.reopen(who, { ...entry, status: 'canceled' })).toBe(false);
      const file = { entry, invoice: null, visibleToClient: false } satisfies FinanceFileRecord;
      expect(financeFilePolicy.update(who, file)).toBe(false);
      expect(financeFilePolicy.delete(who, file)).toBe(false);
    }
    // O mesmo título sem a marca: a rotina e o owner mexem (a checagem é a do anonimizado).
    expect(agencyManagesFinanceEntry(system, receivable())).toBe(true);
    expect(agencyManagesFinanceEntry(owner, receivable())).toBe(true);
  });

  it('criar o a receber exige o cliente informado e alcançado', () => {
    expect(financeEntryPolicy.create(owner, { direction: 'receivable', clientId: null })).toBe(
      false,
    );
    const restrictedAdmin = ctx(RoleName.Admin, [CLIENT]);
    expect(
      financeEntryPolicy.create(restrictedAdmin, { direction: 'receivable', clientId: CLIENT }),
    ).toBe(true);
  });
});

describe('financeEntryPolicy: a pagar', () => {
  it('é da agência: owner e admin veem e fazem; o gestor e o criador não veem', () => {
    const entry = payable();
    const linked = payable({ clientId: CLIENT });
    for (const who of [owner, admin]) {
      expect(financeEntryPolicy.view(who, entry)).toBe(true);
      expect(financeEntryPolicy.view(who, linked)).toBe(true);
      expect(financeEntryPolicy.create(who, { direction: 'payable', clientId: null })).toBe(true);
      expect(financeEntryPolicy.update(who, entry)).toBe(true);
      expect(financeEntryPolicy.registerPayment(who, entry)).toBe(true);
      expect(financeEntryPolicy.cancel(who, entry)).toBe(true);
    }
    for (const who of [gestor, criador]) {
      expect(financeEntryPolicy.view(who, entry)).toBe(false);
      expect(financeEntryPolicy.view(who, linked)).toBe(false);
      expect(financeEntryPolicy.create(who, { direction: 'payable', clientId: null })).toBe(false);
    }
  });

  it('a pagar não tem nota nem cobrança, e o portal nunca o vê', () => {
    const linked = payable({ clientId: CLIENT, clientVisible: true });
    expect(financeEntryPolicy.manageInvoice(owner, linked)).toBe(false);
    expect(financeEntryPolicy.collect(owner, linked)).toBe(false);
    expect(financeEntryPolicy.recordContact(owner, linked)).toBe(false);
    expect(financeEntryPolicy.view(clientAdmin, linked)).toBe(false);
    expect(financeEntryPolicy.payInPortal(clientAdmin, linked)).toBe(false);
  });
});

describe('financeEntryPolicy: portal', () => {
  it('o client_admin vê o a receber visível do próprio cliente e paga o em aberto', () => {
    const entry = receivable();
    expect(financeEntryPolicy.viewAny(clientAdmin)).toBe(true);
    expect(financeEntryPolicy.viewAnyReceivables(clientAdmin)).toBe(false);
    expect(financeEntryPolicy.view(clientAdmin, entry)).toBe(true);
    expect(financeEntryPolicy.payInPortal(clientAdmin, entry)).toBe(true);
    expect(financeEntryPolicy.view(clientAdmin, receivable({ status: 'paid' }))).toBe(true);
    expect(financeEntryPolicy.payInPortal(clientAdmin, receivable({ status: 'paid' }))).toBe(false);
  });

  it('nunca o oculto, o cancelado, o de outro cliente, o histórico nem as ações da agência', () => {
    expect(financeEntryPolicy.view(clientAdmin, receivable({ clientVisible: false }))).toBe(false);
    expect(financeEntryPolicy.view(clientAdmin, receivable({ status: 'canceled' }))).toBe(false);
    expect(financeEntryPolicy.view(clientAdmin, receivable({ clientId: OTHER }))).toBe(false);
    const entry = receivable();
    expect(financeEntryPolicy.viewHistory(clientAdmin, entry)).toBe(false);
    expect(financeEntryPolicy.update(clientAdmin, entry)).toBe(false);
    expect(financeEntryPolicy.collect(clientAdmin, entry)).toBe(false);
    expect(financeEntryPolicy.registerPayment(clientAdmin, entry)).toBe(false);
    expect(financeEntryPolicy.create(clientAdmin)).toBe(false);
  });

  it('o client_viewer e o link mágico não veem pagamentos', () => {
    for (const who of [clientViewer, magicLink]) {
      expect(financeEntryPolicy.viewAny(who)).toBe(false);
      expect(financeEntryPolicy.view(who, receivable())).toBe(false);
      expect(financeEntryPolicy.payInPortal(who, receivable())).toBe(false);
    }
  });
});

describe('financeAccountPolicy e financeCategoryPolicy', () => {
  it('contas e categorias: owner e admin; o gestor, o criador e o cliente não veem', () => {
    for (const who of [owner, admin]) {
      expect(financeAccountPolicy.viewAny(who)).toBe(true);
      expect(financeAccountPolicy.view(who, {})).toBe(true);
      expect(financeAccountPolicy.create(who)).toBe(true);
      expect(financeAccountPolicy.update(who, {})).toBe(true);
      expect(financeAccountPolicy.archive(who, {})).toBe(true);
      expect(financeCategoryPolicy.viewAny(who)).toBe(true);
      expect(financeCategoryPolicy.create(who)).toBe(true);
    }
    for (const who of [gestor, criador, clientAdmin, clientViewer, magicLink]) {
      expect(financeAccountPolicy.viewAny(who)).toBe(false);
      expect(financeAccountPolicy.view(who, {})).toBe(false);
      expect(financeAccountPolicy.create(who)).toBe(false);
      expect(financeCategoryPolicy.viewAny(who)).toBe(false);
      expect(financeCategoryPolicy.view(who, { systemKey: null })).toBe(false);
    }
  });

  it('a categoria de sistema renomeia mas não arquiva; a criada pela agência arquiva', () => {
    const system = { systemKey: 'producao_foto' };
    const custom = { systemKey: null };
    expect(financeCategoryPolicy.update(owner, system)).toBe(true);
    expect(financeCategoryPolicy.archive(owner, system)).toBe(false);
    expect(financeCategoryPolicy.delete(owner, system)).toBe(false);
    expect(financeCategoryPolicy.archive(admin, custom)).toBe(true);
    expect(financeCategoryPolicy.delete(admin, custom)).toBe(true);
    expect(financeCategoryPolicy.archive(gestor, custom)).toBe(false);
  });
});

describe('financeClientProfilePolicy e financeRecurrencePolicy', () => {
  it('perfil de cobrança: o gestor vê e edita o do vinculado; só owner e admin removem', () => {
    const profile = { clientId: CLIENT };
    expect(financeClientProfilePolicy.viewAny(gestor)).toBe(true);
    expect(financeClientProfilePolicy.view(gestor, profile)).toBe(true);
    expect(financeClientProfilePolicy.update(gestor, profile)).toBe(true);
    expect(financeClientProfilePolicy.create(gestor, profile)).toBe(true);
    expect(financeClientProfilePolicy.delete(gestor, profile)).toBe(false);
    expect(financeClientProfilePolicy.view(gestor, { clientId: OTHER })).toBe(false);
    expect(financeClientProfilePolicy.create(gestor, { clientId: OTHER })).toBe(false);
    expect(financeClientProfilePolicy.delete(owner, profile)).toBe(true);
    for (const who of [criador, clientAdmin, clientViewer]) {
      expect(financeClientProfilePolicy.viewAny(who)).toBe(false);
      expect(financeClientProfilePolicy.view(who, profile)).toBe(false);
    }
  });

  it('fee mensal: o gestor vê o do vinculado mas não cria, reajusta, pausa nem encerra', () => {
    const fee = recurrence();
    expect(financeRecurrencePolicy.viewAny(gestor)).toBe(true);
    expect(financeRecurrencePolicy.view(gestor, fee)).toBe(true);
    expect(financeRecurrencePolicy.view(gestor, recurrence({ clientId: OTHER }))).toBe(false);
    expect(financeRecurrencePolicy.create(gestor)).toBe(false);
    expect(financeRecurrencePolicy.create(gestor, { clientId: CLIENT })).toBe(false);
    for (const action of ['update', 'adjust', 'pause', 'end', 'delete'] as const) {
      expect(financeRecurrencePolicy[action](gestor, fee), action).toBe(false);
    }
    expect(financeRecurrencePolicy.view(clientAdmin, fee)).toBe(false);
    expect(financeRecurrencePolicy.view(criador, fee)).toBe(false);
  });

  it('fee mensal: pausar o ativo, retomar o pausado, encerrar os dois; o encerrado não muda', () => {
    const active = recurrence();
    const paused = recurrence({ status: 'paused' });
    const ended = recurrence({ status: 'ended' });
    expect(financeRecurrencePolicy.create(owner, { clientId: OTHER })).toBe(true);
    expect(financeRecurrencePolicy.pause(owner, active)).toBe(true);
    expect(financeRecurrencePolicy.pause(owner, paused)).toBe(false);
    expect(financeRecurrencePolicy.resume(owner, paused)).toBe(true);
    expect(financeRecurrencePolicy.resume(owner, active)).toBe(false);
    expect(financeRecurrencePolicy.end(admin, active)).toBe(true);
    expect(financeRecurrencePolicy.end(admin, paused)).toBe(true);
    for (const action of ['update', 'adjust', 'pause', 'resume', 'end'] as const) {
      expect(financeRecurrencePolicy[action](owner, ended), action).toBe(false);
    }
    expect(financeRecurrencePolicy.adjust(owner, paused)).toBe(true);
  });
});

describe('financePaymentPolicy', () => {
  const payment = (overrides: Partial<FinancePaymentRecord> = {}): FinancePaymentRecord => ({
    entry: receivable({ status: 'paid' }),
    voidedAt: null,
    ...overrides,
  });

  it('vê quem vê o título; sem título carregado, nega', () => {
    expect(financePaymentPolicy.view(owner, payment())).toBe(true);
    expect(financePaymentPolicy.view(gestor, payment())).toBe(true);
    expect(financePaymentPolicy.view(clientAdmin, payment())).toBe(true);
    expect(financePaymentPolicy.view(criador, payment())).toBe(false);
    expect(financePaymentPolicy.view(owner, payment({ entry: null }))).toBe(false);
    expect(financePaymentPolicy.view(gestor, payment({ entry: payable({ status: 'paid' }) }))).toBe(
      false,
    );
  });

  it('registrar: owner e admin no título em aberto; nunca edita nem apaga', () => {
    expect(financePaymentPolicy.create(owner)).toBe(true);
    expect(financePaymentPolicy.create(gestor)).toBe(false);
    expect(financePaymentPolicy.create(admin, receivable())).toBe(true);
    expect(financePaymentPolicy.create(admin, receivable({ status: 'paid' }))).toBe(false);
    expect(financePaymentPolicy.create(gestor, receivable())).toBe(false);
    for (const who of [owner, admin, systemContext()]) {
      expect(financePaymentPolicy.update(who, payment())).toBe(false);
      expect(financePaymentPolicy.delete(who, payment())).toBe(false);
    }
  });

  it('estornar: owner e admin, uma vez; o gestor e o cliente não estornam', () => {
    expect(financePaymentPolicy.voidPayment(owner, payment())).toBe(true);
    expect(financePaymentPolicy.voidPayment(admin, payment())).toBe(true);
    expect(financePaymentPolicy.voidPayment(owner, payment({ voidedAt: new Date() }))).toBe(false);
    expect(financePaymentPolicy.voidPayment(owner, payment({ entry: null }))).toBe(false);
    expect(financePaymentPolicy.voidPayment(gestor, payment())).toBe(false);
    expect(financePaymentPolicy.voidPayment(clientAdmin, payment())).toBe(false);
    const anonymized = receivable({ clientId: null, anonymizedAt: new Date(), status: 'paid' });
    expect(financePaymentPolicy.voidPayment(owner, payment({ entry: anonymized }))).toBe(false);
  });
});

describe('financeInvoicePolicy', () => {
  it('agência: owner e admin veem, registram e cancelam a emitida; o gestor não vê notas', () => {
    for (const who of [owner, admin]) {
      expect(financeInvoicePolicy.viewAny(who)).toBe(true);
      expect(financeInvoicePolicy.view(who, invoice({ visibleToClient: false }))).toBe(true);
      expect(financeInvoicePolicy.create(who)).toBe(true);
      expect(financeInvoicePolicy.update(who, invoice())).toBe(true);
      expect(financeInvoicePolicy.cancel(who, invoice())).toBe(true);
      expect(financeInvoicePolicy.cancel(who, invoice({ status: 'canceled' }))).toBe(false);
      expect(financeInvoicePolicy.update(who, invoice({ status: 'canceled' }))).toBe(false);
      expect(financeInvoicePolicy.delete(who, invoice())).toBe(false);
    }
    for (const who of [gestor, criador]) {
      expect(financeInvoicePolicy.viewAny(who)).toBe(false);
      expect(financeInvoicePolicy.view(who, invoice())).toBe(false);
      expect(financeInvoicePolicy.create(who)).toBe(false);
    }
  });

  it('portal: o client_admin vê a emitida e visível do próprio cliente; nada mais', () => {
    expect(financeInvoicePolicy.viewAny(clientAdmin)).toBe(true);
    expect(financeInvoicePolicy.view(clientAdmin, invoice())).toBe(true);
    expect(financeInvoicePolicy.view(clientAdmin, invoice({ visibleToClient: false }))).toBe(false);
    expect(financeInvoicePolicy.view(clientAdmin, invoice({ status: 'canceled' }))).toBe(false);
    expect(financeInvoicePolicy.view(clientAdmin, invoice({ clientId: OTHER }))).toBe(false);
    expect(financeInvoicePolicy.view(clientAdmin, invoice({ clientId: null }))).toBe(false);
    expect(financeInvoicePolicy.cancel(clientAdmin, invoice())).toBe(false);
    expect(financeInvoicePolicy.viewAny(clientViewer)).toBe(false);
    expect(financeInvoicePolicy.view(clientViewer, invoice())).toBe(false);
  });
});

describe('financeFilePolicy', () => {
  const ofEntry = (overrides: Partial<FinanceFileRecord> = {}): FinanceFileRecord => ({
    entry: receivable(),
    invoice: null,
    visibleToClient: false,
    ...overrides,
  });
  const ofInvoice = (overrides: Partial<FinanceFileRecord> = {}): FinanceFileRecord => ({
    entry: null,
    invoice: invoice(),
    visibleToClient: true,
    ...overrides,
  });

  it('a agência vê o arquivo de quem ela vê, marcado para o cliente ou não', () => {
    expect(financeFilePolicy.view(owner, ofEntry())).toBe(true);
    expect(financeFilePolicy.view(gestor, ofEntry())).toBe(true);
    expect(
      financeFilePolicy.view(gestor, ofEntry({ entry: receivable({ clientId: OTHER }) })),
    ).toBe(false);
    expect(financeFilePolicy.view(gestor, ofInvoice())).toBe(false);
    expect(financeFilePolicy.view(admin, ofInvoice({ visibleToClient: false }))).toBe(true);
    expect(financeFilePolicy.view(criador, ofEntry())).toBe(false);
  });

  it('o cliente só vê o arquivo marcado e de dono que ele vê', () => {
    expect(financeFilePolicy.view(clientAdmin, ofEntry())).toBe(false);
    expect(financeFilePolicy.view(clientAdmin, ofEntry({ visibleToClient: true }))).toBe(true);
    expect(
      financeFilePolicy.view(
        clientAdmin,
        ofEntry({ visibleToClient: true, entry: receivable({ clientVisible: false }) }),
      ),
    ).toBe(false);
    expect(financeFilePolicy.view(clientAdmin, ofInvoice())).toBe(true);
    expect(
      financeFilePolicy.view(clientAdmin, ofInvoice({ invoice: invoice({ status: 'canceled' }) })),
    ).toBe(false);
    expect(financeFilePolicy.view(clientViewer, ofInvoice())).toBe(false);
  });

  it('enviar, mudar o que o cliente vê e remover: owner e admin; sem dono, nega', () => {
    for (const who of [owner, admin]) {
      expect(financeFilePolicy.create(who)).toBe(true);
      expect(financeFilePolicy.update(who, ofEntry())).toBe(true);
      expect(financeFilePolicy.delete(who, ofInvoice())).toBe(true);
      expect(financeFilePolicy.view(who, ofEntry({ entry: null }))).toBe(false);
      expect(financeFilePolicy.delete(who, ofEntry({ entry: null }))).toBe(false);
    }
    for (const who of [gestor, clientAdmin]) {
      expect(financeFilePolicy.create(who)).toBe(false);
      expect(financeFilePolicy.update(who, ofEntry({ visibleToClient: true }))).toBe(false);
      expect(financeFilePolicy.delete(who, ofInvoice())).toBe(false);
    }
    const anonymized = receivable({ clientId: null, anonymizedAt: new Date() });
    expect(financeFilePolicy.delete(owner, ofEntry({ entry: anonymized }))).toBe(false);
  });
});

describe('financeChargeLinkPolicy e financeCollectionEventPolicy', () => {
  it('link de pagamento: quem cobra o cliente vê, emite no título em aberto e revoga; nunca apaga', () => {
    const link = { clientId: CLIENT };
    for (const who of [owner, gestor]) {
      expect(financeChargeLinkPolicy.viewAny(who)).toBe(true);
      expect(financeChargeLinkPolicy.view(who, link)).toBe(true);
      expect(financeChargeLinkPolicy.revoke(who, link)).toBe(true);
      expect(financeChargeLinkPolicy.create(who, receivable())).toBe(true);
      expect(financeChargeLinkPolicy.create(who, receivable({ status: 'paid' }))).toBe(false);
      expect(financeChargeLinkPolicy.delete(who, link)).toBe(false);
    }
    expect(financeChargeLinkPolicy.create(owner, payable())).toBe(false);
    expect(financeChargeLinkPolicy.view(gestor, { clientId: OTHER })).toBe(false);
    expect(financeChargeLinkPolicy.revoke(gestor, { clientId: OTHER })).toBe(false);
    for (const who of [criador, clientAdmin, clientViewer, magicLink]) {
      expect(financeChargeLinkPolicy.viewAny(who)).toBe(false);
      expect(financeChargeLinkPolicy.view(who, link)).toBe(false);
      expect(financeChargeLinkPolicy.create(who, receivable())).toBe(false);
    }
  });

  it('histórico de cobrança: quem cobra vê e registra contato; nunca edita nem apaga', () => {
    const event = { clientId: CLIENT };
    for (const who of [admin, gestor]) {
      expect(financeCollectionEventPolicy.viewAny(who)).toBe(true);
      expect(financeCollectionEventPolicy.view(who, event)).toBe(true);
      expect(financeCollectionEventPolicy.create(who)).toBe(true);
      expect(financeCollectionEventPolicy.create(who, receivable({ status: 'paid' }))).toBe(true);
      expect(financeCollectionEventPolicy.update(who, event)).toBe(false);
      expect(financeCollectionEventPolicy.delete(who, event)).toBe(false);
    }
    expect(financeCollectionEventPolicy.view(gestor, { clientId: OTHER })).toBe(false);
    expect(financeCollectionEventPolicy.create(gestor, receivable({ clientId: OTHER }))).toBe(
      false,
    );
    expect(financeCollectionEventPolicy.create(owner, payable())).toBe(false);
    for (const who of [criador, clientAdmin, clientViewer]) {
      expect(financeCollectionEventPolicy.viewAny(who)).toBe(false);
      expect(financeCollectionEventPolicy.view(who, event)).toBe(false);
    }
  });
});

describe('settingPolicy.manageFinance', () => {
  it('chave Pix, alíquota e régua: só o owner (billing.manage do Laravel)', () => {
    expect(settingPolicy.manageFinance(owner)).toBe(true);
    for (const who of [admin, gestor, criador, clientAdmin, clientViewer, magicLink]) {
      expect(settingPolicy.manageFinance(who)).toBe(false);
    }
    expect(settingPolicy.manageFinance(systemContext())).toBe(true);
  });
});
