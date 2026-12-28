import { describe, expect, it } from 'vitest';
import { activeSchedulers, schedulers } from '@/server/jobs/schedulers';
import {
  autoPublishOnApprovalLabels,
  INSTAGRAM_ROUTINES,
  isInstagramRoutine,
  routinesForInstagramMode,
} from '@/shared/rules/instagram-mode';

/**
 * Fase 1, o organizador (ARQUITETURA §34): com `INSTAGRAM_ENABLED` desligada o worker não registra
 * as rotinas da publicação automática; a lista completa (`schedulers`) continua sendo o contrato.
 */

const INSTAGRAM_IDS = [
  'despachar-publicacoes',
  'checar-containers',
  'renovar-tokens',
  'coletar-metricas-contas',
  'coletar-metricas-posts',
  'relatorios-mensais',
];

describe('rotinas do worker conforme INSTAGRAM_ENABLED', () => {
  it('a lista das rotinas do Instagram é a combinada, e cada uma existe no contrato das rotinas', () => {
    expect(INSTAGRAM_ROUTINES.map((routine) => routine.id)).toEqual(INSTAGRAM_IDS);
    const declared = schedulers.map((definition) => definition.id);
    for (const id of INSTAGRAM_IDS) {
      expect(declared, id).toContain(id);
      expect(isInstagramRoutine(id)).toBe(true);
    }
    // Rótulo em pt-BR para a Saúde do sistema, sem repetir.
    const labels = INSTAGRAM_ROUTINES.map((routine) => routine.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('desligada: tira só as seis rotinas do Instagram, na mesma ordem, e deixa as outras', () => {
    const active = activeSchedulers(schedulers, false).map((definition) => definition.id);
    expect(active).toEqual(
      schedulers.map((definition) => definition.id).filter((id) => !INSTAGRAM_IDS.includes(id)),
    );
    for (const id of INSTAGRAM_IDS) {
      expect(active).not.toContain(id);
    }
    // As que não dependem do Instagram continuam: aprovação, mídia, nuvem, logs, batimento,
    // sessões e as duas das galerias (Fase 2, fora de INSTAGRAM_ROUTINES).
    expect(active).toEqual([
      'lembrar-aprovacoes',
      'limpar-temporarios',
      'renovar-tokens-nuvem',
      'limpar-logs',
      'batimento',
      'limpar-sessoes',
      'galerias-rotina',
      'galerias-limpeza',
      // Financeiro (Fase 4, passo F4-5): também fora de INSTAGRAM_ROUTINES.
      'financeiro-diario',
      // Comercial (Fase 3, passo C8): também fora de INSTAGRAM_ROUTINES.
      'expirar-orcamentos',
      'lembrar-comercial',
      // Cobrança (Fase 4, passo F4-6): a régua de lembretes, também fora de INSTAGRAM_ROUTINES.
      'lembrar-cobrancas',
    ]);
  });

  it('ligada: a lista inteira, igual ao contrato', () => {
    expect(activeSchedulers(schedulers, true)).toEqual(schedulers);
  });

  it('não muda a lista recebida e devolve uma cópia nos dois modos', () => {
    const before = schedulers.map((definition) => definition.id);
    const off = activeSchedulers(schedulers, false);
    const on = activeSchedulers(schedulers, true);
    expect(schedulers.map((definition) => definition.id)).toEqual(before);
    expect(on).not.toBe(schedulers);
    expect(off).not.toBe(schedulers);
  });

  it('a função pura serve a qualquer lista com id (nome parecido não conta)', () => {
    const list = [
      { id: 'renovar-tokens-nuvem' },
      { id: 'renovar-tokens' },
      { id: 'despachar-publicacoes-x' },
    ];
    expect(routinesForInstagramMode(list, false)).toEqual([
      { id: 'renovar-tokens-nuvem' },
      { id: 'despachar-publicacoes-x' },
    ]);
    expect(routinesForInstagramMode(list, true)).toEqual(list);
    expect(isInstagramRoutine('renovar-tokens-nuvem')).toBe(false);
  });
});

describe('"Publicar ao aprovar" conforme o modo (autoPublishOnApprovalLabels)', () => {
  it('ligada, o texto de sempre (fila de publicação); desligada, "Agendar ao aprovar" sem prometer publicação', () => {
    expect(autoPublishOnApprovalLabels(true)).toEqual({
      short: 'Publicar ao aprovar',
      checkbox: 'Publicar ao aprovar: o post aprovado já vai para a fila de publicação',
    });
    const off = autoPublishOnApprovalLabels(false);
    expect(off.short).toBe('Agendar ao aprovar');
    expect(off.checkbox).toContain('"Agendado"');
    expect(`${off.short} ${off.checkbox}`).not.toMatch(/publica/i);
  });
});
