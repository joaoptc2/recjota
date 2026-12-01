/** "Pular para o conteúdo" (TELAS-018): só aparece ao receber foco do teclado. */
export function SkipLink() {
  return (
    <a
      href="#conteudo"
      className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-slate-900 focus:shadow"
    >
      Pular para o conteúdo
    </a>
  );
}
