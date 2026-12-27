import { z } from 'zod';
import { AppModule } from '../enums/app-module';
import { RoleName } from '../enums/role-name';
import { joinLabels } from '../rules/modules';

/**
 * Formulários de gestão de usuários (mudar papel, dar e tirar acesso a um
 * cliente). O Laravel não tinha essas telas (AUTH-221, AUTH-312); decisão em
 * docs/ARQUITETURA.md ("Fase B — clientes e usuários").
 */

export const changeUserRoleSchema = z.object({
  role: z.enum(RoleName.values, { error: 'Escolha um papel válido.' }),
});
export type ChangeUserRoleInput = z.input<typeof changeUserRoleSchema>;

export const clientMemberSchema = z.object({
  userUlid: z
    .string({ error: 'Escolha uma pessoa da equipe na lista.' })
    .trim()
    .min(1, 'Escolha uma pessoa da equipe na lista.'),
});
export type ClientMemberInput = z.input<typeof clientMemberSchema>;

/**
 * "Desativar"/"Ativar" de Configurações: o estado pretendido (`active`), não "inverta o que
 * estiver lá" (divergência do `ToggleUserActive` do Laravel, ARQUITETURA §16, revisão E4). Com a
 * página desatualizada, "Desativar" num usuário que outra pessoa já desativou não o reativa.
 */
export const SET_USER_ACTIVE_MESSAGES = Object.freeze({
  invalidIntent:
    'Não deu para saber se era para ativar ou desativar. Atualize a página e tente de novo.',
});

export const setUserActiveSchema = z.object(
  { active: z.boolean({ error: SET_USER_ACTIVE_MESSAGES.invalidIntent }) },
  { error: SET_USER_ACTIVE_MESSAGES.invalidIntent },
);
export type SetUserActiveInput = z.input<typeof setUserActiveSchema>;

// ---------------------------------------------------------------------------
// Módulos por usuário (ESPEC-FASE-5, P-D9 a P-D11 e P.5; trilha P2)

/** Endereço da página "Acesso de {nome}" (Configurações › equipe). */
export function userAccessPath(userUlid: string): string {
  return `/painel/configuracoes/equipe/${userUlid}`;
}

/**
 * "Todos os módulos que o papel permite" (lista nula no banco) ou "Escolher módulos" (lista
 * gravada). O convite usa o mesmo par de opções (P-D10).
 */
export const MODULES_MODES = ['all', 'custom'] as const;
export type ModulesMode = (typeof MODULES_MODES)[number];

/** Teto de tamanho da assinatura mostrada (`expected`, a trava otimista da tela). */
export const MODULES_SIGNATURE_MAX_LENGTH = 400;

/** Textos das telas e dos erros de módulos (sem `server-only`: a tela usa os mesmos). */
export const MODULES_TEXT = Object.freeze({
  invalidMode:
    'Escolha "Todos os módulos que o papel permite" ou "Escolher módulos" e salve de novo.',
  invalidModule: 'Um dos módulos escolhidos não existe. Atualize a página e escolha de novo.',
  repeatedModule: 'Um módulo apareceu duas vezes. Atualize a página e escolha de novo.',
  invalidExpected:
    'Não deu para saber como estavam os módulos quando você abriu a página. Atualize a página e salve de novo.',
  /** Linha da equipe e das pessoas do cliente. */
  allModules: 'Todos os módulos',
  noModules: 'Nenhum módulo',
  someModules: (count: number, ceiling: number) => `${count} de ${ceiling} módulos`,
  /** Página "Acesso de {nome}". */
  pageTitle: (name: string) => `Acesso de ${name}`,
  back: 'Voltar para a equipe',
  rolesHeading: 'Papel',
  modulesHeading: 'Módulos',
  modulesIntro: (name: string) =>
    `Escolha as áreas que ${name} pode abrir. O papel continua decidindo o que a pessoa faz dentro de cada área.`,
  modeAll: 'Todos os módulos que o papel permite',
  modeCustom: 'Escolher módulos',
  save: 'Salvar módulos',
  saving: 'Salvando…',
  ownerNote: 'O proprietário sempre tem todos os módulos.',
  selfNote: 'Você não pode mudar os próprios módulos. Peça a outro administrador.',
  noRoleNote: 'Esta pessoa está sem papel e não abre nenhum módulo. Escolha um papel antes.',
  clientLinksNote:
    'Ao tirar Aprovações, Fotos ou Contratos, os links enviados por e-mail a esta pessoa para essa área deixam de valer.',
  allDisabled:
    'Você não tem todos os módulos que o papel permite. Escolha só os que você tem, ou peça ao proprietário.',
  /** Motivo de uma caixa travada (ligado por `aria-describedby`). */
  outsideRole: (roleLabel: string, moduleLabel: string) =>
    `O papel ${roleLabel} não abre ${moduleLabel}.`,
  actorLacks: 'Você não tem este módulo. Só quem tem pode dar ou tirar.',
  requires: (labels: string) => `Precisa de ${labels}.`,
  /** Aviso quando desmarcar uma caixa desmarca as que dependem dela. */
  dependentsCleared: (moduleLabel: string, dependents: readonly string[]) =>
    dependents.length === 1
      ? `${dependents[0]} também foi desmarcado: precisa de ${moduleLabel}.`
      : `${joinLabels(dependents)} também foram desmarcados: precisam de ${moduleLabel}.`,
  /** Convite (P-D10). */
  inviteSummaryAll: 'Acesso: todos os módulos que o papel permite',
  inviteSummaryOwn: 'Acesso: os módulos do papel que você tem',
  inviteChoose: 'Escolher módulos',
  /** Primeira opção do convite para quem não tem todos os módulos do papel (P-D10). */
  inviteOwnModes: 'Os módulos do papel que você tem',
  inviteFixedNote:
    'A pessoa recebe os módulos do portal que o papel permite. Quem cuida da equipe pode ajustar depois.',
  inviteOwnerNote: 'O proprietário sempre recebe todos os módulos.',
  invitePendingAccess: (summary: string) => `Acesso: ${summary}`,
});

/**
 * "Salvar módulos" (P.4, `setUserModules`): o modo, as caixas marcadas (no máximo o catálogo, sem
 * repetição) e a assinatura da lista mostrada na tela (`expected`, trava otimista: `'*'` para
 * "todos" ou as chaves na ordem do catálogo).
 */
export const setUserModulesSchema = z.object(
  {
    mode: z.enum(MODULES_MODES, { error: MODULES_TEXT.invalidMode }),
    modules: z
      .array(z.enum(AppModule.values, { error: MODULES_TEXT.invalidModule }), {
        error: MODULES_TEXT.invalidModule,
      })
      .max(AppModule.values.length, MODULES_TEXT.invalidModule)
      .refine((list) => new Set(list).size === list.length, MODULES_TEXT.repeatedModule)
      .default([]),
    expected: z
      .string({ error: MODULES_TEXT.invalidExpected })
      .max(MODULES_SIGNATURE_MAX_LENGTH, MODULES_TEXT.invalidExpected),
  },
  { error: MODULES_TEXT.invalidMode },
);
export type SetUserModulesInput = z.input<typeof setUserModulesSchema>;
