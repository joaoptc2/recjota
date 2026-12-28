'use client';

import { nomesParaLightroom } from '@/app/_actions/galleries';
import { callActionSafely } from '@/components/feedback/action-connection';
import { CopyButton } from '@/components/ui/copy-button';

/**
 * "Copiar nomes para o Lightroom" (F.2.1-G): a lista dos nomes escolhidos (sem extensão, separados
 * por vírgula) é buscada no clique e copiada; o aviso explica onde colar ("27 nomes copiados. No
 * Lightroom: Biblioteca › Filtro › Texto › Nome do arquivo › Contém, e cole."). Escolha vazia: a
 * recusa diz para esperar o cliente escolher.
 */
export function CopyLightroomButton({ galleryUlid }: { galleryUlid: string }) {
  return (
    <CopyButton
      testId="copy-lightroom"
      fallbackLabel="Nomes para o Lightroom"
      resolveText={async () => {
        const result = await callActionSafely(() => nomesParaLightroom(galleryUlid));
        return result.ok && 'data' in result && result.data !== undefined
          ? { ok: true, text: result.data.text, message: result.message }
          : { ok: false, message: result.message };
      }}
    >
      Copiar nomes para o Lightroom
    </CopyButton>
  );
}
