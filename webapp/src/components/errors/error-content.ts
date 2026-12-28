/**
 * Textos das páginas de erro, copiados do Laravel (`resources/views/errors`,
 * TELAS-188 a TELAS-195, AUTH-127 a AUTH-131): o que aconteceu e o que
 * fazer. O 503 é a página que o Caddy mostra com o web fora do ar (deploy,
 * reinício; `docker/Caddyfile`, `handle_errors`, TELAS-194): o "o que
 * aconteceu" cobre o reinício além da atualização, e o teste
 * `tests/unit/ui/maintenance-page.test.ts` confere que o Caddyfile repete
 * estes textos.
 */
export interface ErrorContent {
  code: number;
  title: string;
  happened: string;
  whatToDo: string;
  actionLabel: string;
}

export const ERROR_CONTENT = {
  // ESPEC-FASE-5, P-D19: o 403 da equipe cita o módulo; o do portal fica em
  // `PORTAL_FORBIDDEN_CONTENT`, sem "módulo" nem "permissão".
  403: {
    code: 403,
    title: 'Você não tem acesso a isto',
    happened:
      'A sua conta não tem permissão para esta ação, este módulo não está liberado para você ou o registro pertence a outro cliente.',
    whatToDo:
      'Se acha que deveria ter acesso, peça a quem cuida da equipe na agência para revisar o seu papel e os seus módulos. Nada foi alterado.',
    actionLabel: 'Voltar ao início',
  },
  404: {
    code: 404,
    title: 'Página não encontrada',
    happened: 'O endereço não existe ou o registro foi removido.',
    whatToDo:
      'Confira o link que você recebeu. Se veio de um e-mail antigo, o post ou o convite pode ter sido substituído por uma versão nova.',
    actionLabel: 'Voltar ao início',
  },
  419: {
    code: 419,
    title: 'A página expirou',
    happened: 'O formulário ficou aberto por muito tempo e a sessão venceu antes do envio.',
    whatToDo: 'Volte, recarregue a página e envie de novo. O que você digitou não foi salvo.',
    actionLabel: 'Voltar',
  },
  429: {
    code: 429,
    title: 'Muitas tentativas em pouco tempo',
    happened: 'O sistema limita a quantidade de tentativas seguidas para proteger a sua conta.',
    whatToDo:
      'Aguarde um minuto e tente novamente. Se foi um link de aprovação, abra-o direto do e-mail em vez de recarregar várias vezes.',
    actionLabel: 'Voltar ao início',
  },
  500: {
    code: 500,
    title: 'Algo deu errado do nosso lado',
    happened:
      'Um erro inesperado interrompeu o que você estava fazendo. O ocorrido foi registrado.',
    whatToDo:
      'Tente de novo em instantes. Se persistir, avise o suporte da agência informando o horário e o que estava fazendo.',
    actionLabel: 'Voltar ao início',
  },
  503: {
    code: 503,
    title: 'O sistema está em manutenção',
    happened:
      'O sistema está sendo atualizado ou reiniciado e não respondeu agora; volta em poucos minutos.',
    whatToDo:
      'Aguarde e recarregue a página. Posts agendados continuam na fila e saem assim que a manutenção terminar.',
    actionLabel: 'Tentar de novo',
  },
} as const satisfies Record<number, ErrorContent>;

export type ErrorCode = keyof typeof ERROR_CONTENT;

/**
 * 403 para o usuário do cliente (ESPEC-FASE-5, P-D19, revisão adversarial): o portal nunca diz
 * "módulo" nem "permissão" (o teste falha se disser), e o próximo passo é falar com a agência.
 */
export const PORTAL_FORBIDDEN_CONTENT = {
  code: 403,
  title: 'Você não tem acesso a isto',
  happened: 'Você não tem acesso a esta área.',
  whatToDo: 'Se acha que deveria ter, fale com a agência.',
  actionLabel: 'Voltar ao início',
} as const satisfies ErrorContent;

/**
 * "Detalhe: …" só para mensagem própria da exceção; as genéricas do
 * framework nunca aparecem (TELAS-188, AUTH-128).
 */
const GENERIC_MESSAGES = new Set(['This action is unauthorized.', 'Forbidden', 'Not Found']);

export function errorDetail(message: unknown): string | null {
  if (typeof message !== 'string') {
    return null;
  }
  const text = message.trim();
  return text === '' || GENERIC_MESSAGES.has(text) ? null : text;
}
