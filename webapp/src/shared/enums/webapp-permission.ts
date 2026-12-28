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
 * As Fases 3 a 5 só acrescentam entradas (e as linhas da matriz): a Fase 3 trouxe as do comercial, a
 * Fase 4, as do financeiro (`FINANCE_MATRIX`), e a Fase 5, as quatro de `PHASE5_MATRIX`. O módulo de
 * cada permissão fica em `PERMISSION_MODULE` (`src/server/authz/modules.ts`): permissão nova sem
 * módulo não compila.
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
    // Fase 5 (ESPEC-FASE-5, A.3; trilha P1), em bloco próprio: apagar fotos de galerias, conferência
    // CFM e autorizações de imagem de paciente.
    GalleriesPurge: 'galleries.purge',
    ComplianceCheck: 'compliance.check',
    ConsentsView: 'consents.view',
    ConsentsManage: 'consents.manage',
  },
  {
    'galleries.view': 'Ver galerias',
    'galleries.manage': "Montar galerias (fotos, marca d'água, editadas)",
    'galleries.share': 'Publicar galerias e cuidar de links, pessoas e PIN',
    'galleries.deliver': 'Liberar downloads e lançar no financeiro a cobrança das extras',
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
    'galleries.purge': 'Apagar do servidor as fotos de galerias encerradas e decidir o que guardar',
    'compliance.check': 'Confirmar a conferência de publicidade médica (CFM) antes do envio',
    'consents.view': 'Ver autorizações de imagem e baixar o termo (dado de saúde)',
    'consents.manage': 'Cadastrar, ligar, revogar e excluir autorizações de imagem',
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

/**
 * Fase 5 (ESPEC-FASE-5, A.3), em bloco próprio: apagar fotos do servidor e decidir a guarda é só de
 * owner e admin (`galleries.purge`); a conferência CFM e as autorizações de imagem (dado de saúde)
 * são de owner, admin e gestor — o gestor só nos clientes vinculados (as policies usam `allows`). O
 * criador não confirma nem vê termo; papel de cliente nunca (as policies exigem `isAgency()` além da
 * permissão, CFM-D14).
 */
const PHASE5_MATRIX: Readonly<Record<RoleName, readonly WebappPermission[]>> = Object.freeze({
  [RoleName.Owner]: frozenList<WebappPermission>(
    W.GalleriesPurge,
    W.ComplianceCheck,
    W.ConsentsView,
    W.ConsentsManage,
  ),
  [RoleName.Admin]: frozenList<WebappPermission>(
    W.GalleriesPurge,
    W.ComplianceCheck,
    W.ConsentsView,
    W.ConsentsManage,
  ),
  [RoleName.Gestor]: frozenList<WebappPermission>(
    W.ComplianceCheck,
    W.ConsentsView,
    W.ConsentsManage,
  ),
  [RoleName.Criador]: frozenList<WebappPermission>(),
  [RoleName.ClientAdmin]: frozenList<WebappPermission>(),
  [RoleName.ClientViewer]: frozenList<WebappPermission>(),
});

/** A matriz inteira: a das fases anteriores (`MATRIX`), a do financeiro e a da Fase 5. */
const FULL_MATRIX: Readonly<Record<RoleName, readonly WebappPermission[]>> = Object.freeze(
  Object.fromEntries(
    RoleName.values.map((role) => [
      role,
      frozenList<WebappPermission>(
        ...MATRIX[role],
        ...FINANCE_MATRIX[role],
        ...PHASE5_MATRIX[role],
      ),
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
