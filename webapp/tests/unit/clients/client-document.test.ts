import { describe, expect, it } from 'vitest';
import { ValidationError } from '@/server/lib/errors';
import {
  clientDocumentFormValue,
  clientDocumentView,
  resolveClientDocument,
} from '@/server/modules/clients/rules';
import { BR_DOCUMENT_MESSAGES } from '@/shared/rules/br-document';
import { CLIENT_DOCUMENT_TEXT } from '@/shared/schemas/clients';

/** Documento do cliente (ESPEC-FASE-5, D-D3 e D-D12): o que o cadastro grava e o que a página mostra. */

function fieldErrorOf(run: () => unknown): string[] | undefined {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return (error as ValidationError).fieldErrors.document;
  }
  throw new Error('esperava ValidationError');
}

describe('resolveClientDocument', () => {
  it('cadastro: vazio (ou só pontuação) → null; CNPJ e CPF válidos → normalizados', () => {
    expect(resolveClientDocument(null, null)).toBeNull();
    expect(resolveClientDocument(null, '')).toBeNull();
    expect(resolveClientDocument(null, ' . / - ')).toBeNull();
    expect(resolveClientDocument(null, '12.345.678/0001-95')).toBe('12345678000195');
    expect(resolveClientDocument(null, '12.abc.345/01de-35')).toBe('12ABC34501DE35');
    expect(resolveClientDocument(null, '123.456.789-09')).toBe('12345678909');
  });

  it('cadastro: inválido → 422 no campo, com a mensagem da D.5 (tamanho ou dígito)', () => {
    expect(fieldErrorOf(() => resolveClientDocument(null, '12.345.678/0001-90'))).toEqual([
      BR_DOCUMENT_MESSAGES.invalidCnpjOrCpf,
    ]);
    expect(fieldErrorOf(() => resolveClientDocument(null, '1234567'))).toEqual([
      BR_DOCUMENT_MESSAGES.wrongLength(7),
    ]);
  });

  it('edição: o mesmo documento já gravado fica como está, mesmo o antigo fora do padrão', () => {
    expect(resolveClientDocument('abc-123', 'abc-123')).toBe('abc-123');
    expect(resolveClientDocument('abc-123', 'ABC123')).toBe('abc-123');
    expect(resolveClientDocument('12.345.678/0001-90', '12345678000190')).toBe(
      '12.345.678/0001-90',
    );
    expect(resolveClientDocument('12345678000195', '12.345.678/0001-95')).toBe('12345678000195');
  });

  it('edição: documento novo é validado; vazio apaga', () => {
    expect(resolveClientDocument('abc-123', '123.456.789-09')).toBe('12345678909');
    expect(fieldErrorOf(() => resolveClientDocument('abc-123', 'abc-124'))).toEqual([
      BR_DOCUMENT_MESSAGES.wrongLength(6),
    ]);
    expect(resolveClientDocument('abc-123', '')).toBeNull();
    expect(resolveClientDocument('12345678000195', null)).toBeNull();
  });
});

describe('clientDocumentView', () => {
  it('válido: "Pessoa jurídica · CNPJ …" ou "Pessoa física · CPF …", sem aviso', () => {
    expect(clientDocumentView('12345678000195', true)).toEqual({
      line: 'Pessoa jurídica · CNPJ 12.345.678/0001-95',
      missing: false,
      warning: null,
    });
    expect(clientDocumentView('123.456.789-09', false)).toEqual({
      line: 'Pessoa física · CPF 123.456.789-09',
      missing: false,
      warning: null,
    });
  });

  it('sem documento: "—" e o próximo passo (com e sem o botão Editar)', () => {
    expect(clientDocumentView(null, true)).toEqual({
      line: '—',
      missing: true,
      warning: CLIENT_DOCUMENT_TEXT.missing,
    });
    expect(clientDocumentView('', false).warning).toBe(CLIENT_DOCUMENT_TEXT.missingReadOnly);
    // A revisão adversarial trocou o texto falso do envio do orçamento.
    expect(CLIENT_DOCUMENT_TEXT.missing).toBe(
      'Sem CNPJ ou CPF. Toque em Editar para cadastrar; ele entra no orçamento e no contrato.',
    );
    expect(CLIENT_DOCUMENT_TEXT.missing).not.toContain('cobrado');
  });

  it('valor antigo que não fecha: o valor cru e o aviso para conferir', () => {
    expect(clientDocumentView('abc-123', true)).toEqual({
      line: 'abc-123',
      missing: false,
      warning: CLIENT_DOCUMENT_TEXT.legacyInvalid,
    });
    expect(clientDocumentView('abc-123', false).warning).toBe(
      CLIENT_DOCUMENT_TEXT.legacyInvalidReadOnly,
    );
  });
});

describe('clientDocumentFormValue', () => {
  it('válido sai formatado; antigo que não fecha, como está; nulo, vazio', () => {
    expect(clientDocumentFormValue('12345678000195')).toBe('12.345.678/0001-95');
    expect(clientDocumentFormValue('12abc34501de35')).toBe('12.ABC.345/01DE-35');
    expect(clientDocumentFormValue('abc-123')).toBe('abc-123');
    expect(clientDocumentFormValue(null)).toBe('');
  });
});
