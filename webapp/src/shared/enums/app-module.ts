import { defineEnum } from './define';

/**
 * Módulos do sistema: as áreas que cada usuário pode abrir (ESPEC-FASE-5, A.1 e P-D2). Um catálogo
 * só, com a mesma chave na agência e no portal; muda só o rótulo. É a fonte do CHECK do banco
 * (`users_modules_valid_check` e `invitations_modules_valid_check`, migration 0017), do menu, da
 * tela "Editar acesso" e do mapa de permissões (`PERMISSION_MODULE`, `src/server/authz/modules.ts`).
 *
 * O papel continua dizendo **o que** a pessoa faz; o módulo só corta (P-D1). Só do webapp: o Laravel
 * não tem módulos (fora do `parity.test.ts`). A ordem de declaração é a ordem do catálogo (a lista
 * gravada no banco segue esta ordem, `normalizeModules`).
 */
const base = defineEnum(
  'AppModule',
  {
    Clientes: 'clientes',
    Conteudo: 'conteudo',
    Aprovacoes: 'aprovacoes',
    Biblioteca: 'biblioteca',
    Galerias: 'galerias',
    Tarefas: 'tarefas',
    Campanhas: 'campanhas',
    Briefings: 'briefings',
    Comercial: 'comercial',
    Financeiro: 'financeiro',
    Relatorios: 'relatorios',
    Integracoes: 'integracoes',
    Configuracoes: 'configuracoes',
  },
  {
    clientes: 'Clientes',
    conteudo: 'Calendário e posts',
    aprovacoes: 'Aprovações',
    biblioteca: 'Biblioteca',
    galerias: 'Galerias',
    tarefas: 'Tarefas',
    campanhas: 'Campanhas',
    briefings: 'Briefings e pedidos',
    comercial: 'Comercial',
    financeiro: 'Financeiro',
    relatorios: 'Relatórios',
    integracoes: 'Integrações',
    configuracoes: 'Configurações e equipe',
  },
);
export type AppModule = (typeof base.values)[number];

/** Rótulo no portal (`null` = o módulo não existe no portal). */
const PORTAL_LABELS: Readonly<Record<AppModule, string | null>> = Object.freeze({
  clientes: null,
  conteudo: 'Calendário',
  aprovacoes: 'Aprovações',
  biblioteca: null,
  galerias: 'Fotos',
  tarefas: null,
  campanhas: null,
  briefings: 'Pedidos',
  comercial: 'Contratos',
  financeiro: 'Pagamentos',
  relatorios: 'Relatórios',
  integracoes: null,
  configuracoes: null,
});

/** Uma linha do que o módulo abre, para a equipe da agência (tela "Editar acesso"). */
const AGENCY_DESCRIPTIONS: Readonly<Record<AppModule, string>> = Object.freeze({
  clientes:
    'Lista e página de cada cliente: dados, pessoas com acesso e configuração de aprovação.',
  conteudo: 'Calendário, posts, eventos e hashtags.',
  aprovacoes: 'Fila de aprovações, envio para o cliente e links de aprovação.',
  biblioteca: 'Arquivos, pastas e importação da nuvem.',
  galerias: 'Galerias de prova e de entrega de fotos.',
  tarefas: 'Quadro de tarefas da equipe.',
  campanhas: 'Campanhas que agrupam posts.',
  briefings: 'Briefings dos clientes e pedidos de material.',
  comercial: 'Orçamentos, contratos, contatos e catálogo.',
  financeiro: 'A receber, a pagar, fluxo de caixa, notas e contas.',
  relatorios: 'Métricas, relatório mensal em PDF e planilha.',
  integracoes: 'Saúde das conexões e contas conectadas.',
  configuracoes: 'Configurações da agência, equipe, convites e Saúde do sistema.',
});

/** Uma linha do que o módulo abre, para a pessoa do cliente (sem termo técnico). */
const PORTAL_DESCRIPTIONS: Readonly<Record<AppModule, string | null>> = Object.freeze({
  clientes: null,
  conteudo: 'Calendário dos posts e comentários.',
  aprovacoes: 'Posts para aprovar e o que já foi decidido.',
  biblioteca: null,
  galerias: 'Galerias de fotos para escolher e baixar.',
  tarefas: null,
  campanhas: null,
  briefings: 'Pedidos de material da agência.',
  comercial: 'Orçamentos e contratos.',
  financeiro: 'Pagamentos e notas fiscais.',
  relatorios: 'Relatórios de resultados.',
  integracoes: null,
  configuracoes: null,
});

export const AppModule = Object.freeze({
  ...base,

  /** Rótulo na agência ("Calendário e posts", "Briefings e pedidos"...). */
  agencyLabel(module: AppModule): string {
    return base.label(module);
  },

  /** Rótulo no portal ("Calendário", "Fotos", "Pedidos"...) ou `null` se não existe no portal. */
  portalLabel(module: AppModule): string | null {
    return PORTAL_LABELS[module];
  },

  /** Rótulo para o público da pessoa (`portal` = usuário do cliente). */
  labelFor(module: AppModule, audience: 'agency' | 'portal'): string {
    return audience === 'portal'
      ? (PORTAL_LABELS[module] ?? base.label(module))
      : base.label(module);
  },

  /** Descrição de uma linha para o público da pessoa. */
  description(module: AppModule, audience: 'agency' | 'portal' = 'agency'): string {
    return audience === 'portal'
      ? (PORTAL_DESCRIPTIONS[module] ?? AGENCY_DESCRIPTIONS[module])
      : AGENCY_DESCRIPTIONS[module];
  },
});
