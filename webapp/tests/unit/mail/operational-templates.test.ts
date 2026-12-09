import { describe, expect, it } from 'vitest';
import type { AgencyBranding } from '@/server/mail/branding';
import { renderMail } from '@/server/mail/render';
import { mailTemplates } from '@/server/mail/templates/definitions';

/**
 * Os sete e-mails operacionais (passo D3; disparo nas Fases C e D): assunto,
 * título, textos e botões do Laravel (`resources/views/mail/*.blade.php`),
 * datas no fuso do cliente, texto do sistema literal (sem Markdown), as duas
 * partes (HTML e texto), a moldura da agência (cabeçalho com o link do
 * sistema e o rodapé em pt-BR com o ano) e o anexo do relatório.
 */

const BRANDING: AgencyBranding = {
  name: 'Agência Sol',
  primaryColor: '#FF6600',
  supportEmail: 'contato@sol.test',
};
const NOW = new Date('2026-12-09T12:00:00.000Z');
const SP = 'America/Sao_Paulo';

describe('e-mails operacionais (APROVACAO-163 a APROVACAO-182)', () => {
  it('"Post publicado": com e sem permalink, data no fuso do cliente e "sem data" (APROVACAO-163)', () => {
    const mail = renderMail(
      'post-published',
      {
        clientName: 'Acme Café',
        account: '@acmecafe',
        scheduledAt: '2026-03-15T21:00:00.000Z',
        timezone: SP,
        permalink: 'https://www.instagram.com/p/ABC123/',
        postUrl: 'http://localhost:3000/painel/posts/01J',
      },
      BRANDING,
      { now: NOW },
    );
    expect(mail.subject).toBe('Post publicado — Acme Café');
    expect(mail.html).toContain('Post publicado em @acmecafe');
    expect(mail.html).toContain(
      '<strong>Acme Café</strong> agendado para 15/03/2026 18:00 já está no ar.',
    );
    expect(mail.html).toContain('href="https://www.instagram.com/p/ABC123/"');
    expect(mail.html).toContain('Ver no Instagram');
    expect(mail.html).toContain('Abrir no painel');
    expect(mail.text).toContain('Ver no Instagram: https://www.instagram.com/p/ABC123/');
    expect(mail.text).toContain('Abrir no painel: http://localhost:3000/painel/posts/01J');
    expect(mail.attachments).toEqual([]);

    const noLink = renderMail(
      'post-published',
      {
        clientName: 'Acme Café',
        account: 'conta',
        scheduledAt: null,
        timezone: SP,
        permalink: null,
        postUrl: 'http://localhost:3000/painel/posts/01J',
      },
      BRANDING,
      { now: NOW },
    );
    expect(noLink.html).toContain('Post publicado em conta');
    expect(noLink.text).toContain('agendado para sem data já está no ar.');
    expect(noLink.html).not.toContain('Ver no Instagram');
    expect(noLink.text).toContain(
      'O link público ainda não foi disponibilizado pelo Instagram; ele aparece no painel assim que existir.',
    );
  });

  it('"Post não publicado": etapa, motivo literal e o que fazer (APROVACAO-166)', () => {
    const mail = renderMail(
      'post-publish-failed',
      {
        clientName: 'Acme Café',
        account: '@acmecafe',
        scheduledAt: '2026-03-15T21:00:00.000Z',
        timezone: SP,
        stageLabel: 'Criação do container',
        reason: 'A mídia **não** é aceita.\n<b>Envie</b> outra.',
        postUrl: 'http://localhost:3000/painel/posts/01J',
      },
      BRANDING,
      { now: NOW },
    );
    expect(mail.subject).toBe('Post não publicado — Acme Café');
    expect(mail.html).toContain('Um post de Acme Café não foi publicado');
    expect(mail.html).toContain(
      'O post agendado para <strong>15/03/2026 18:00</strong> na conta <strong>@acmecafe</strong> falhou na etapa <em>Criação do container</em> e o sistema <strong>não vai tentar de novo sozinho</strong>.',
    );
    expect(mail.html).toContain('A mídia **não** é aceita.\n&lt;b&gt;Envie&lt;/b&gt; outra.');
    expect(mail.html).toContain('Abrir o post');
    expect(mail.text).toContain(
      'Depois de corrigir a causa, reagende o post no painel para que ele volte para a fila.',
    );
  });

  it('"Post adiado por limite": limite, horários e "indisponível" sem data nova (APROVACAO-169)', () => {
    const mail = renderMail(
      'post-rescheduled-by-quota',
      {
        clientName: 'Acme Café',
        account: '@acmecafe',
        previousAt: '2026-03-15T21:00:00.000Z',
        newAt: null,
        timezone: SP,
        limit: 50,
        postUrl: 'http://localhost:3000/painel/posts/01J',
      },
      BRANDING,
      { now: NOW },
    );
    expect(mail.subject).toBe('Post adiado por limite do Instagram — Acme Café');
    expect(mail.html).toContain('Post adiado: @acmecafe atingiu o limite do Instagram');
    expect(mail.text).toContain(
      'O Instagram permite no máximo 50 publicações por conta a cada 24 horas, e a conta @acmecafe (Acme Café) já usou todas.',
    );
    expect(mail.text).toContain(
      'O post que sairia em 15/03/2026 18:00 foi reagendado automaticamente para indisponível, o primeiro horário em que há garantia de vaga.',
    );
    expect(mail.html).toContain('Ver o post');
  });

  it('"Reconecte o Instagram" e "Reconecte a nuvem" (com e sem cliente) (APROVACAO-172, APROVACAO-175)', () => {
    const instagram = renderMail(
      'social-account-expired',
      {
        clientName: 'Acme Café',
        account: '@acmecafe',
        reason: 'O Instagram não reconhece mais o acesso desta conta.',
        clientUrl: 'http://localhost:3000/painel/clientes/01C',
      },
      BRANDING,
      { now: NOW },
    );
    expect(instagram.subject).toBe('Reconecte o Instagram de Acme Café');
    expect(instagram.html).toContain('O Instagram de Acme Café precisa ser reconectado');
    expect(instagram.html).toContain('<strong>não serão publicados</strong>');
    expect(instagram.html).toContain('Reconectar agora');
    expect(instagram.text).toContain('Leva menos de um minuto.');

    const cloud = renderMail(
      'cloud-connection-expired',
      {
        providerLabel: 'Google Drive',
        clientName: null,
        connectionLabel: 'midia@acme.test',
        reason: 'O provedor não reconhece mais o acesso desta conexão.',
        url: 'http://localhost:3000/painel',
      },
      BRANDING,
      { now: NOW },
    );
    expect(cloud.subject).toBe('Reconecte o Google Drive de um cliente');
    expect(cloud.html).toContain('O Google Drive de um cliente precisa ser reconectado');
    expect(cloud.html).toContain(
      'A conexão com a conta <strong>midia@acme.test</strong> perdeu o acesso.',
    );
    expect(cloud.text).toContain('Os arquivos já importados continuam na biblioteca.');
  });

  it('"Relatório do mês": assunto, botão e o PDF como anexo (APROVACAO-178)', () => {
    const mail = renderMail(
      'monthly-report-ready',
      {
        periodLabel: 'Setembro/2026',
        clientName: 'Acme Café',
        reportsUrl: 'http://localhost:3000/portal/relatorios',
        attachment: {
          storagePath: 'clients/1/relatorios/relatorio.pdf',
          filename: 'relatorio-2026-09-acme-cafe.pdf',
        },
      },
      BRANDING,
      { now: NOW },
    );
    expect(mail.subject).toBe('Relatório de Setembro/2026 — Acme Café');
    expect(mail.html).toContain('Ver relatórios');
    expect(mail.text).toContain('mostra "indisponível" em vez de estimar.');
    expect(mail.attachments).toEqual([
      {
        storagePath: 'clients/1/relatorios/relatorio.pdf',
        filename: 'relatorio-2026-09-acme-cafe.pdf',
        contentType: 'application/pdf',
      },
    ]);
  });

  it('"Alerta do sistema": assunto com a agência, mensagem e ação literais, aviso das 12 h (APROVACAO-182)', () => {
    const mail = renderMail(
      'system-alert',
      {
        title: '2 job(s) da fila falharam',
        message: '2 job(s) falharam na fila desde o último batimento.',
        action: 'Abra Configurações → Saúde do sistema.',
        url: 'http://localhost:3000/painel/configuracoes',
      },
      BRANDING,
      { now: NOW },
    );
    expect(mail.subject).toBe('[Agência Sol] 2 job(s) da fila falharam');
    expect(mail.html).toContain('Abrir a saúde do sistema');
    expect(mail.text).toContain(
      'Este aviso é enviado no máximo uma vez a cada 12 horas por tipo de problema.',
    );
  });

  it('moldura: cabeçalho com o link do sistema, rodapé "© {ano} {agência}." em pt-BR, HTML e texto, botão na cor da agência e nenhum é sensível (APROVACAO-150, APROVACAO-320)', () => {
    const mail = renderMail(
      'post-published',
      {
        clientName: 'Acme',
        account: '@acme',
        scheduledAt: null,
        timezone: 'UTC',
        permalink: null,
        postUrl: 'http://localhost:3000/painel/posts/01J',
      },
      BRANDING,
      { now: NOW },
    );
    expect(mail.html).toMatch(/<a href="http:\/\/localhost:3000"[^>]*>Agência Sol<\/a>/);
    expect(mail.html).toContain('© 2026 Agência Sol.');
    expect(mail.html).toContain('contato@sol.test');
    expect(mail.html).not.toContain('All rights reserved');
    expect(mail.html).toContain('background-color:#FF6600');
    expect(mail.text.length).toBeGreaterThan(0);
    for (const name of [
      'post-published',
      'post-publish-failed',
      'post-rescheduled-by-quota',
      'social-account-expired',
      'cloud-connection-expired',
      'monthly-report-ready',
      'system-alert',
    ] as const) {
      expect(mailTemplates[name].sensitive).toBe(false);
    }
  });
});
