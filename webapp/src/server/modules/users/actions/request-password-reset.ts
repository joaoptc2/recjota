import 'server-only';
import { and, isNull, sql } from 'drizzle-orm';
import { issuePasswordResetToken, PASSWORD_RESET_TTL_MS } from '@/server/auth/tokens';
import { getDb } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { enqueue, JobName } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { type Logger, logger as rootLogger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { currentMailDispatcher, sendMail } from '@/server/mail/send';
import { ROUTES } from '@/shared/routes';
import { forgotPasswordSchema, normalizeEmail } from '@/shared/schemas/auth';
import { MESSAGES } from '../rules';

/**
 * "Esqueci a senha" (AUTH-013, AUTH-014, AUTH-310): a resposta é **sempre**
 * a mesma, exista ou não o e-mail. Usuário excluído ou inexistente não
 * recebe nada; usuário desativado recebe (a redefinição não olha
 * `is_active`, AUTH-206); pedido repetido em menos de 60 s não gera e-mail.
 *
 * **Mesmo tempo nos dois caminhos (SEC-04, ARQUITETURA §4):** a requisição
 * só valida o e-mail e enfileira o job `request-password-reset` (fila `mail`),
 * o mesmo trabalho síncrono para e-mail existente, inexistente ou excluído;
 * quem procura a pessoa, gera o token e manda o e-mail é o worker
 * (`processPasswordResetRequest`). Antes, o e-mail existente fazia mais três
 * idas ao banco e uma ao Redis na própria requisição, e o tempo de resposta
 * dizia se o e-mail tinha conta. Com o Redis fora, o enfileiramento falha
 * igual para todos (registrado no log) e a resposta não muda.
 */
export async function requestPasswordReset(input: unknown): Promise<{ message: string }> {
  const data = parseInput(forgotPasswordSchema, input);
  const email = normalizeEmail(data.email);

  try {
    if (currentMailDispatcher() !== null) {
      // Testes com a entrega imediata do e-mail (`useInlineMail`): o pedido roda na hora.
      await processPasswordResetRequest({ email });
    } else {
      // Sem o e-mail no histórico do Redis depois de atendido (o falho fica para o "Tentar de
      // novo"; o payload nunca aparece na tela, §29).
      await enqueue(JobName.RequestPasswordReset, { email }, { removeOnComplete: true });
    }
  } catch (error) {
    // A resposta não pode mudar (revelaria que o e-mail existe).
    rootLogger.error({ err: error }, 'Falha ao enfileirar o pedido de redefinição de senha');
  }

  return { message: MESSAGES.passwordResetRequested };
}

export interface PasswordResetRequestResult {
  /** `sent`: e-mail enfileirado; `throttled`: pedido repetido em menos de 60 s; `none`: sem conta. */
  status: 'sent' | 'throttled' | 'none';
}

/**
 * O job `request-password-reset` (worker): procura a pessoa (excluída não conta), gera o token e
 * enfileira o e-mail com o link (`password-reset`, sensível: o job some do Redis ao terminar).
 * Idempotente pela trava de 60 s do token (`issuePasswordResetToken`): o mesmo pedido rodando de
 * novo nesse intervalo não gera outro token nem outro e-mail.
 */
export async function processPasswordResetRequest(
  data: { email: string },
  log: Logger = rootLogger,
): Promise<PasswordResetRequestResult> {
  const email = normalizeEmail(data.email);
  const [user] = await getDb()
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email}`, isNull(users.deletedAt)))
    .limit(1);
  if (user === undefined) {
    return { status: 'none' };
  }
  const issued = await issuePasswordResetToken(email);
  if (issued.status !== 'created') {
    return { status: 'throttled' };
  }
  await sendMail('password-reset', user.email, {
    name: user.name,
    resetUrl: `${getEnv().APP_URL}${ROUTES.resetPassword(issued.token, user.email)}`,
    expiresInMinutes: PASSWORD_RESET_TTL_MS / 60_000,
  });
  log.info('Pedido de redefinição de senha atendido');
  return { status: 'sent' };
}
