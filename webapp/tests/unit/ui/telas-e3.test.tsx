import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { hasFieldErrors } from '@/components/feedback/field-error-focus';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { portalApprovalsLinkLabel, portalNoCommentsHintFor } from '@/shared/rules/approval-queue';
import { EXPORT_STARTED_COOKIE, exportStartedCookieName } from '@/shared/rules/lgpd';
import { PUSH_MESSAGES, PWA_SHORT_NAME_MAX, pwaShortName } from '@/shared/rules/push';

/**
 * Achados de telas da revisão final (Fase E, passo E3): a recusa com erro de campo, o aviso do
 * topo com uma região viva só, a página "Sem conexão" do service worker, o manifesto do app
 * instalado, os textos do portal por papel e o cookie da exportação por envio.
 */

const ROOT = join(__dirname, '..', '..', '..');

describe('recusa com erro de campo (ARQUITETURA §15, "Erro de campo depois do envio")', () => {
  it('só a recusa com erro em algum campo leva o foco ao campo; o erro geral (`_form`), o sucesso e a recusa sem campo deixam o foco no botão', () => {
    expect(hasFieldErrors({ ok: false, message: 'x', errors: { name: ['Informe o nome.'] } })).toBe(
      true,
    );
    expect(
      hasFieldErrors({
        ok: false,
        message: 'x',
        errors: { _form: ['Limite'], note: ['Descreva o ajuste desejado.'] },
      }),
    ).toBe(true);
    expect(hasFieldErrors({ ok: false, message: 'x', errors: { _form: ['Limite'] } })).toBe(false);
    expect(hasFieldErrors({ ok: false, message: 'x', errors: {} })).toBe(false);
    expect(hasFieldErrors({ ok: false, message: 'x', errors: { name: [] } })).toBe(false);
    expect(hasFieldErrors({ ok: true, message: 'Dados do cliente salvos.' })).toBe(false);
    expect(hasFieldErrors(null)).toBe(false);
    expect(hasFieldErrors(undefined)).toBe(false);
    expect(hasFieldErrors('erro')).toBe(false);
  });
});

describe('aviso do topo (PageFeedbackProvider)', () => {
  it('uma região viva só: o alerta dentro do aria-live sai sem role="status" (o leitor de tela não lê o mesmo texto duas vezes)', () => {
    for (const props of [
      { initial: 'Campanha criada.' },
      { initialError: 'Não foi possível excluir.' },
    ]) {
      const html = renderToStaticMarkup(
        <PageFeedbackProvider {...props}>
          <p>conteúdo</p>
        </PageFeedbackProvider>,
      );
      expect(html).toContain(props.initial ?? props.initialError);
      expect(html.match(/aria-live=/g)).toHaveLength(1);
      expect(html).not.toContain('role="status"');
      expect(html).not.toContain('role="alert"');
    }
  });
});

/** Luminância relativa (WCAG 2.x) de uma cor `#rrggbb`/`#rgb`. */
function luminance(hex: string): number {
  const full =
    hex.length === 4
      ? hex
          .slice(1)
          .split('')
          .map((c) => c + c)
          .join('')
      : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** As variáveis de cor `--nome:#valor` de um trecho de CSS. */
function colors(css: string): Record<string, string> {
  return Object.fromEntries(
    [...css.matchAll(/--([a-z]+):(#[0-9a-f]{3,6})/gi)].map((m) => [m[1], m[2]]),
  );
}

describe('página "Sem conexão" do service worker (public/sw.js)', () => {
  const source = readFileSync(join(ROOT, 'public/sw.js'), 'utf8');
  const html = new Function('self', `${source}; return OFFLINE_HTML;`)({
    addEventListener: () => undefined,
    location: { origin: 'http://localhost' },
  }) as string;

  it('tem saída no app instalado (sem barra nem botão de recarregar): o link "Tentar de novo" para o mesmo endereço, sem JavaScript, e a volta sozinha quando a conexão volta', () => {
    expect(html).toContain('<a class="b" href="">Tentar de novo</a>');
    expect(html).toContain('<title>Sem conexão</title>');
    expect(html).toContain('lang="pt-BR"');
    // Mudou a página: a versão do cache muda junto (o SW novo substitui o velho).
    expect(source).toMatch(/const VERSION = 'v2';/);
  });

  /** Roda o script da página num ambiente falso e devolve o que ele fez. */
  async function runOfflineScript(options: {
    onLine: boolean;
    stored?: { n: number; at: number } | null;
    probe?: Array<'ok' | 'fail' | 'reject'>;
  }) {
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
    const listeners = new Map<string, () => void>();
    const timers: number[] = [];
    let pendingTimer: (() => void) | null = null;
    const session = new Map<string, string>();
    if (options.stored) {
      session.set('recjota:offline-retry', JSON.stringify(options.stored));
    }
    const probes = [...(options.probe ?? [])];
    const requests: Array<{ url: string; method: string; cache: string }> = [];
    const result = { reloads: 0, timers, requests, session };
    const env = {
      localStorage: { getItem: () => null },
      sessionStorage: {
        getItem: (key: string) => session.get(key) ?? null,
        setItem: (key: string, value: string) => session.set(key, value),
      },
      navigator: { onLine: options.onLine },
      fetch: (url: string, init: { method: string; cache: string }) => {
        requests.push({ url, method: init.method, cache: init.cache });
        const outcome = probes.shift() ?? 'reject';
        return outcome === 'reject'
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve({ ok: outcome === 'ok' });
      },
      setTimeout: (fn: () => void, ms: number) => {
        timers.push(ms);
        pendingTimer = fn;
        return timers.length;
      },
      clearTimeout: () => {
        pendingTimer = null;
      },
      location: {
        reload: () => {
          result.reloads += 1;
        },
      },
      addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
      document: { documentElement: { className: '' } },
    };
    new Function(...Object.keys(env), script)(...Object.values(env));
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    return {
      result,
      env,
      online: async () => {
        env.navigator.onLine = true;
        listeners.get('online')?.();
        await flush();
      },
      tick: async () => {
        const fn = pendingTimer;
        pendingTimer = null;
        fn?.();
        await flush();
      },
    };
  }

  it('volta sozinha quando a conexão volta: confere o servidor (HEAD de um arquivo estático, fora do service worker) antes de recarregar, e tenta de novo em 1 s, 2 s, 4 s… até 30 s', async () => {
    // Sem rede ao abrir: espera o aviso do aparelho, sem recarregar nem consultar nada.
    const offline = await runOfflineScript({ onLine: false, probe: ['fail', 'reject', 'ok'] });
    expect(offline.result.timers).toEqual([]);
    expect(offline.result.requests).toEqual([]);
    // A conexão volta, mas o servidor ainda não responde: nada de recarregar em vão.
    await offline.online();
    expect(offline.result.requests).toEqual([
      { url: '/icons/icon-192.png', method: 'HEAD', cache: 'no-store' },
    ]);
    expect(offline.result.reloads).toBe(0);
    expect(offline.result.timers).toEqual([1000]);
    await offline.tick();
    expect(offline.result.reloads).toBe(0);
    expect(offline.result.timers).toEqual([1000, 2000]);
    // Respondeu: recarrega o mesmo endereço e guarda a contagem (para a próxima página, se cair de novo).
    await offline.tick();
    expect(offline.result.reloads).toBe(1);
    expect(JSON.parse(offline.result.session.get('recjota:offline-retry') ?? '{}')).toMatchObject({
      n: 3,
    });

    // Já on-line ao abrir (caiu o caminho até o servidor): tenta sozinha, com a contagem recente
    // guardada (2^4 s = 16 s), sem passar de 30 s.
    const recent = await runOfflineScript({
      onLine: true,
      stored: { n: 4, at: Date.now() - 5_000 },
      probe: ['reject'],
    });
    expect(recent.result.timers).toEqual([16_000]);
    await recent.tick();
    expect(recent.result.timers).toEqual([16_000, 30_000]);
    // Contagem velha (mais de 1 minuto) recomeça do 1 s.
    const old = await runOfflineScript({
      onLine: true,
      stored: { n: 6, at: Date.now() - 120_000 },
    });
    expect(old.result.timers).toEqual([1000]);
  });

  it('contraste de 4,5:1 nos dois temas (texto, texto pequeno e o link), com o tema salvo do app', () => {
    const light = colors(/:root\{([^}]*)\}/.exec(html)?.[1] ?? '');
    const dark = colors(/:root\.d\{([^}]*)\}/.exec(html)?.[1] ?? '');
    expect(Object.keys(light)).toEqual(['bg', 'fg', 'card', 'line', 'muted', 'btn', 'btnfg']);
    expect(Object.keys(dark)).toEqual(Object.keys(light));
    for (const theme of [light, dark] as Array<Record<string, string>>) {
      const c = (a: string, b: string) => contrast(theme[a] ?? '', theme[b] ?? '');
      expect(c('fg', 'card')).toBeGreaterThanOrEqual(4.5);
      expect(c('fg', 'bg')).toBeGreaterThanOrEqual(4.5);
      expect(c('muted', 'card')).toBeGreaterThanOrEqual(4.5);
      expect(c('btnfg', 'btn')).toBeGreaterThanOrEqual(4.5);
      // O botão se destaca do cartão (componente, 3:1).
      expect(c('btn', 'card')).toBeGreaterThanOrEqual(3);
    }
    // O escuro do sistema e o escuro salvo são o mesmo; o claro salvo anula o escuro do sistema.
    expect(html).toContain('@media (prefers-color-scheme:dark){:root:not(.l){');
    expect(html).toContain("localStorage.getItem('recjota:theme')");
  });
});

describe('manifesto do app instalado e avisos bloqueados', () => {
  it('nome curto cortado na última palavra inteira que cabe em 12 caracteres', () => {
    expect(pwaShortName('Agência Demo')).toBe('Agência Demo');
    expect(pwaShortName('Bonsai Studio')).toBe('Bonsai');
    expect(pwaShortName('Bonsai Studio Criativo')).toBe('Bonsai');
    expect(pwaShortName('Agência Lua Nova Marketing')).toBe('Agência Lua');
    expect(pwaShortName('  Agência   Sol  ')).toBe('Agência Sol');
    // Primeira palavra maior que o limite: cortada nela mesma.
    expect(pwaShortName('Comunicaçãointegrada Ltda')).toBe('Comunicaçãoi');
    for (const name of ['Bonsai Studio', 'Comunicaçãointegrada Ltda', 'Agência Lua Nova']) {
      expect([...pwaShortName(name)].length).toBeLessThanOrEqual(PWA_SHORT_NAME_MAX);
    }
  });

  it('o manifesto usa o nome curto e não fixa a orientação (o app gira com o aparelho)', () => {
    const manifest = readFileSync(join(ROOT, 'src/app/manifest.ts'), 'utf8');
    expect(manifest).toContain('short_name: pwaShortName(branding.name)');
    expect(manifest).not.toMatch(/orientation:/);
  });

  it('avisos bloqueados: o caminho no navegador e no app instalado na Tela de Início (que não tem barra de endereço)', () => {
    expect(PUSH_MESSAGES.blocked).toContain('Os avisos estão bloqueados para este site.');
    expect(PUSH_MESSAGES.blocked).toContain(
      'cadeado ao lado do endereço › Notificações › Permitir',
    );
    expect(PUSH_MESSAGES.blocked).toContain('no app instalado na Tela de Início');
    expect(PUSH_MESSAGES.blocked).toContain('ajustes do aparelho');
    expect(PUSH_MESSAGES.blocked).not.toContain('recarregue a página');
  });
});

describe('portal: textos por quem decide e pelo que há para decidir', () => {
  it('estado vazio dos comentários: o caminho para decidir só para quem decide este post agora', () => {
    expect(portalNoCommentsHintFor(true)).toBe(
      'Escreva abaixo para falar com a equipe. Para aprovar, pedir ajustes ou reprovar, use Aprovações.',
    );
    expect(portalNoCommentsHintFor(false)).toBe('Escreva abaixo para falar com a equipe.');
  });

  it('"Decidir em Aprovações" só com o que decidir agora; senão "Ver em Aprovações"', () => {
    expect(portalApprovalsLinkLabel(true)).toBe('Decidir em Aprovações');
    expect(portalApprovalsLinkLabel(false)).toBe('Ver em Aprovações');
  });
});

describe('exportação LGPD em duas abas', () => {
  it('um cookie por envio: o nome leva o valor da página', () => {
    const nonce = 'pagina_Ab-12_cd34EF56';
    expect(exportStartedCookieName(nonce)).toBe(`${EXPORT_STARTED_COOKIE}_${nonce}`);
    expect(exportStartedCookieName(nonce)).not.toBe(exportStartedCookieName(`${nonce}x`));
    // Nome de cookie válido (token da RFC 6265): só letras, dígitos, `-` e `_`.
    expect(exportStartedCookieName(nonce)).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
