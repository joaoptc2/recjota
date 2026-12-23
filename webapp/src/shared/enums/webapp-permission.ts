import { defineEnum, frozenList } from './define';
import { RoleName } from './role-name';

/**
 * Permissões que só o webapp tem (ESPEC-FASES-2-4, A.1). O catálogo do Laravel
 * (`./permission.ts`) continua idêntico ao PHP — o `permission.test.ts` compara item a item —,
 * então as áreas novas (galerias na Fase 2; comercial e financeiro depois) ganham um catálogo
 * próprio, com matriz por papel no mesmo formato. Os valores nunca coincidem com os do
 * `Permission` (o teste confere), e o tipo `AnyPermission` de `src/server/authz/permissions.ts`
 * junta os dois para as policies.
 *
 * As Fases 3 e 4 só acrescentam entradas (e as linhas da matriz): a Fase 3 trouxe as do comercial e a
 * Fase 4, as do financeiro (`FINANCE_MATRIX`).
 */
const base = defineEnum(
  'WebappPermission',
  {
    GalleriesView: 'galleries.view',
    GalleriesManage: 'galleries.manage',
    GalleriesShare: 'galleries.share',
    GalleriesDeliver: 'galleries.deliver',
    // Fase 3 (comercial; G.4): orçamentos, contratos, contatos e catálogo.
    CommercialView: 'commercial.view',
    CommercialManage: 'commercial.manage',
    CommercialConfigure: 'commercial.configure',
    ContractsSignForAgency: 'contracts.sign_for_agency',
    CommercialPortal: 'commercial.portal',
    // Fase 4 (financeiro; H.4), em bloco próprio.
    FinanceView: 'finance.view',
    FinanceManage: 'finance.manage',
    FinanceReceivables: 'finance.receivables',
    FinancePortal: 'finance.portal',
  },
  {
    'galleries.view': 'Ver galerias',
    'galleries.manage': "Montar galerias (fotos, marca d'água, editadas)",
    'galleries.share': 'Publicar galerias e cuidar de links, pessoas e PIN',
    'galleries.deliver': 'Liberar downloads e marcar extras como pagas',
    'commercial.view': 'Ver orçamentos, contratos, contatos e catálogo',
    'commercial.manage': 'Fazer e enviar orçamentos e contratos; cuidar de contatos e links',
    'commercial.configure': 'Configurar dados da contratada, condições padrão e catálogo',
    'contracts.sign_for_agency': 'Assinar contratos pela agência',
    'commercial.portal': 'Ver, aceitar e assinar orçamentos e contratos no portal',
    'finance.view': 'Ver o financeiro da agência (resumo, a pagar, contas, fluxo, margem e notas)',
    'finance.manage':
      'Lançar títulos, registrar recebimentos e notas, cuidar de fees, contas e categorias',
    'finance.receivables': 'Ver e cobrar o a receber dos clientes',
    'finance.portal': 'Ver os pagamentos e as notas fiscais no portal',
  },
);
export type WebappPermission = (typeof base.values)[number];

const W = base;

/**
 * Matriz por papel (A.1), na ordem do catálogo. Quem sugere/decide na galeria do portal usa as
 * permissões do Laravel (`approvals.decide`, `comments.create`); converter contato em cliente
 * usa `clients.create`, também do Laravel.
 *
 * Comercial (Fase 3, G.4 e E.1 I8): owner e admin fazem tudo; o gestor vê e faz orçamentos e
 * contratos dos clientes vinculados, mas não configura, não assina pela agência e não converte
 * contato em cliente (não tem `clients.create`); o criador não vê o comercial; só o
 * `client_admin` vê, aceita e assina no portal (o `client_viewer` não vê valores).
 */
const MATRIX: Readonly<Record<RoleName, readonly WebappPermission[]>> = Object.freeze({
  [RoleName.Owner]: frozenList<WebappPermission>(
    W.GalleriesView,
    W.GalleriesManage,
    W.GalleriesShare,
    W.GalleriesDeliver,
    W.CommercialView,
    W.CommercialManage,
    W.CommercialConfigure,
    W.ContractsSignForAgency,
  ),
  [RoleName.Admin]: frozenList<WebappPermission>(
    W.GalleriesView,
    W.GalleriesManage,
    W.GalleriesShare,
    W.GalleriesDeliver,
    W.CommercialView,
    W.CommercialManage,
    W.CommercialConfigure,
    W.ContractsSignForAgency,
  ),
  [RoleName.Gestor]: frozenList<WebappPermission>(
    W.GalleriesView,
    W.GalleriesManage,
    W.GalleriesShare,
    W.GalleriesDeliver,
    W.CommercialView,
    W.CommercialManage,
  ),
  // Criador monta o rascunho e sobe as editadas; não publica, não libera (F.2.2). Não vê o
  // comercial (G.2.2: menu oculto, URL → 403 pela policy).
  [RoleName.Criador]: frozenList<WebappPermission>(W.GalleriesView, W.GalleriesManage),
  [RoleName.ClientAdmin]: frozenList<WebappPermission>(W.GalleriesView, W.CommercialPortal),
  [RoleName.ClientViewer]: frozenList<WebappPermission>(W.GalleriesView),
});

/**
 * Financeiro (Fase 4; H.4 e E.1 I8), em bloco próprio: owner e admin veem e fazem tudo; o gestor
 * só vê e cobra o a receber — `finance.receivables`, que as policies conferem com `allows()` por
 * cliente (só os vinculados) —, sem caixa, a pagar, margem nem recebimento; o criador não vê; só o
 * `client_admin` vê os pagamentos no portal. A chave Pix, a alíquota e a régua são do owner pelo
 * `billing.manage` do Laravel (`settingPolicy.manageFinance`), não por estas permissões.
 */
const FINANCE_MATRIX: Readonly<Record<RoleName, readonly WebappPermission[]>> = Object.freeze({
  [RoleName.Owner]: frozenList<WebappPermission>(
    W.FinanceView,
    W.FinanceManage,
    W.FinanceReceivables,
  ),
  [RoleName.Admin]: frozenList<WebappPermission>(
    W.FinanceView,
    W.FinanceManage,
    W.FinanceReceivables,
  ),
  [RoleName.Gestor]: frozenList<WebappPermission>(W.FinanceReceivables),
  [RoleName.Criador]: frozenList<WebappPermission>(),
  [RoleName.ClientAdmin]: frozenList<WebappPermission>(W.FinancePortal),
  [RoleName.ClientViewer]: frozenList<WebappPermission>(),
});

/** A matriz inteira: a das fases anteriores (`MATRIX`) seguida da do financeiro. */
const FULL_MATRIX: Readonly<Record<RoleName, readonly WebappPermission[]>> = Object.freeze(
  Object.fromEntries(
    RoleName.values.map((role) => [
      role,
      frozenList<WebappPermission>(...MATRIX[role], ...FINANCE_MATRIX[role]),
    ]),
  ) as Record<RoleName, readonly WebappPermission[]>,
);

export const WebappPermission = Object.freeze({
  ...base,

  /** Permissões do webapp que o papel tem, na ordem do catálogo. */
  forRole(role: RoleName): readonly WebappPermission[] {
    return FULL_MATRIX[role];
  },

  /** `true` se o papel tem a permissão do webapp. */
  roleHas(role: RoleName, permission: WebappPermission): boolean {
    return FULL_MATRIX[role].includes(permission);
  },
});
