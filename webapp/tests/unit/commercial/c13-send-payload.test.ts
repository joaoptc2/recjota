import { describe, expect, it, vi } from 'vitest';
import { contractSendPayload, saveThenSend } from '@/shared/rules/commercial/contract-editor';
import { sendPayload } from '@/shared/rules/commercial/quote-editor';
import { sendContractSchema, sendQuoteSchema } from '@/shared/schemas/commercial';

/**
 * "Enviar orçamento" pela tela (passo C13): o e2e do comercial pegou o editor mandando o envio sem
 * o `lockVersion` que o `sendQuoteSchema` exige — todo envio pela tela voltava "Esta página ficou
 * desatualizada". O objeto do envio agora sai de `sendPayload` e passa no Zod do servidor.
 */
describe('sendPayload (envio do orçamento pelo editor)', () => {
  const quoteUlid = '01JH0000000000000000000000';
  const versionUlid = '01JH0000000000000000000001';
  const recipients = [
    { name: 'Ana Souza', email: 'ana@clinica.test', phone: '(81) 99876-5432' },
    { name: 'Beto Lima', email: 'beto@clinica.test', phone: '   ' },
  ];

  it('leva a trava otimista do último salvamento e passa no sendQuoteSchema', () => {
    const payload = sendPayload({ versionUlid, lockVersion: 3 }, recipients);
    expect(payload).toMatchObject({ versionUlid, lockVersion: 3 });
    const parsed = sendQuoteSchema.safeParse({ ...payload, quoteUlid });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.lockVersion).toBe(3);
  });

  it('WhatsApp vazio vira null', () => {
    const payload = sendPayload({ versionUlid, lockVersion: 0 }, recipients) as {
      recipients: Array<{ phone: string | null }>;
    };
    expect(payload.recipients.map((recipient) => recipient.phone)).toEqual([
      '(81) 99876-5432',
      null,
    ]);
  });

  it('sem o lockVersion o servidor recusa (o defeito que o e2e encontrou)', () => {
    const { lockVersion: _dropped, ...withoutLock } = sendPayload(
      { versionUlid, lockVersion: 1 },
      recipients,
    );
    const parsed = sendQuoteSchema.safeParse({ ...withoutLock, quoteUlid });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toContain('lockVersion');
  });
});

/**
 * "Enviar contrato" pela tela (passo C13): o editor salvava e enviava com o `lockVersion` de antes
 * do salvamento (o estado do React só muda no próximo render) — todo envio voltava 409 "Outra
 * pessoa salvou este contrato enquanto você editava". O envio agora usa o valor que o salvamento
 * devolveu.
 */
describe('saveThenSend + contractSendPayload (envio do contrato pelo editor)', () => {
  const contractUlid = '01JH0000000000000000000002';
  const versionUlid = '01JH0000000000000000000003';

  it('envia com o lockVersion devolvido pelo salvamento, não o da tela', async () => {
    const onScreen = 4;
    const save = vi.fn(async () => onScreen + 1);
    const send = vi.fn(async (savedLockVersion: number) =>
      contractSendPayload({ versionUlid, savedLockVersion }),
    );
    const payload = await saveThenSend(save, send);
    expect(save).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(5);
    expect(payload).toEqual({ versionUlid, lockVersion: 5, authorRightsAttested: true });
    const parsed = sendContractSchema.safeParse({ ...payload, contractUlid });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.lockVersion).toBe(5);
  });

  it('salvamento que falhou não envia', async () => {
    const send = vi.fn(async () => 'enviado');
    await expect(saveThenSend(async () => null, send)).resolves.toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('lockVersion 0 (primeiro salvamento) ainda envia', async () => {
    const send = vi.fn(async (savedLockVersion: number) => savedLockVersion);
    await expect(saveThenSend(async () => 0, send)).resolves.toBe(0);
    expect(send).toHaveBeenCalledWith(0);
  });
});
