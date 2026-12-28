'use client';

import { useEffect, useRef } from 'react';

const FPS = 30;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** `hh:mm:ss:ff` a partir de milissegundos (30 quadros por segundo). */
export function formatTimecode(ms: number): string {
  const totalFrames = Math.floor((ms / 1000) * FPS);
  const frames = totalFrames % FPS;
  const totalSeconds = Math.floor(totalFrames / FPS);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600) % 100;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}:${pad(frames)}`;
}

/**
 * Indicador de gravação do visor da página inicial: "REC" com o ponto vermelho e o
 * timecode correndo desde que a página abriu. É o único movimento da página; com
 * `prefers-reduced-motion` o ponto não pisca e o timecode fica parado em 00:00:00:00.
 * Decorativo: leitores de tela ouvem só "Gravando".
 */
export function RecTimecode() {
  const output = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      if (output.current) {
        output.current.textContent = formatTimecode(now - start);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <p className="flex items-center gap-3 font-mono text-xs tracking-[0.18em] text-paper/80 sm:text-sm">
      <span className="sr-only">Gravando</span>
      <span aria-hidden="true" className="flex items-center gap-2">
        <span className="size-2.5 rounded-full bg-rec motion-safe:animate-[rec-blink_1.2s_steps(1,end)_infinite]" />
        <span className="text-paper">REC</span>
      </span>
      <span aria-hidden="true" ref={output} className="tabular-nums">
        00:00:00:00
      </span>
    </p>
  );
}
