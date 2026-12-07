'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { buttonClasses } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/form';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import {
  MEDIA_SEARCH_MAX,
  MEDIA_TYPE_FILTERS,
  type MediaTypeFilter,
  parseMediaTypeFilter,
} from '@/shared/rules/media';

/**
 * Barra da biblioteca (MIDIA-190): "Buscar" (nome do arquivo, espera 300 ms
 * depois de parar de digitar) e "Tipo" (Todos/Imagens/Vídeos). Diferente do
 * Laravel (TELAS-056), busca e tipo vão para a URL: o link pode ser copiado,
 * "Voltar" funciona e a tela abre igual depois de recarregar; mudar
 * qualquer um volta para a página 1 (no Laravel o tipo não voltava,
 * MIDIA-031, e podia cair numa página vazia, MIDIA-250). Sem JavaScript, o
 * botão "Filtrar" envia o formulário.
 *
 * O componente **não remonta** quando a busca ou o tipo mudam na URL (a
 * `key` da página leva só cliente e pasta): remontar trocaria o `<input>`
 * por outro no meio da digitação, o foco iria para a página (no celular o
 * teclado fecha) e o que se digitasse depois da pausa se perderia. No
 * Laravel (`wire:model.live.debounce.300ms`) o campo mantém foco e texto. A
 * URL que muda por fora ("Limpar a busca", "Voltar") atualiza o campo, salvo
 * quando ele está em foco: aí a URL veio do que está sendo digitado.
 */
export function LibraryFilters({
  clientUlid,
  folderUlid,
  search,
  type,
}: {
  clientUlid: string;
  folderUlid: string | null;
  search: string;
  type: MediaTypeFilter;
}) {
  const router = useRouter();
  const [text, setText] = useState(search);
  const [kind, setKind] = useState<MediaTypeFilter>(type);
  const [, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  // Busca mudada por fora (link "Limpar a busca", "Voltar"): acompanha a URL
  // sem remontar e descarta a busca que estava para sair. Com o campo em foco,
  // a URL é a do que está sendo digitado e o texto local (mais novo) fica.
  useEffect(() => {
    if (field.current !== null && document.activeElement !== field.current) {
      clearTimeout(timer.current);
      setText(search);
    }
  }, [search]);

  useEffect(() => {
    setKind(type);
  }, [type]);

  function go(next: { busca: string; tipo: string }) {
    clearTimeout(timer.current);
    const url = MEDIA_ROUTES.library({
      cliente: clientUlid,
      pasta: folderUlid,
      busca: next.busca.trim(),
      tipo: next.tipo,
    });
    startTransition(() => router.replace(url, { scroll: false }));
  }

  return (
    <form
      method="get"
      action="/painel/biblioteca"
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        go({ busca: text, tipo: kind });
      }}
    >
      <input type="hidden" name="cliente" value={clientUlid} />
      {folderUlid !== null && <input type="hidden" name="pasta" value={folderUlid} />}
      <div className="min-w-48 flex-1">
        <Label htmlFor="busca-midia">Buscar</Label>
        <Input
          ref={field}
          id="busca-midia"
          type="search"
          name="busca"
          placeholder="nome do arquivo"
          autoComplete="off"
          maxLength={MEDIA_SEARCH_MAX}
          value={text}
          onChange={(event) => {
            const value = event.target.value;
            setText(value);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => go({ busca: value, tipo: kind }), 300);
          }}
        />
      </div>
      <div>
        <Label htmlFor="tipo-midia">Tipo</Label>
        <Select
          id="tipo-midia"
          name="tipo"
          value={kind}
          onChange={(event) => {
            const next = parseMediaTypeFilter(event.target.value);
            setKind(next);
            go({ busca: text, tipo: next });
          }}
        >
          {MEDIA_TYPE_FILTERS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>
      <noscript>
        <button type="submit" className={buttonClasses('secondary')}>
          Filtrar
        </button>
      </noscript>
    </form>
  );
}
