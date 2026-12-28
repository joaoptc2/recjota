import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * O `request>uri regexp` do bloco `log_sem_segredos` do docker/Caddyfile (ARQUITETURA §10 e §36),
 * aplicado aqui com o motor do JavaScript: a expressão só usa o que o RE2 do Caddy e o JavaScript
 * leem igual (grupos `(?:…)`, classes `[^?]`, âncoras; `$1$2` com grupo vazio vira nada nos dois).
 * O teste com o Caddy de verdade é o scripts/check-caddy-logs.sh (CI, job docker), que também
 * passa a pedir `//galeria/SEGREDO`.
 *
 * Revisão adversarial da Fase 2, G13-09: o Next atende `//galeria/<token>` (308 para
 * `/galeria/<token>`), e a expressão antiga, ancorada em uma barra só, deixava o token em claro.
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
const caddyfile = readFileSync(`${root}docker/Caddyfile`, 'utf8');

function uriRule(): { pattern: RegExp; replacement: string } {
  const match = caddyfile.match(/request>uri regexp "([^"]+)" "([^"]+)"/);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error('regra request>uri regexp não encontrada no Caddyfile');
  }
  return { pattern: new RegExp(match[1]), replacement: match[2] };
}

function redact(uri: string): string {
  const { pattern, replacement } = uriRule();
  return uri.replace(pattern, replacement);
}

describe('Caddyfile: log de acesso sem os tokens do caminho (log_sem_segredos)', () => {
  it('redige o token das rotas por token, com uma barra no começo', () => {
    expect(redact('/galeria/AAAA1111')).toBe('/galeria/[REDACTED]');
    expect(redact('/galeria/s/01J0000000000000000000SEG0/baixar/X')).toBe('/galeria/[REDACTED]');
    expect(redact('/convite/SEGREDO?x=1')).toBe('/convite/[REDACTED]');
    expect(redact('/aprovar/lote/SEGREDO')).toBe('/aprovar/lote/[REDACTED]');
    expect(redact('/api/oauth/instagram/callback?code=SEGREDO')).toBe(
      '/api/oauth/instagram/callback?[REDACTED]',
    );
    expect(redact('/primeiro-acesso?chave=SEGREDO')).toBe('/primeiro-acesso?[REDACTED]');
  });

  it('também com barras repetidas no começo (o Next atende e redireciona) (G13-09)', () => {
    expect(redact('//galeria/AAAA1111')).toBe('/galeria/[REDACTED]');
    expect(redact('///galeria/s/PESSOA/midia/ITEM/prova')).toBe('/galeria/[REDACTED]');
    expect(redact('//convite/SEGREDO')).toBe('/convite/[REDACTED]');
    expect(redact('//m/SEGREDO.jpg')).toBe('/m/[REDACTED]');
    expect(redact('//api/webhooks/instagram?hub.verify_token=SEGREDO')).toBe(
      '/api/webhooks/instagram?[REDACTED]',
    );
    expect(redact('//primeiro-acesso?chave=SEGREDO')).toBe('/primeiro-acesso?[REDACTED]');
  });

  it('redige os links do comercial: orçamento, contrato e verificação (passo C2)', () => {
    expect(redact('/orcamento/AAAA1111')).toBe('/orcamento/[REDACTED]');
    expect(redact('/orcamento/AAAA1111/pdf')).toBe('/orcamento/[REDACTED]');
    expect(redact('/contrato/BBBB2222?x=1')).toBe('/contrato/[REDACTED]');
    expect(redact('/verificar/ABCD-EFGH-JKMN-PQRS')).toBe('/verificar/[REDACTED]');
    expect(redact('//orcamento/AAAA1111')).toBe('/orcamento/[REDACTED]');
    expect(redact('/api/anexos/enviar?alvo=quote_acceptance&id=01J0')).toBe(
      '/api/anexos/enviar?[REDACTED]',
    );
    // A página de digitar o código (sem nada depois) e as telas do painel ficam como estão.
    for (const uri of ['/verificar', '/painel/comercial/orcamentos/01J0000000000000000000ABCD']) {
      expect(redact(uri)).toBe(uri);
    }
    const script = readFileSync(`${root}scripts/check-caddy-logs.sh`, 'utf8');
    for (const prefix of ['/orcamento/', '/contrato/', '/verificar/']) {
      expect(script).toContain(`"uri":"${prefix}[REDACTED]"`);
    }
  });

  it('redige o link de cobrança e o arquivo dele (passo F4-6)', () => {
    expect(redact('/pagar/AAAA1111')).toBe('/pagar/[REDACTED]');
    expect(redact('/pagar/AAAA1111/arquivo/01J0000000000000000000ABCD')).toBe('/pagar/[REDACTED]');
    expect(redact('//pagar/AAAA1111?x=1')).toBe('/pagar/[REDACTED]');
    for (const uri of ['/pagar', '/portal/pagamentos/01J0000000000000000000ABCD']) {
      expect(redact(uri)).toBe(uri);
    }
    const script = readFileSync(`${root}scripts/check-caddy-logs.sh`, 'utf8');
    expect(script).toContain('"uri":"/pagar/[REDACTED]"');
    expect(script).toContain('"/pagar/SEGREDO');
  });

  it('não mexe no que não tem segredo', () => {
    for (const uri of ['/painel', '/painel/galerias/01J0000000000000000000ABCD', '/', '//painel']) {
      expect(redact(uri)).toBe(uri);
    }
  });

  it('o script do CI pede a variante com duas barras', () => {
    const script = readFileSync(`${root}scripts/check-caddy-logs.sh`, 'utf8');
    expect(script).toContain('"//galeria/SEGREDO');
  });
});
