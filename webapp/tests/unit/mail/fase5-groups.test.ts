import { describe, expect, it } from 'vitest';
import { approvalRoleTemplates } from '@/server/mail/templates/approval-role-definitions';
import { approvalRoleMailComponents } from '@/server/mail/templates/approval-role-mails';
import { consentTemplates } from '@/server/mail/templates/consent-definitions';
import { consentMailComponents } from '@/server/mail/templates/consent-mails';
import { contentPlanTemplates } from '@/server/mail/templates/content-plan-definitions';
import { contentPlanMailComponents } from '@/server/mail/templates/content-plan-mails';
import { MAIL_TEMPLATE_NAMES } from '@/server/mail/templates/definitions';
import { materialTemplates } from '@/server/mail/templates/material-definitions';
import { materialMailComponents } from '@/server/mail/templates/material-mails';

/**
 * E-mails por grupo da Fase 5 (ESPEC-FASE-5, trilha F0): os 4 grupos existem e entram no catálogo
 * (`definitions.ts`) e no render (`render.tsx`), para nenhuma trilha da mesma onda editar esses
 * dois arquivos. A F0 cria os grupos vazios; cada trilha (A1, C1, A2, A3) preenche o seu.
 */
const GROUPS = [
  ['approval-role (A1)', approvalRoleTemplates, approvalRoleMailComponents],
  ['consent (C1)', consentTemplates, consentMailComponents],
  ['material (A2)', materialTemplates, materialMailComponents],
  ['content-plan (A3)', contentPlanTemplates, contentPlanMailComponents],
] as const;

describe('e-mails por grupo da Fase 5', () => {
  it('cada template de um grupo está no catálogo e tem o seu componente', () => {
    for (const [name, templates, components] of GROUPS) {
      const keys = Object.keys(templates);
      for (const key of keys) {
        expect(MAIL_TEMPLATE_NAMES as readonly string[], `${name}: ${key}`).toContain(key);
      }
      expect(Object.keys(components).sort(), name).toEqual([...keys].sort());
    }
  });

  it('os grupos não repetem nome de template entre si nem com o catálogo de antes', () => {
    const all = GROUPS.flatMap(([, templates]) => Object.keys(templates));
    expect(new Set(all).size).toBe(all.length);
    expect(new Set(MAIL_TEMPLATE_NAMES).size).toBe(MAIL_TEMPLATE_NAMES.length);
  });
});
