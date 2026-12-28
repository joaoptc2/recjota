/**
 * Foco do teclado depois de entrar (login, aceite de convite, primeiro acesso; ARQUITETURA §15,
 * "Foco em controle que fica indisponível"). A Server Action que cria a sessão grava este cookie
 * curto, legível pelo navegador e sem segredo nenhum (só o caminho de destino); o `FocusAfterLogin`
 * do layout raiz o consome na primeira tela depois do login e, se ela é o destino e o foco se perdeu (o botão "Entrar" sumiu com a
 * navegação e o foco caiu no `<body>`), leva o foco ao título da página. Vale para a navegação
 * suave (com JavaScript) e para a página inteira (o formulário enviado antes da hidratação, ou sem
 * JavaScript): o cookie chega com a resposta da Server Action nos dois casos.
 */
export const FOCUS_AFTER_LOGIN_COOKIE = 'rj_focus_after_login';

/** Validade do aviso: o destino chega em segundos; um cookie esquecido não rouba foco depois. */
export const FOCUS_AFTER_LOGIN_MAX_AGE_SECONDS = 60;
