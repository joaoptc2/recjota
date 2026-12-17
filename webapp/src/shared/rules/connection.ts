/**
 * Textos da falha de comunicação com o servidor numa Server Action
 * (ARQUITETURA, seção 15, "Sem conexão nos formulários"). Dois casos, e
 * nenhum deles afirma que nada mudou (não dá para saber se o pedido chegou):
 *
 * - **sem conexão** (`offline`): o `fetch` da Server Action rejeitou (rede
 *   caiu, celular sem sinal);
 * - **resposta inesperada** (`badResponse`): chegou uma resposta que não é a
 *   da Server Action — o 502/503 em HTML do Caddy com o app reiniciando no
 *   deploy, ou a ação que o servidor atualizado não conhece mais. O servidor
 *   pode estar voltando: o texto pede para aguardar uns instantes.
 *
 * O erro do próprio servidor (defeito, redirecionamento, 404/403) chega com
 * `digest` e não usa estes textos: segue para a borda de cima, como antes.
 */
export interface ConnectionMessages {
  offline: string;
  badResponse: string;
}

/** O servidor respondeu outra coisa (502 do proxy, ação desconhecida): padrão de botões e diálogos. */
export const BAD_RESPONSE_MESSAGE =
  'O servidor não respondeu direito (ele pode estar sendo atualizado) e não deu para confirmar se o pedido chegou. Aguarde alguns instantes e tente de novo; se a mudança já aparecer ao atualizar a página, não precisa repetir.';

/** Botões de lista e diálogos de confirmação (`ActionButton`, `ConfirmButton`). */
export const ACTION_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline:
    'Sem conexão com o servidor: não deu para confirmar a mudança. Confira a conexão e atualize a página antes de tentar de novo.',
  badResponse: BAD_RESPONSE_MESSAGE,
});

/**
 * Formulário de edição (montado de novo com o que estava nos campos): enviar
 * de novo grava o mesmo valor, sem risco de duplicar.
 */
export const FORM_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline:
    'Sem conexão com o servidor: não deu para confirmar se o formulário foi enviado. O que você preencheu continua aqui: confira a conexão e envie de novo.',
  badResponse:
    'O servidor não respondeu direito (ele pode estar sendo atualizado) e não deu para confirmar se o formulário foi enviado. O que você preencheu continua aqui: aguarde alguns instantes e envie de novo.',
});

/**
 * Formulário de cadastro (cliente, campanha, briefing, evento, tarefa):
 * se o primeiro envio chegou, enviar de novo cria outro igual.
 */
export const CREATE_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline:
    'Sem conexão com o servidor: não deu para confirmar se o cadastro foi feito. O que você preencheu continua aqui. Confira a conexão e, antes de enviar de novo, veja em outra aba se ele já não entrou, para não ficar em dobro.',
  badResponse:
    'O servidor não respondeu direito (ele pode estar sendo atualizado) e não deu para confirmar se o cadastro foi feito. O que você preencheu continua aqui. Aguarde alguns instantes e, antes de enviar de novo, veja em outra aba se ele já não entrou, para não ficar em dobro.',
});

/** Telas de acesso: a senha nunca volta preenchida, nem depois da queda. */
export const AUTH_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline:
    'Sem conexão com o servidor: não deu para confirmar se o envio chegou. Confira a conexão, digite a senha de novo (por segurança, ela não fica guardada) e envie.',
  badResponse:
    'O servidor não respondeu direito (ele pode estar sendo atualizado) e não deu para confirmar se o envio chegou. Aguarde alguns instantes, digite a senha de novo (por segurança, ela não fica guardada) e envie.',
});

/** "Sair" sem resposta: a sessão continua até o servidor receber o pedido. */
export const LOGOUT_CONNECTION_MESSAGES: ConnectionMessages = Object.freeze({
  offline:
    'Sem conexão com o servidor: não deu para sair. Confira a conexão e clique em "Sair" de novo; até lá, a sessão continua aberta neste aparelho.',
  badResponse:
    'O servidor não respondeu direito (ele pode estar sendo atualizado) e não deu para confirmar a saída. Aguarde alguns instantes e clique em "Sair" de novo.',
});

/** Um texto só (o de sem conexão) vale com a resposta inesperada padrão. */
export function connectionMessages(messages: string | ConnectionMessages): ConnectionMessages {
  return typeof messages === 'string'
    ? { offline: messages, badResponse: BAD_RESPONSE_MESSAGE }
    : messages;
}
