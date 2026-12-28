import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { NotFoundError } from '@/server/lib/errors';
import { FLASH_PARAM, putFlash } from '@/server/lib/flash';
import { CLIENT_ROUTES, withPanelNotice } from '@/shared/panel-notices';
import { SIGNED_CONTRACTS_FIELD } from '@/shared/rules/commercial/lgpd';
import { clientErasedMessage } from '@/shared/rules/lgpd';
import { cleanSingleLineText } from '@/shared/rules/text';
import { deleteClientData } from './actions/delete-client-data';
import { clientWasErased } from './records';

/**
 * Função pronta para a Server Action "Excluir definitivamente" (ARQUITETURA §30): chama o caso
 * de uso e devolve o `ActionResult` em pt-BR. Sucesso: volta para `/painel/clientes` com a
 * mensagem do Laravel (CLIENTES-095), guardada como aviso de leitura única (`?retorno=`); com o
 * Redis fora, a chave fixa `cliente-excluido`. Cliente que já foi excluído de vez (clique duplo,
 * outra aba, outra pessoa: há o registro `erase` dele) também volta para a lista, com "já tinha
 * sido excluído" — a página dele seria 404. O arquivado no meio do caminho é excluído como o ativo
 * (o caso de uso o encontra); um endereço que nunca existiu recebe "não encontrado", nunca a
 * garantia de que algo foi apagado.
 */
export async function deleteClientDataAction(
  clientUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const confirmacao = formText(formData, 'confirmacao');
  const contratosBaixados = formData.get(SIGNED_CONTRACTS_FIELD) === '1';
  try {
    const ctx = await getRequestContext();
    const result = await deleteClientData(ctx, clientUlid, { confirmacao, contratosBaixados });
    const message = clientErasedMessage(result.name, result.files, result.people);
    const flashId =
      ctx.user === null ? null : await putFlash(ctx.user.id, { tone: 'success', message });
    return {
      ok: true,
      message,
      redirectTo:
        flashId === null
          ? withPanelNotice(CLIENT_ROUTES.list, 'cliente-excluido')
          : `${CLIENT_ROUTES.list}?${FLASH_PARAM}=${encodeURIComponent(flashId)}`,
    };
  } catch (error) {
    if (error instanceof NotFoundError && (await clientWasErased(clientUlid).catch(() => false))) {
      return {
        ok: true,
        redirectTo: withPanelNotice(CLIENT_ROUTES.list, 'cliente-ja-excluido'),
      };
    }
    return actionFailure(error, {
      values: { confirmacao: cleanSingleLineText(confirmacao ?? '').slice(0, 255) },
    });
  }
}
