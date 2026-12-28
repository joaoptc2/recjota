'use client';

import { Fragment, useEffect, useId, useRef, useState } from 'react';
import type { GalleryFormState } from '@/app/_actions/galleries';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Input, Select } from '@/components/ui/form';
import { useImageFallback } from '@/components/ui/image-fallback';
import { SubmitButton } from '@/components/ui/submit-button';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import {
  GALLERY_MESSAGES,
  WATERMARK_LIMITS,
  WATERMARK_SIZE_LABELS,
  WATERMARK_SIZES,
  type WatermarkConfig,
  type WatermarkSize,
} from '@/shared/rules/galleries';
import { WATERMARK_FORM_NAMES as W } from '@/shared/schemas/galleries';

type State = GalleryFormState;

/** Espera depois do último ajuste antes de pedir a prévia (o servidor limita 30 a cada 10 min). */
const PREVIEW_DELAY_MS = 900;

const FONT_SIZE: Record<WatermarkSize, string> = { sm: 'text-xs', md: 'text-sm', lg: 'text-lg' };
const LOGO_WIDTH: Record<WatermarkSize, string> = { sm: 'w-1/5', md: 'w-1/3', lg: 'w-1/2' };

/**
 * "Marca d'água" (F.2.1-C, também em Configurações › Galerias): Tipo (Texto / Logo da agência),
 * Texto (até 40 caracteres), Opacidade (10–60%), Tamanho (Pequeno/Médio/Grande) e, na galeria,
 * "Marcar também as miniaturas da grade". A prévia acompanha os ajustes: na galeria, a foto de
 * verdade com a marca montada pelo servidor (sem gravar); no padrão da agência, um esboço na
 * tela. O aviso fixo diz que a marca dificulta, mas não impede prints.
 */
export const WatermarkForm = withActionConnection(function WatermarkForm({
  action,
  initial,
  onGrid,
  lockVersion,
  logo,
  logoUrl,
  preview,
  submitLabel,
  note,
  connection,
}: {
  action: (state: State, formData: FormData) => Promise<State>;
  initial: WatermarkConfig;
  /** Na galeria: o valor de "Marcar também as miniaturas"; no padrão: `null` (sem a caixa). */
  onGrid: boolean | null;
  lockVersion?: number;
  /** Logo da marca d'água da agência (sem logo, "Logo da agência" fica indisponível). */
  logo: { sha256: string } | null;
  /** Endereço do logo para o esboço (só no padrão, para quem gerencia as configurações). */
  logoUrl?: string;
  /** Prévia de verdade numa foto da galeria (nula sem foto ou no padrão). */
  preview: { galleryUlid: string; itemUlid: string } | null;
  submitLabel: string;
  note: string;
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(connection, action, null, {
    messages: FORM_CONNECTION_MESSAGES,
  });
  const { state, formAction } = connected;
  const show = usePageFeedback();
  const handled = useRef<State>(null);
  const prefix = useId();

  const initialText = initial.kind === 'text' ? initial.text : '';
  const [kind, setKind] = useState<'text' | 'logo'>(
    initial.kind === 'logo' && logo !== null ? 'logo' : 'text',
  );
  const [text, setText] = useState(fieldValue(state, W.text) ?? initialText);
  const [opacity, setOpacity] = useState(Math.round(initial.opacity * 100));
  const [size, setSize] = useState<WatermarkSize>(initial.size);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (state === null || state === handled.current) {
      return;
    }
    handled.current = state;
    if (state.ok) {
      show(state);
    }
  }, [state, show]);

  const config: WatermarkConfig | null =
    kind === 'logo'
      ? logo === null
        ? null
        : { kind: 'logo', logoSha256: logo.sha256, opacity: opacity / 100, size }
      : text.trim() === ''
        ? null
        : { kind: 'text', text: text.trim(), opacity: opacity / 100, size };
  const configJson = config === null ? null : JSON.stringify(config);

  useEffect(() => {
    if (preview === null || configJson === null) {
      setPreviewUrl(null);
      return;
    }
    const timer = setTimeout(() => {
      setPreviewUrl(
        GALLERY_ROUTES.watermarkPreview(preview.galleryUlid, preview.itemUlid, configJson),
      );
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [preview, configJson]);

  const id = (name: string) => `${prefix}-${name}`;
  const errorsOf = (name: string) => fieldErrors(state, name) ?? [];
  const formKey = JSON.stringify(state !== null && !state.ok ? state.values : (state?.ok ?? 0));

  return (
    <form
      action={formAction}
      onSubmit={connected.onSubmit}
      className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2"
      noValidate
      data-testid="watermark-form"
    >
      <div className="flex min-w-0 flex-col gap-4">
        <FormAlerts
          state={state !== null && !state.ok ? state : null}
          fields={[W.kind, W.text, W.opacity, W.size, W.logoSha256]}
          className=""
        />
        {lockVersion !== undefined && (
          <input type="hidden" name={W.lockVersion} value={lockVersion} />
        )}
        <fieldset className="min-w-0">
          <legend className="label">Tipo</legend>
          <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:gap-4">
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="radio"
                name={W.kind}
                value="text"
                className="size-4"
                checked={kind === 'text'}
                onChange={() => setKind('text')}
              />
              Texto
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="radio"
                name={W.kind}
                value="logo"
                className="size-4"
                checked={kind === 'logo'}
                disabled={logo === null}
                onChange={() => setKind('logo')}
              />
              Logo da agência
            </label>
          </div>
          {logo === null && (
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
              Para usar o logo, envie o logo da marca d'água em Configurações › Galerias.
            </p>
          )}
        </fieldset>
        {logo !== null && <input type="hidden" name={W.logoSha256} value={logo.sha256} />}
        <Fragment key={formKey}>
          {kind === 'text' && (
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={id(W.text)} className="label">
                Texto
              </label>
              <Input
                id={id(W.text)}
                name={W.text}
                value={text}
                maxLength={WATERMARK_LIMITS.textMax}
                onChange={(event) => setText(event.target.value)}
                aria-invalid={errorsOf(W.text).length > 0 || undefined}
                aria-describedby={errorsOf(W.text).length > 0 ? `${id(W.text)}-error` : undefined}
                autoComplete="off"
              />
              {errorsOf(W.text).length > 0 && (
                <p id={`${id(W.text)}-error`} className="text-sm text-rose-700 dark:text-rose-300">
                  {errorsOf(W.text)[0]}
                </p>
              )}
            </div>
          )}
        </Fragment>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={id(W.opacity)} className="label">
            Opacidade: <span className="font-mono tabular-nums">{opacity}%</span>
          </label>
          <input
            id={id(W.opacity)}
            type="range"
            name={W.opacity}
            min={Math.round(WATERMARK_LIMITS.opacityMin * 100)}
            max={Math.round(WATERMARK_LIMITS.opacityMax * 100)}
            step={5}
            value={opacity}
            aria-valuetext={`${opacity}%`}
            onChange={(event) => setOpacity(Number(event.target.value))}
            className="h-11 w-full accent-brand-600"
          />
          {errorsOf(W.opacity).length > 0 && (
            <p className="text-sm text-rose-700 dark:text-rose-300">{errorsOf(W.opacity)[0]}</p>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={id(W.size)} className="label">
            Tamanho
          </label>
          <Select
            id={id(W.size)}
            name={W.size}
            value={size}
            onChange={(event) => setSize(event.target.value as WatermarkSize)}
          >
            {WATERMARK_SIZES.map((value) => (
              <option key={value} value={value}>
                {WATERMARK_SIZE_LABELS[value]}
              </option>
            ))}
          </Select>
        </div>
        {onGrid !== null && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" name={W.onGrid} className="size-4" defaultChecked={onGrid} />
            Marcar também as miniaturas da grade
          </label>
        )}
        <p className="text-sm text-slate-600 dark:text-slate-300">{note}</p>
        {connected.lostAlert}
        <div>
          <SubmitButton variant="primary" pendingLabel="Salvando…">
            {submitLabel}
          </SubmitButton>
        </div>
      </div>

      <figure className="flex min-w-0 flex-col gap-2" aria-live="polite">
        <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-xl bg-slate-200 dark:bg-slate-800">
          {preview !== null ? (
            previewUrl !== null ? (
              // A chave zera a reserva a cada prévia nova (outro ajuste, outra URL).
              <PreviewImage key={previewUrl} url={previewUrl} />
            ) : (
              <p className="p-4 text-center text-sm text-slate-700 dark:text-slate-200">
                {config === null ? GALLERY_MESSAGES.watermarkTextRequired : 'Montando a prévia…'}
              </p>
            )
          ) : (
            <MockPreview kind={kind} text={text} opacity={opacity} size={size} logoUrl={logoUrl} />
          )}
        </div>
        <figcaption className="text-xs text-slate-600 dark:text-slate-300">
          {preview !== null
            ? 'Prévia numa foto desta galeria. Nada é gravado até você salvar.'
            : 'Esboço da marca. A prévia de verdade aparece na aba Configurações de cada galeria.'}
        </figcaption>
      </figure>
    </form>
  );
});

/** Esboço da marca sem foto (padrão da agência): a mesma diagonal repetida da prova. */
/**
 * A prévia montada pelo servidor. Com a falha (limite de prévias, foto ainda
 * em preparo) fica o texto, nunca a imagem quebrada; a conferência na montagem
 * vem do `useImageFallback` (T-01).
 */
function PreviewImage({ url }: { url: string }) {
  const { failed, imgRef, onError } = useImageFallback();
  if (failed) {
    return (
      <p className="p-4 text-center text-sm text-slate-700 dark:text-slate-200">
        Não deu para mostrar a prévia agora (muitos ajustes seguidos ou a foto ainda está sendo
        preparada). Espere um pouco e ajuste de novo.
      </p>
    );
  }
  return (
    // biome-ignore lint/performance/noImgElement: prévia montada na hora pelo route handler (privada, sem otimização).
    <img
      ref={imgRef}
      src={url}
      alt="Prévia da marca d'água numa foto da galeria"
      className="size-full object-contain"
      onError={onError}
    />
  );
}

function MockPreview({
  kind,
  text,
  opacity,
  size,
  logoUrl,
}: {
  kind: 'text' | 'logo';
  text: string;
  opacity: number;
  size: WatermarkSize;
  logoUrl?: string;
}) {
  const label = text.trim() === '' ? 'PROVA' : text.trim();
  return (
    <div
      className="absolute inset-0 bg-gradient-to-br from-slate-300 to-slate-400 dark:from-slate-700 dark:to-slate-600"
      role="img"
      aria-label={`Esboço da marca d'água: ${kind === 'logo' ? 'logo da agência' : label}, ${opacity}% de opacidade, tamanho ${WATERMARK_SIZE_LABELS[size].toLowerCase()}`}
    >
      {kind === 'logo' && logoUrl !== undefined ? (
        <div
          className="flex size-full items-center justify-center"
          style={{ opacity: opacity / 100 }}
        >
          {/* biome-ignore lint/performance/noImgElement: logo privado servido pelo route handler. */}
          <img src={logoUrl} alt="" className={LOGO_WIDTH[size]} />
        </div>
      ) : (
        <div
          className="flex size-full -rotate-[30deg] scale-150 flex-col items-center justify-center gap-6 font-semibold tracking-wider text-white"
          style={{ opacity: opacity / 100 }}
          aria-hidden="true"
        >
          {[0, 1, 2, 3].map((row) => (
            <p key={row} className={`whitespace-nowrap ${FONT_SIZE[size]}`}>
              {`${label}   ${label}   ${label}`}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
