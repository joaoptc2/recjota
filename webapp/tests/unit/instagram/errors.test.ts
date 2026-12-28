import { describe, expect, it } from 'vitest';
import {
  INSTAGRAM_ACTIONABLE_MESSAGES,
  InstagramApiError,
  instagramActionableMessage,
  isPermanentInstagramError,
} from '@/server/integrations/instagram/errors';
import { fixture } from '../../helpers/http';

// InstagramApiException.php: classificação (INSTAGRAM-209, INSTAGRAM-218, INSTAGRAM-219,
// INSTAGRAM-362) e mensagens acionáveis (INSTAGRAM-137 a INSTAGRAM-144, INSTAGRAM-356).
describe('classificação permanente × transitória', () => {
  it.each([190, 10, 100, 24, 36])('código %i é permanente', (code) => {
    expect(isPermanentInstagramError({ apiCode: code, httpStatus: 400 })).toBe(true);
  });

  it.each([1, 2, 4, 17, 32, 613])('código %i é transitório', (code) => {
    expect(isPermanentInstagramError({ apiCode: code, httpStatus: 400 })).toBe(false);
  });

  it('HTTP 5xx vence o código (190 com 503 é transitório)', () => {
    expect(isPermanentInstagramError({ apiCode: 190, httpStatus: 503 })).toBe(false);
  });

  it('rede, resposta malformada e código desconhecido são transitórios', () => {
    expect(isPermanentInstagramError({ network: true, apiCode: 190 })).toBe(false);
    expect(InstagramApiError.malformed('corpo não é JSON (x)').isPermanent()).toBe(false);
    expect(isPermanentInstagramError({ apiCode: 999, httpStatus: 400 })).toBe(false);
    expect(isPermanentInstagramError({ httpStatus: 400 })).toBe(false);
  });

  it('o is_transient da Meta é ignorado: 100 com is_transient=false é permanente pela tabela', () => {
    const error = InstagramApiError.fromResponse(400, fixture('instagram/error_100_media.json'));
    expect(error.apiCode).toBe(100);
    expect(error.apiSubcode).toBe(2207009);
    expect(error.traceId).toBe('AbT7nQkH2xLp1VdW9sMoEr3');
    expect(error.isPermanent()).toBe(true);
    const transient = InstagramApiError.fromResponse(400, {
      error: { message: 'x', code: 4, is_transient: false },
    });
    expect(transient.isPermanent()).toBe(false);
    expect(transient.isRateLimit()).toBe(true);
  });

  it('corpo sem {"error": {...}} vira "HTTP {status} sem corpo de erro reconhecível", sem código', () => {
    const error = InstagramApiError.fromResponse(400, {
      error_type: 'OAuthException',
      code: 400,
      error_message: 'Invalid code',
    });
    expect(error.message).toBe('Instagram API: HTTP 400 sem corpo de erro reconhecível');
    expect(error.apiCode).toBeNull();
    expect(error.isPermanent()).toBe(false);
    expect(error.actionableMessage()).toBe(
      'O Instagram devolveu um erro inesperado. Tente de novo; se persistir, reconecte a conta.',
    );
  });
});

describe('mensagens acionáveis (avaliadas na ordem do Laravel)', () => {
  it('rede primeiro, mesmo com código', () => {
    expect(instagramActionableMessage({ network: true, apiCode: 190 })).toBe(
      'Não foi possível falar com o Instagram agora. Verifique a conexão e tente de novo em alguns minutos.',
    );
  });

  it('190, 10, rate limit, 24/36', () => {
    expect(instagramActionableMessage({ apiCode: 190 })).toBe(
      'O Instagram não reconhece mais o acesso desta conta. Clique em "Reconectar" e autorize novamente.',
    );
    expect(instagramActionableMessage({ apiCode: 10 })).toBe(
      'A conta do Instagram não concedeu as permissões necessárias. Reconecte e aceite todas as permissões pedidas.',
    );
    for (const code of [4, 17, 32, 613]) {
      expect(instagramActionableMessage({ apiCode: code })).toBe(
        'O Instagram limitou temporariamente as chamadas desta conta. Aguarde cerca de uma hora e tente de novo.',
      );
    }
    for (const code of [24, 36]) {
      expect(instagramActionableMessage({ apiCode: code })).toBe(
        'O Instagram recusou a mídia enviada. Confira formato, proporção e duração e envie um arquivo novo.',
      );
    }
  });

  it('100 com error_user_msg, sem ele e com ele vazio ("()", como o ?? do PHP)', () => {
    expect(instagramActionableMessage({ apiCode: 100, userMessage: 'aspect ratio' })).toBe(
      'O Instagram recusou os dados enviados (aspect ratio). Revise a mídia e a legenda.',
    );
    expect(instagramActionableMessage({ apiCode: 100 })).toBe(
      'O Instagram recusou os dados enviados (parâmetro inválido). Revise a mídia e a legenda.',
    );
    expect(instagramActionableMessage({ apiCode: 100, userMessage: '' })).toBe(
      'O Instagram recusou os dados enviados (). Revise a mídia e a legenda.',
    );
  });

  it('HTTP 5xx sem código conhecido e o caso padrão (com e sem error_user_msg)', () => {
    expect(instagramActionableMessage({ apiCode: 2, httpStatus: 503 })).toBe(
      INSTAGRAM_ACTIONABLE_MESSAGES.unstable,
    );
    expect(instagramActionableMessage({ apiCode: 999, userMessage: 'Algo' })).toBe(
      'O Instagram devolveu um erro inesperado: Algo. Tente de novo; se persistir, reconecte a conta.',
    );
    expect(instagramActionableMessage({ apiCode: 999, userMessage: '' })).toBe(
      'O Instagram devolveu um erro inesperado. Tente de novo; se persistir, reconecte a conta.',
    );
  });

  it('o error_user_msg perde o token antes de chegar à mensagem (INSTAGRAM-387)', () => {
    const token = 'IGAAvazado1234567890';
    const error = InstagramApiError.fromResponse(
      400,
      { error: { message: `bad ${token}`, code: 100, error_user_msg: `use ${token}` } },
      [token],
    );
    expect(error.message).toBe('Instagram API: bad IGAA…7890');
    expect(error.userMessage).toBe('use IGAA…7890');
    expect(error.actionableMessage()).not.toContain(token);
  });
});
