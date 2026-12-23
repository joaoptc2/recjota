import { BrandLogo, BrandMark } from '@/components/brand/brand-mark';
import { SITE, siteCnpjLine, whatsappLink } from '@/shared/site';
import { RecTimecode } from './rec-timecode';

/**
 * Página inicial da RecJota (recjota.com.br). Identidade do brand book v1.0: o topo é
 * um visor de câmera (os colchetes do símbolo viram a moldura, com "REC" e timecode);
 * o resto é editorial silencioso, em papel, alinhado à esquerda. Sem imagem externa
 * nem fonte de terceiros: tudo sai do próprio app.
 */

const SERVICES = [
  {
    title: 'Gravação',
    text: 'Foto e vídeo no seu consultório, com roteiro pronto antes de ligar a câmera e equipe que respeita a rotina de atendimento.',
  },
  {
    title: 'Edição',
    text: 'Reels, cortes e carrosséis no ritmo de cada rede, com legenda, trilha e identidade visual consistentes de um mês para o outro.',
  },
  {
    title: 'Amplificação',
    text: 'Calendário mensal, gestão do perfil e um relatório que mostra o que funcionou e o que muda no próximo mês.',
  },
] as const;

const STEPS = [
  {
    title: 'Conversa e diagnóstico',
    text: 'Entendemos sua especialidade, quem você atende e o que precisa ser dito, e o que não pode ser.',
  },
  {
    title: 'Roteiro e calendário',
    text: 'O mês inteiro planejado: cada post descrito, com data, formato e o que vai ser gravado.',
  },
  {
    title: 'Gravação',
    text: 'No seu consultório, em datas combinadas com a sua agenda.',
  },
  {
    title: 'Edição e aprovação',
    text: 'Você recebe os posts e as fotos no celular e aprova ou pede ajuste com um toque.',
  },
  {
    title: 'Publicação e relatório',
    text: 'Publicamos nas datas combinadas e fechamos o mês com os resultados.',
  },
] as const;

const PORTAL_FEATURES = [
  'O calendário do mês, post por post',
  'Aprovação pelo celular, sem senha para decorar',
  'Galerias de fotos com marca d’água para escolher as suas favoritas',
  'Histórico de cada ajuste e de cada aprovação',
] as const;

function ViewfinderCorners() {
  const corner = 'pointer-events-none absolute size-8 border-paper/50 sm:size-12';
  return (
    <div aria-hidden="true">
      <span className={`${corner} top-4 left-4 border-t-2 border-l-2 sm:top-6 sm:left-6`} />
      <span className={`${corner} top-4 right-4 border-t-2 border-r-2 sm:top-6 sm:right-6`} />
      <span className={`${corner} right-4 bottom-4 border-r-2 border-b-2 sm:right-6 sm:bottom-6`} />
      <span className={`${corner} bottom-4 left-4 border-b-2 border-l-2 sm:bottom-6 sm:left-6`} />
    </div>
  );
}

const CTA_BASE =
  'inline-flex min-h-12 items-center justify-center rounded-md px-6 text-[0.95rem] font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-rec';

export function Landing({ clientAreaUrl, year }: { clientAreaUrl: string; year: number }) {
  // Sem CNPJ cadastrado em SITE (o do material da marca não fecha o dígito), a linha não aparece.
  const cnpjLine = siteCnpjLine();
  const talk = whatsappLink(
    'Olá! Vim pelo site e quero conversar sobre o marketing do meu consultório.',
  );

  return (
    <div className="bg-paper font-sans text-ink">
      <header className="relative isolate flex min-h-[100svh] flex-col bg-ink text-paper">
        <ViewfinderCorners />
        <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col px-8 pt-9 pb-12 sm:px-14 sm:pt-12 lg:px-20">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
            <BrandLogo className="text-paper" descriptor />
            <RecTimecode />
          </div>

          <div className="mt-auto pt-20">
            <h1 className="max-w-[13ch] font-display text-[clamp(2.75rem,9.5vw,8.75rem)] leading-[0.9] font-bold tracking-[-0.045em] text-paper">
              {SITE.tagline}
            </h1>
            <div className="mt-10 grid items-end gap-8 lg:mt-14 lg:grid-cols-12">
              <p className="max-w-[44ch] text-lg leading-relaxed text-paper/75 lg:col-span-6">
                Marketing médico em Recife. Gravamos, editamos e cuidamos das redes de médicos e
                clínicas, com roteiro ético e aprovação no seu celular.
              </p>
              <div className="flex flex-wrap gap-3 lg:col-span-6 lg:justify-end">
                <a href={talk} className={`${CTA_BASE} bg-paper text-ink hover:bg-white`}>
                  Conversar no WhatsApp
                </a>
                <a
                  href={clientAreaUrl}
                  className={`${CTA_BASE} text-paper ring-1 ring-paper/35 ring-inset hover:bg-paper/10`}
                >
                  Área do cliente
                </a>
              </div>
            </div>
          </div>
        </div>
      </header>

      <main>
        <section aria-labelledby="servicos" className="border-b border-ink/15">
          <div className="mx-auto grid max-w-7xl gap-14 px-8 py-24 sm:px-14 lg:grid-cols-12 lg:px-20 lg:py-36">
            <h2
              id="servicos"
              className="font-display text-[clamp(2.25rem,5vw,3.75rem)] leading-[0.95] font-bold tracking-[-0.035em] lg:col-span-4"
            >
              Do consultório ao feed.
            </h2>
            <ul className="grid gap-12 sm:grid-cols-3 sm:gap-8 lg:col-span-8">
              {SERVICES.map((service) => (
                <li key={service.title} className="border-t-2 border-ink pt-6">
                  <h3 className="font-display text-2xl font-semibold tracking-[-0.02em]">
                    {service.title}
                  </h3>
                  <p className="mt-3 leading-relaxed text-slate-600">{service.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section aria-labelledby="processo">
          <div className="mx-auto grid max-w-7xl gap-14 px-8 py-24 sm:px-14 lg:grid-cols-12 lg:px-20 lg:py-36">
            <div className="lg:col-span-4">
              <h2
                id="processo"
                className="font-display text-[clamp(2.25rem,5vw,3.75rem)] leading-[0.95] font-bold tracking-[-0.035em] lg:sticky lg:top-16"
              >
                Um mês com a RecJota.
              </h2>
            </div>
            <ol className="lg:col-span-8">
              {STEPS.map((step, index) => (
                <li
                  key={step.title}
                  className="grid gap-2 border-t border-ink/20 py-7 last:border-b sm:grid-cols-[5rem_1fr_1.4fr] sm:gap-6"
                >
                  <span className="font-mono text-sm text-brand-600 tabular-nums">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <h3 className="font-display text-xl font-semibold tracking-[-0.015em]">
                    {step.title}
                  </h3>
                  <p className="leading-relaxed text-slate-600">{step.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="etica" className="bg-ink text-paper">
          <div className="mx-auto grid max-w-7xl gap-12 px-8 py-24 sm:px-14 lg:grid-cols-12 lg:px-20 lg:py-36">
            <h2
              id="etica"
              className="font-display text-[clamp(2.25rem,5.5vw,4.5rem)] leading-[0.95] font-bold tracking-[-0.04em] lg:col-span-7"
            >
              Publicidade médica tem regra. A gente grava dentro dela.
            </h2>
            <div className="space-y-5 text-lg leading-relaxed text-paper/75 lg:col-span-5 lg:pt-3">
              <p>
                Roteiros, legendas e imagens seguem a Resolução CFM nº 2.336/2023 antes de chegar à
                câmera.
              </p>
              <p>
                Imagem de paciente só entra com autorização por escrito, e os dados de quem você
                atende ficam protegidos conforme a LGPD.
              </p>
            </div>
          </div>
        </section>

        <section aria-labelledby="area-do-cliente" className="border-b border-ink/15">
          <div className="mx-auto grid max-w-7xl items-center gap-16 px-8 py-24 sm:px-14 lg:grid-cols-12 lg:px-20 lg:py-36">
            <div className="lg:col-span-6">
              <h2
                id="area-do-cliente"
                className="font-display text-[clamp(2.25rem,5vw,3.75rem)] leading-[0.95] font-bold tracking-[-0.035em]"
              >
                Aprovar o mês leva minutos.
              </h2>
              <p className="mt-6 max-w-[46ch] text-lg leading-relaxed text-slate-600">
                Na área do cliente você vê tudo o que vai ao ar antes de ir ao ar e decide do
                celular, entre um atendimento e outro.
              </p>
              <ul className="mt-8 space-y-3">
                {PORTAL_FEATURES.map((feature) => (
                  <li key={feature} className="flex gap-3 leading-relaxed">
                    <span
                      aria-hidden="true"
                      className="mt-2.5 size-1.5 shrink-0 rounded-full bg-rec"
                    />
                    {feature}
                  </li>
                ))}
              </ul>
              <a
                href={clientAreaUrl}
                className={`${CTA_BASE} mt-10 bg-ink text-paper hover:bg-slate-800`}
              >
                Entrar na área do cliente
              </a>
            </div>

            <figure className="lg:col-span-5 lg:col-start-8">
              <div
                aria-hidden="true"
                className="mx-auto max-w-sm rounded-lg border border-ink/15 bg-white p-4"
              >
                <div className="flex items-center justify-between font-mono text-[0.65rem] tracking-[0.16em] text-slate-600">
                  <span>REELS</span>
                  <span>QUI 15 JAN</span>
                </div>
                <div className="relative mt-3 flex aspect-[4/5] items-center justify-center rounded bg-ink text-paper">
                  <BrandMark className="size-16 text-paper/70" />
                  <span className="absolute right-3 bottom-3 font-mono text-[0.65rem] tracking-[0.16em] text-paper/80">
                    00:00:28:12
                  </span>
                </div>
                <div className="mt-4 space-y-2">
                  <span className="block h-2 w-11/12 rounded-full bg-slate-200" />
                  <span className="block h-2 w-8/12 rounded-full bg-slate-200" />
                </div>
                <div className="mt-5 grid grid-cols-2 gap-2 text-sm font-semibold">
                  <span className="rounded-md bg-ink py-2.5 text-center text-paper">Aprovar</span>
                  <span className="rounded-md py-2.5 text-center ring-1 ring-ink/25 ring-inset">
                    Pedir ajuste
                  </span>
                </div>
              </div>
              <figcaption className="mt-4 text-center text-sm text-slate-600">
                Exemplo de post esperando a sua aprovação.
              </figcaption>
            </figure>
          </div>
        </section>
      </main>

      <footer className="bg-ink text-paper">
        <div className="mx-auto max-w-7xl px-8 pt-24 pb-10 sm:px-14 lg:px-20 lg:pt-32">
          <h2 className="max-w-[16ch] font-display text-[clamp(2.25rem,6vw,5rem)] leading-[0.95] font-bold tracking-[-0.04em]">
            Vamos gravar a sua presença?
          </h2>
          <div className="mt-12 flex flex-wrap gap-3">
            <a href={talk} className={`${CTA_BASE} bg-paper text-ink hover:bg-white`}>
              Conversar no WhatsApp
            </a>
            <a
              href={`mailto:${SITE.email}`}
              className={`${CTA_BASE} text-paper ring-1 ring-paper/35 ring-inset hover:bg-paper/10`}
            >
              {SITE.email}
            </a>
          </div>

          <div className="mt-24 flex flex-col gap-6 border-t border-paper/15 pt-8 text-sm text-paper/70 sm:flex-row sm:items-end sm:justify-between">
            <BrandLogo className="text-paper" />
            <address className="not-italic sm:text-right">
              <span className="block">{SITE.legalName}</span>
              {cnpjLine !== null && <span className="block">{cnpjLine}</span>}
              <span className="block">
                {SITE.city}, {SITE.phoneDisplay}
              </span>
              <span className="mt-2 block text-paper/60">© {year}</span>
            </address>
          </div>
        </div>
      </footer>
    </div>
  );
}
