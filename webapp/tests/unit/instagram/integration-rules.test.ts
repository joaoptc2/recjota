import { describe, expect, it } from 'vitest';
import { INSTAGRAM_SCOPES } from '@/server/integrations/instagram';
import {
  accountAlreadyLinkedMessage,
  accountConnectedMessage,
  accountDisconnectedMessage,
  daysUntilTokenExpires,
  disconnectConfirmText,
  failedWhileDisconnectedNotice,
  INSIGHTS_SCOPE,
  INSIGHTS_SCOPE_WARNING,
  insightsScopeMissing,
  isTokenExpiringSoon,
  isTokenRefreshEligible,
  missingRequiredScopes,
  missingScopesMessage,
  oauthCancelledMessage,
  SCOPE_NOTICES,
  scopeNotices,
  TOKEN_REFRESH_DEFAULTS,
  type TokenRefreshCandidate,
  tokenExpiryText,
} from '@/shared/rules/integrations';
import { accountHandle } from '@/shared/rules/posts';
import { accountRemovedMessage, PUBLISHING_MESSAGES } from '@/shared/rules/publishing';

// Regras puras da conexão, da renovação e da Saúde das integrações (INSTAGRAM-010,
// INSTAGRAM-011, INSTAGRAM-047, INSTAGRAM-133, INSTAGRAM-135, INSTAGRAM-136, INSTAGRAM-176,
// INSTAGRAM-178, INSTAGRAM-360, INSTAGRAM-382, INSTAGRAM-392). O relógio é sempre injetado.

const NOW = new Date('2026-12-10T03:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(NOW.getTime() + ms);

describe('daysUntilTokenExpires (SocialAccount::daysUntilTokenExpires)', () => {
  it('diferença com sinal arredondada como o round do PHP (meio para longe do zero)', () => {
    expect(daysUntilTokenExpires(null, NOW)).toBeNull();
    expect(daysUntilTokenExpires(at(40 * DAY), NOW)).toBe(40);
    expect(daysUntilTokenExpires(at(6.5 * DAY), NOW)).toBe(7);
    expect(daysUntilTokenExpires(at(6.49 * DAY), NOW)).toBe(6);
    // Math.round(-0.5) daria −0 e Math.round(-1.5), −1 (INSTAGRAM-392).
    expect(daysUntilTokenExpires(at(-0.5 * DAY), NOW)).toBe(-1);
    expect(daysUntilTokenExpires(at(-1.5 * DAY), NOW)).toBe(-2);
    const almost = daysUntilTokenExpires(at(-11 * HOUR), NOW);
    expect(almost).toBe(0);
    expect(Object.is(almost, -0)).toBe(false);
  });
});

describe('tokenExpiryText e isTokenExpiringSoon ("Token vence em")', () => {
  it('indisponível sem validade; vencido em vermelho; âmbar abaixo de 7 dias', () => {
    expect(tokenExpiryText(null)).toEqual({ text: 'indisponível', tone: 'normal' });
    expect(tokenExpiryText(-2)).toEqual({ text: 'vencido há 2 dia(s)', tone: 'expired' });
    expect(tokenExpiryText(0)).toEqual({ text: '0 dia(s)', tone: 'warn' });
    expect(tokenExpiryText(6)).toEqual({ text: '6 dia(s)', tone: 'warn' });
    expect(tokenExpiryText(7)).toEqual({ text: '7 dia(s)', tone: 'normal' });
  });

  it('o indicador "Token vence em < 7 dias" conta os vencidos e ignora a validade desconhecida', () => {
    expect(isTokenExpiringSoon(null)).toBe(false);
    expect(isTokenExpiringSoon(-30)).toBe(true);
    expect(isTokenExpiringSoon(6)).toBe(true);
    expect(isTokenExpiringSoon(7)).toBe(false);
  });
});

describe('isTokenRefreshEligible (tokens:refresh --dias=10 --idade-minima=24)', () => {
  const base: TokenRefreshCandidate = {
    platform: 'instagram',
    connectionStatus: 'connected',
    tokenExpiresAt: at(4 * DAY),
    tokenRefreshedAt: at(-2 * DAY),
    updatedAt: at(-2 * DAY),
    deletedAt: null,
  };

  it('vence em até 10 dias (inclusive já vencido) e o token tem ao menos 24 h', () => {
    expect(TOKEN_REFRESH_DEFAULTS).toEqual({ days: 10, minAgeHours: 24 });
    expect(isTokenRefreshEligible(base, NOW)).toBe(true);
    expect(isTokenRefreshEligible({ ...base, tokenExpiresAt: at(-3 * DAY) }, NOW)).toBe(true);
    expect(isTokenRefreshEligible({ ...base, tokenExpiresAt: at(10 * DAY) }, NOW)).toBe(true);
    expect(isTokenRefreshEligible({ ...base, tokenExpiresAt: at(10 * DAY + 1) }, NOW)).toBe(false);
    expect(isTokenRefreshEligible({ ...base, tokenRefreshedAt: at(-24 * HOUR) }, NOW)).toBe(true);
    expect(isTokenRefreshEligible({ ...base, tokenRefreshedAt: at(-23 * HOUR) }, NOW)).toBe(false);
  });

  it('sem token_refreshed_at, a idade é o updated_at (contas antigas)', () => {
    const old = { ...base, tokenRefreshedAt: null, updatedAt: at(-3 * DAY) };
    expect(isTokenRefreshEligible(old, NOW)).toBe(true);
    expect(isTokenRefreshEligible({ ...old, updatedAt: at(-HOUR) }, NOW)).toBe(false);
  });

  it('outra rede, conta expirada, desconectada ou sem validade não entram', () => {
    expect(isTokenRefreshEligible({ ...base, platform: 'facebook' }, NOW)).toBe(false);
    expect(isTokenRefreshEligible({ ...base, connectionStatus: 'expired' }, NOW)).toBe(false);
    expect(isTokenRefreshEligible({ ...base, deletedAt: at(-DAY) }, NOW)).toBe(false);
    expect(isTokenRefreshEligible({ ...base, tokenExpiresAt: null }, NOW)).toBe(false);
  });

  it('as opções têm mínimo 1 (como o max(1, ...) do comando)', () => {
    const options = { days: 0, minAgeHours: 0 };
    expect(isTokenRefreshEligible({ ...base, tokenExpiresAt: at(DAY) }, NOW, options)).toBe(true);
    expect(isTokenRefreshEligible({ ...base, tokenExpiresAt: at(2 * DAY) }, NOW, options)).toBe(
      false,
    );
    expect(
      isTokenRefreshEligible({ ...base, tokenRefreshedAt: at(-30 * 60_000) }, NOW, options),
    ).toBe(false);
  });
});

describe('mensagens da conexão', () => {
  it('textos do Laravel com o @, o cliente, a data e o motivo do Instagram', () => {
    expect(accountConnectedMessage('@loja', 'Padaria', '08/02/2027')).toBe(
      'Conta @loja conectada ao cliente Padaria. O acesso é renovado automaticamente; validade atual até 08/02/2027.',
    );
    expect(oauthCancelledMessage('The user denied your request.')).toBe(
      'A autorização não foi concluída no Instagram (The user denied your request.). Clique em "Conectar Instagram" e aceite todas as permissões.',
    );
    expect(accountAlreadyLinkedMessage('@loja')).toBe(
      'A conta @loja já está conectada a outro cliente da agência. Peça a um administrador para desconectá-la lá antes de conectar aqui.',
    );
  });

  it('handle: "@usuário", senão o nome, senão "conta"', () => {
    expect(accountHandle({ username: 'loja', displayName: 'Loja' })).toBe('@loja');
    expect(accountHandle({ username: null, displayName: 'Loja' })).toBe('Loja');
    expect(accountHandle({ username: '', displayName: '' })).toBe('conta');
  });

  it('escopos obrigatórios que faltaram (publicar conteúdo), pelo rótulo', () => {
    expect(
      missingRequiredScopes([
        'instagram_business_basic',
        'instagram_business_content_publish',
        'instagram_business_manage_comments',
      ]),
    ).toEqual([]);
    expect(missingRequiredScopes(['instagram_business_basic'])).toEqual(['publicar conteúdo']);
    expect(missingRequiredScopes([])).toEqual(['ver o perfil', 'publicar conteúdo']);
    // O de comentários não é obrigatório: sem ele a conta conecta com aviso.
    expect(
      missingRequiredScopes(['instagram_business_basic', 'instagram_business_content_publish']),
    ).toEqual([]);
    expect(missingScopesMessage(['publicar conteúdo'])).toContain(
      '(faltou: publicar conteúdo). Sem elas a conta não publica.',
    );
  });
});

describe('permissão de métricas (instagram_business_manage_insights, ARQUITETURA §24 e §27)', () => {
  it('é pedida na autorização, depois da de comentários, e não é obrigatória para conectar', () => {
    expect([...INSTAGRAM_SCOPES]).toEqual([
      'instagram_business_basic',
      'instagram_business_content_publish',
      'instagram_business_manage_comments',
      'instagram_business_manage_insights',
    ]);
    expect(INSIGHTS_SCOPE).toBe('instagram_business_manage_insights');
    expect(
      missingRequiredScopes([
        'instagram_business_basic',
        'instagram_business_content_publish',
        'instagram_business_manage_comments',
      ]),
    ).toEqual([]);
  });

  it('só a lista gravada SEM o escopo diz que falta; nulo ou outro formato é desconhecido (tenta normalmente)', () => {
    expect(insightsScopeMissing(['instagram_business_basic'])).toBe(true);
    expect(insightsScopeMissing([])).toBe(true);
    expect(insightsScopeMissing([...INSTAGRAM_SCOPES])).toBe(false);
    expect(insightsScopeMissing(null)).toBe(false);
    expect(insightsScopeMissing(undefined)).toBe(false);
    expect(insightsScopeMissing('instagram_business_basic')).toBe(false);
    expect(insightsScopeMissing({ scopes: [] })).toBe(false);
  });

  it('avisos das telas: métricas antes de comentários, nada quando não falta ou é desconhecido', () => {
    expect(SCOPE_NOTICES.insights).toBe(
      'Métricas indisponíveis: reconecte e aceite a permissão de métricas.',
    );
    expect(
      scopeNotices(['instagram_business_basic', 'instagram_business_content_publish']),
    ).toEqual([SCOPE_NOTICES.insights, SCOPE_NOTICES.comments]);
    expect(
      scopeNotices([
        'instagram_business_basic',
        'instagram_business_content_publish',
        'instagram_business_manage_comments',
      ]),
    ).toEqual([SCOPE_NOTICES.insights]);
    expect(scopeNotices([...INSTAGRAM_SCOPES])).toEqual([]);
    expect(scopeNotices(null)).toEqual([]);
    // Cada aviso diz o que aconteceu e o que fazer.
    for (const notice of Object.values(SCOPE_NOTICES)) {
      expect(notice).toMatch(/reconecte e aceite a permissão de/);
    }
    expect(INSIGHTS_SCOPE_WARNING).toContain('a publicação não é afetada');
    expect(INSIGHTS_SCOPE_WARNING).toContain('reconecte e aceite todas as permissões');
  });
});

describe('"Desconectar" e reconexão: o texto diz o que o motor faz (revisão E3, INSTAGRAM-383)', () => {
  it('diálogo e aviso não prometem pausa: os posts que vencerem falham e precisam de "Publicar de novo"; o diálogo avisa que as métricas vão junto para outro cliente', () => {
    const confirm = disconnectConfirmText('@loja', 'Padaria');
    expect(confirm).toBe(
      'Desconectar @loja de Padaria? O acesso guardado é apagado. Os posts agendados para esta conta que vencerem enquanto ela estiver desconectada falham, e depois de reconectá-la é preciso usar "Publicar de novo" em cada um. A conta fica livre para ser conectada a outro cliente; se isso acontecer, as métricas já coletadas dela vão junto para esse cliente e deixam de aparecer neste.',
    );
    expect(confirm).not.toContain('deixam de ser publicados até');
    const done = accountDisconnectedMessage('@loja', 'Padaria');
    expect(done).toBe(
      'Conta @loja desconectada de Padaria. Os posts agendados para ela que vencerem antes de alguém conectá-la de novo falham; depois de reconectar, use "Publicar de novo" em cada um.',
    );
    expect(done).not.toContain('não serão publicados até');
  });

  it('a falha do post da conta desconectada tem o @ e o que fazer, e não é a de "sem conta vinculada"', () => {
    expect(accountRemovedMessage('@loja')).toBe(
      'A conta @loja foi desconectada do sistema e o post não foi publicado. Conecte a conta de novo na página do cliente e use "Publicar de novo".',
    );
    expect(accountRemovedMessage('@loja')).not.toBe(PUBLISHING_MESSAGES.noAccount);
  });

  it('reconexão: quantos posts falharam no intervalo e onde estão (singular, plural, nenhum)', () => {
    expect(failedWhileDisconnectedNotice(0)).toBe('');
    expect(failedWhileDisconnectedNotice(1)).toBe(
      ' 1 post desta conta falhou enquanto ela estava desconectada: ele está em "Publicações com falha", no Painel; abra o post e use "Publicar de novo".',
    );
    expect(failedWhileDisconnectedNotice(3)).toBe(
      ' 3 posts desta conta falharam enquanto ela estava desconectada: eles estão em "Publicações com falha", no Painel; abra cada um e use "Publicar de novo".',
    );
  });
});
