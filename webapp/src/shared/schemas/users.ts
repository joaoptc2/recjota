import { z } from 'zod';
import { RoleName } from '../enums/role-name';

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
