'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { buttonClasses } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/form';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import {
  PATIENT_FILTERS,
  type PatientFilter,
  parsePatientFilter,
  withPatientFilter,
} from '@/shared/rules/consents';
import {
  MEDIA_SEARCH_MAX,
  MEDIA_TYPE_FILTERS,
  type MediaTypeFilter,
  parseMediaSearch,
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
 * URL que muda por fora ("Limpar a busca", "Voltar") atualiza o campo mesmo
 * com ele em foco — o "Limpar a busca" pelo teclado põe o foco no campo, e
 * isso podia acontecer antes de o campo acompanhar a URL (a busca antiga
 * ficava escrita, achado do e2e). Só a busca que este campo mandou para a URL
 * não sobrescreve o que está sendo digitado.
 *
 * "Paciente" (ESPEC-FASE-5, C.5; trilha C1): Todas / Sem classificação / Com paciente / Sem
 * autorização válida, também na URL (`?paciente=`).
 */
export function LibraryFilters({
  clientUlid,
  folderUlid,
  search,
  type,
  patient = 'todas',
}: {
  clientUlid: string;
  folderUlid: string | null;
  search: string;
  type: MediaTypeFilter;
  patient?: PatientFilter;
}) {
  const router = useRouter();
  const [text, setText] = useState(search);
  const [kind, setKind] = useState<MediaTypeFilter>(type);
  const [patientFilter, setPatientFilter] = useState<PatientFilter>(patient);
  const [, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  /**
   * Buscas que este campo mandou para a URL e que ainda não voltaram (já
   * normalizadas como a página as lê): a resposta de uma busca anterior pode
   * chegar depois de a pessoa ter continuado a digitar.
   */
  const ownSearches = useRef<string[]>([]);

  useEffect(() => () => clearTimeout(timer.current), []);

  // Busca mudada por fora (link "Limpar a busca", "Voltar"): acompanha a URL
  // sem remontar e descarta a busca que estava para sair. Quando a URL é a que
  // este campo mandou e ele está em foco, o texto local (mais novo) fica.
  useEffect(() => {
    const own = ownSearches.current.lastIndexOf(search);
    if (own >= 0) {
      ownSearches.current = ownSearches.current.slice(own + 1);
      if (field.current !== null && document.activeElement !== field.current) {
        setText(search);
      }
      return;
    }
    ownSearches.current = [];
    clearTimeout(timer.current);
    setText(search);
  }, [search]);

  useEffect(() => {
    setKind(type);
  }, [type]);

  useEffect(() => {
    setPatientFilter(patient);
  }, [patient]);

  function go(next: { busca: string; tipo: string; paciente?: PatientFilter }) {
    clearTimeout(timer.current);
    const normalized = parseMediaSearch(next.busca);
    if (normalized !== search) {
      ownSearches.current.push(normalized);
    }
    const url = withPatientFilter(
      MEDIA_ROUTES.library({
        cliente: clientUlid,
        pasta: folderUlid,
        busca: next.busca.trim(),
        tipo: next.tipo,
      }),
      next.paciente ?? patientFilter,
    );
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
      <div>
        <Label htmlFor="paciente-midia">Paciente</Label>
        <Select
          id="paciente-midia"
          name="paciente"
          value={patientFilter}
          onChange={(event) => {
            const next = parsePatientFilter(event.target.value);
            setPatientFilter(next);
            go({ busca: text, tipo: kind, paciente: next });
          }}
        >
          {PATIENT_FILTERS.map((option) => (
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
