import { describe, expect, it } from 'vitest';
import {
  cleanMultilineText,
  cleanSingleLineText,
  stripUnsafeCharacters,
} from '@/shared/rules/text';
import { inviteUserSchema } from '@/shared/schemas/auth';
import { clientFormSchema, clientSettingsFormSchema } from '@/shared/schemas/clients';
import { agencyBrandingSchema } from '@/shared/schemas/settings';

const NUL = String.fromCharCode(0);
const DEL = String.fromCharCode(0x7f);
const RLO = String.fromCharCode(0x202e);
const LRI = String.fromCharCode(0x2066);

describe('limpeza de texto livre (controle e direção)', () => {
  it('stripUnsafeCharacters tira todo controle C0, o DEL e os de direção', () => {
    expect(stripUnsafeCharacters(`a${NUL}b\tc\nd${DEL}e${RLO}f${LRI}g`)).toBe('abcdefg');
  });

  it('uma linha: tabulação e quebras viram espaço (as palavras não grudam), o resto sai', () => {
    expect(cleanSingleLineText(`Padaria\nCentral\r\nLTDA\tME${NUL}${RLO}`)).toBe(
      'Padaria Central  LTDA ME',
    );
  });

  it('várias linhas: mantém \\t e as quebras (\\r\\n vira \\n, como conta o maxLength); tira NUL, sino, DEL e direção', () => {
    const bell = String.fromCharCode(7);
    expect(cleanMultilineText(`Linha 1\r\n\tLinha${NUL} 2${bell}${DEL}${RLO}`)).toBe(
      'Linha 1\n\tLinha 2',
    );
  });

  it('os schemas de texto livre usam a limpeza (senha e e-mail não)', () => {
    const client = clientFormSchema.parse({
      name: ` A${NUL}B `,
      timezone: 'America/Sao_Paulo',
      status: 'active',
      notes: `x${NUL}\ny`,
    });
    expect(client.name).toBe('AB');
    expect(client.notes).toBe('x\ny');
    expect(
      clientSettingsFormSchema.parse({ approvalDeadlineHours: '48', brandGuidelines: `${RLO}` })
        .brandGuidelines,
    ).toBeNull();
    expect(
      agencyBrandingSchema.parse({
        agencyName: `Ag${NUL}ência`,
        supportEmail: 'a@b.test',
        primaryColor: '#000000',
      }).agencyName,
    ).toBe('Agência');
    expect(
      inviteUserSchema.parse({ name: `${NUL}`, email: 'a@b.test', role: 'gestor' }).name,
    ).toBeNull();
  });
});
