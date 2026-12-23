import { defineEnum } from './define';

/** Tipo da chave Pix da agência (`finance.pix.keyType`, H.3.3 e H.6). Só do webapp. */
const base = defineEnum(
  'FinancePixKeyType',
  {
    Cnpj: 'cnpj',
    Cpf: 'cpf',
    Email: 'email',
    Phone: 'phone',
    Evp: 'evp',
  },
  {
    cnpj: 'CNPJ',
    cpf: 'CPF',
    email: 'E-mail',
    phone: 'Celular',
    evp: 'Chave aleatória',
  },
);
export type FinancePixKeyType = (typeof base.values)[number];

export const FinancePixKeyType = Object.freeze({ ...base });
