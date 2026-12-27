import { describe, expect, it } from 'vitest';
import { AppModule, RoleName, UserType } from '@/shared/enums';
import {
  coversCeiling,
  effectiveModules,
  grantableChange,
  grantableRoleChange,
  joinLabels,
  MODULE_AUDIENCE,
  MODULE_DEPENDENCIES,
  MODULE_MESSAGES,
  moduleCeiling,
  moduleChangeKey,
  modulesSignature,
  normalizeModules,
  ROLE_MODULE_CEILING,
  removedModules,
  withDependencies,
} from '@/shared/rules/modules';

const ALL = [...AppModule.values];
const without = (...out: AppModule[]) => ALL.filter((m) => !out.includes(m));

/** Regras puras dos módulos (ESPEC-FASE-5, P-D1 a P-D11, A.1 e A.2). */
describe('catálogo de módulos (A.1)', () => {
  it('13 chaves na ordem do catálogo, com o rótulo de cada público', () => {
    expect(ALL).toEqual([
      'clientes',
      'conteudo',
      'aprovacoes',
      'biblioteca',
      'galerias',
      'tarefas',
      'campanhas',
      'briefings',
      'comercial',
      'financeiro',
      'relatorios',
      'integracoes',
      'configuracoes',
    ]);
    expect(AppModule.agencyLabel(AppModule.Conteudo)).toBe('Calendário e posts');
    expect(AppModule.agencyLabel(AppModule.Briefings)).toBe('Briefings e pedidos');
    expect(AppModule.agencyLabel(AppModule.Configuracoes)).toBe('Configurações e equipe');
    expect(AppModule.portalLabel(AppModule.Conteudo)).toBe('Calendário');
    expect(AppModule.portalLabel(AppModule.Galerias)).toBe('Fotos');
    expect(AppModule.portalLabel(AppModule.Briefings)).toBe('Pedidos');
    expect(AppModule.portalLabel(AppModule.Comercial)).toBe('Contratos');
    expect(AppModule.portalLabel(AppModule.Financeiro)).toBe('Pagamentos');
    expect(AppModule.portalLabel(AppModule.Clientes)).toBeNull();
    for (const module of ALL) {
      expect(AppModule.description(module).length, module).toBeGreaterThan(10);
    }
  });

  it('o portal tem exatamente os módulos com rótulo no portal, e as descrições do portal não são técnicas', () => {
    const portal = ALL.filter((m) => AppModule.portalLabel(m) !== null);
    expect(normalizeModules(MODULE_AUDIENCE[UserType.Client])).toEqual(portal);
    for (const module of portal) {
      const text = `${AppModule.labelFor(module, 'portal')} ${AppModule.description(module, 'portal')}`;
      expect(text.toLowerCase(), module).not.toMatch(/módulo|permiss|token|fila|api/);
    }
  });

  it('dependências (P-D3): Aprovações e Campanhas exigem Calendário e posts', () => {
    expect(MODULE_DEPENDENCIES).toEqual({ aprovacoes: ['conteudo'], campanhas: ['conteudo'] });
    expect(
      withDependencies([AppModule.Aprovacoes, AppModule.Campanhas, AppModule.Galerias]),
    ).toEqual([AppModule.Galerias]);
  });

  it('teto por papel (A.2)', () => {
    expect(ROLE_MODULE_CEILING.owner).toEqual(ALL);
    expect(ROLE_MODULE_CEILING.admin).toEqual(ALL);
    expect(ROLE_MODULE_CEILING.gestor).toEqual(without(AppModule.Configuracoes));
    expect(ROLE_MODULE_CEILING.criador).toHaveLength(9);
    expect(ROLE_MODULE_CEILING.client_admin).toEqual([
      'conteudo',
      'aprovacoes',
      'galerias',
      'briefings',
      'comercial',
      'financeiro',
      'relatorios',
    ]);
    expect(ROLE_MODULE_CEILING.client_viewer).toEqual([
      'conteudo',
      'aprovacoes',
      'galerias',
      'briefings',
      'relatorios',
    ]);
    // O teto respeita o público: nenhum papel do cliente passa do portal.
    for (const role of RoleName.clientRoles()) {
      for (const module of ROLE_MODULE_CEILING[role]) {
        expect(MODULE_AUDIENCE.client, `${role} ${module}`).toContain(module);
      }
    }
    expect(moduleCeiling(UserType.Agency, null)).toEqual([]);
    // Tipo cliente com papel alto (dado inválido): fica no portal.
    expect(moduleCeiling(UserType.Client, RoleName.Owner)).toEqual(
      normalizeModules(MODULE_AUDIENCE.client),
    );
  });
});

describe('efetivo, normalização e assinatura', () => {
  it('nulo = o teto do papel; lista = lista ∩ teto, sem dependência perdida; owner sempre o teto', () => {
    expect(effectiveModules({ type: 'agency', role: 'gestor', modules: null })).toEqual(
      ROLE_MODULE_CEILING.gestor,
    );
    expect(
      effectiveModules({
        type: 'agency',
        role: 'criador',
        modules: ['financeiro', 'galerias', 'aprovacoes', 'galerias', 'inexistente'],
      }),
    ).toEqual(['galerias']);
    expect(effectiveModules({ type: 'agency', role: 'owner', modules: ['galerias'] })).toEqual(ALL);
    expect(effectiveModules({ type: 'client', role: null, modules: null })).toEqual([]);
    expect(
      effectiveModules({
        type: 'client',
        role: 'client_viewer',
        modules: ['comercial', 'galerias'],
      }),
    ).toEqual(['galerias']);
  });

  it('normalizeModules: ordem do catálogo, sem repetição, sem valor desconhecido', () => {
    expect(normalizeModules(['relatorios', 'clientes', 'clientes', 'xyz'])).toEqual([
      'clientes',
      'relatorios',
    ]);
  });

  it('modulesSignature: "*" para nulo; a lista normalizada separada por vírgula', () => {
    expect(modulesSignature(null)).toBe('*');
    expect(modulesSignature([])).toBe('');
    expect(modulesSignature(['galerias', 'conteudo', 'galerias'])).toBe('conteudo,galerias');
  });

  it('removedModules e moduleChangeKey', () => {
    expect(removedModules(['conteudo', 'aprovacoes', 'galerias'], ['galerias'])).toEqual([
      'conteudo',
      'aprovacoes',
    ]);
    expect(moduleChangeKey('01ABC', null, ['galerias'])).toBe('01ABC:*>galerias');
    expect(moduleChangeKey('01ABC', ['galerias', 'conteudo'], null)).toBe(
      '01ABC:conteudo,galerias>*',
    );
  });

  it('coversCeiling: o efetivo é o teto inteiro?', () => {
    expect(coversCeiling(new Set(ALL), ROLE_MODULE_CEILING.admin)).toBe(true);
    expect(coversCeiling(without(AppModule.Financeiro), ROLE_MODULE_CEILING.admin)).toBe(false);
  });

  it('textos: junta rótulos em pt-BR; o do portal não diz "módulo"', () => {
    expect(joinLabels([])).toBe('');
    expect(joinLabels(['Galerias'])).toBe('Galerias');
    expect(joinLabels(['Galerias', 'Tarefas', 'Relatórios'])).toBe(
      'Galerias, Tarefas e Relatórios',
    );
    expect(MODULE_MESSAGES.dashboardNoBlocks(['Galerias'])).toBe(
      'Seu acesso não inclui nenhuma área com resumo aqui. Use o menu para abrir Galerias.',
    );
    expect(MODULE_MESSAGES.portalNoAreas.toLowerCase()).not.toMatch(/módulo|permiss/);
  });
});

describe('grantableChange (P-D9, sem escalada)', () => {
  const gestorCeiling = ROLE_MODULE_CEILING.gestor;

  it('owner (todos) restringe um gestor a Galerias', () => {
    expect(
      grantableChange({
        actorEffective: ALL,
        targetCurrent: null,
        requested: { mode: 'custom', modules: ['galerias'] },
        ceiling: gestorCeiling,
      }),
    ).toEqual({ ok: true, modules: ['galerias'] });
  });

  it('lista vazia, dependência, fora do papel', () => {
    expect(
      grantableChange({
        actorEffective: ALL,
        targetCurrent: null,
        requested: { mode: 'custom', modules: [] },
        ceiling: gestorCeiling,
      }),
    ).toEqual({ ok: false, errors: [{ code: 'empty' }] });
    const result = grantableChange({
      actorEffective: ALL,
      targetCurrent: null,
      requested: { mode: 'custom', modules: ['aprovacoes', 'configuracoes'] },
      ceiling: gestorCeiling,
    });
    expect(result).toEqual({
      ok: false,
      errors: [
        { code: 'outside_role', module: 'configuracoes' },
        { code: 'dependency', module: 'aprovacoes', requires: 'conteudo' },
      ],
    });
  });

  it('admin sem Financeiro não liga nem desliga Financeiro; os outros módulos ele mexe', () => {
    const admin = without(AppModule.Financeiro);
    // Desligar Financeiro de quem tem (nulo = teto do gestor, que inclui Financeiro).
    expect(
      grantableChange({
        actorEffective: admin,
        targetCurrent: null,
        requested: {
          mode: 'custom',
          modules: without(AppModule.Financeiro, AppModule.Configuracoes),
        },
        ceiling: gestorCeiling,
      }),
    ).toEqual({ ok: false, errors: [{ code: 'actor_lacks', module: 'financeiro' }] });
    // Ligar Financeiro para quem não tem.
    expect(
      grantableChange({
        actorEffective: admin,
        targetCurrent: ['conteudo'],
        requested: { mode: 'custom', modules: ['conteudo', 'financeiro'] },
        ceiling: gestorCeiling,
      }),
    ).toEqual({ ok: false, errors: [{ code: 'actor_lacks', module: 'financeiro' }] });
    // Mexer só nos que ele tem, deixando Financeiro como está: passa.
    expect(
      grantableChange({
        actorEffective: admin,
        targetCurrent: ['conteudo', 'financeiro'],
        requested: { mode: 'custom', modules: ['conteudo', 'galerias', 'financeiro'] },
        ceiling: gestorCeiling,
      }),
    ).toEqual({ ok: true, modules: ['conteudo', 'galerias', 'financeiro'] });
  });

  it('"Todos que o papel permite" só para quem tem todos os do teto do alvo', () => {
    expect(
      grantableChange({
        actorEffective: without(AppModule.Financeiro),
        targetCurrent: ['galerias'],
        requested: { mode: 'all' },
        ceiling: gestorCeiling,
      }),
    ).toEqual({ ok: false, errors: [{ code: 'all_without_all' }] });
    expect(
      grantableChange({
        actorEffective: ALL,
        targetCurrent: ['galerias'],
        requested: { mode: 'all' },
        ceiling: gestorCeiling,
      }),
    ).toEqual({ ok: true, modules: null });
  });
});

describe('grantableRoleChange (P-D11, revisão adversarial)', () => {
  it('admin sem Financeiro promove criador nulo a gestor: gestor sem Financeiro (lista explícita)', () => {
    expect(
      grantableRoleChange({
        actorEffective: without(AppModule.Financeiro),
        targetModules: null,
        targetEffectiveBefore: ROLE_MODULE_CEILING.criador,
        newRole: RoleName.Gestor,
        newCeiling: ROLE_MODULE_CEILING.gestor,
      }),
    ).toEqual({
      kind: 'explicit',
      modules: without(AppModule.Financeiro, AppModule.Configuracoes),
    });
  });

  it('owner faz o mesmo: continua nulo', () => {
    expect(
      grantableRoleChange({
        actorEffective: ALL,
        targetModules: null,
        targetEffectiveBefore: ROLE_MODULE_CEILING.criador,
        newRole: RoleName.Gestor,
        newCeiling: ROLE_MODULE_CEILING.gestor,
      }),
    ).toEqual({ kind: 'keep' });
  });

  it('lista explícita fica como está; virar proprietário limpa', () => {
    expect(
      grantableRoleChange({
        actorEffective: [AppModule.Galerias],
        targetModules: ['galerias'],
        targetEffectiveBefore: ['galerias'],
        newRole: RoleName.Gestor,
        newCeiling: ROLE_MODULE_CEILING.gestor,
      }),
    ).toEqual({ kind: 'keep' });
    expect(
      grantableRoleChange({
        actorEffective: ALL,
        targetModules: ['galerias'],
        targetEffectiveBefore: ['galerias'],
        newRole: RoleName.Owner,
        newCeiling: ROLE_MODULE_CEILING.owner,
      }),
    ).toEqual({ kind: 'clear' });
  });

  it('sem nada em comum (alvo sem papel): lista vazia, que quem chama recusa', () => {
    expect(
      grantableRoleChange({
        actorEffective: [AppModule.Configuracoes],
        targetModules: null,
        targetEffectiveBefore: [],
        newRole: RoleName.Criador,
        newCeiling: ROLE_MODULE_CEILING.criador,
      }),
    ).toEqual({ kind: 'explicit', modules: [] });
  });
});
