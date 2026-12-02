import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { closeDb } from '@/server/db/client';
import { DomainError, ValidationError } from '@/server/lib/errors';
import { createFirstOwner } from '@/server/modules/users/actions/create-first-owner';
import { firstAccessUrl } from '@/server/modules/users/first-access-key';
import { isFirstAccessAvailable } from '@/server/modules/users/queries';

/**
 * Cria o primeiro proprietário pela linha de comando — a alternativa à tela
 * /primeiro-acesso. Só funciona com a tabela `users` vazia.
 *
 *   npm run create-owner -- --name "Ana Souza" --email ana@agencia.com.br
 *   node /app/worker/dist/create-owner.js --name "Ana Souza" --email ana@agencia.com.br
 *
 * A senha vem de OWNER_PASSWORD ou é pedida no terminal (sem eco), para não
 * ficar no histórico do shell.
 *
 *   npm run create-owner -- --link
 *   node /app/worker/dist/create-owner.js --link
 *
 * imprime o link do /primeiro-acesso com a chave de instalação (o mesmo que
 * sai no log do start), para criar o proprietário pelo navegador.
 */

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const output = rl as unknown as { _writeToOutput: (text: string) => void };
    let prompted = false;
    output._writeToOutput = (text: string) => {
      if (!prompted) {
        process.stdout.write(text);
        prompted = true;
      }
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      name: { type: 'string' },
      email: { type: 'string' },
      link: { type: 'boolean' },
    },
  });
  if (values.link) {
    if (!(await isFirstAccessAvailable())) {
      console.error(
        'O primeiro acesso não está disponível: já existe usuário ou o banco não respondeu. Entre pela tela de login.',
      );
      process.exitCode = 1;
      return;
    }
    console.log(`Primeiro acesso: ${firstAccessUrl()}`);
    return;
  }
  if (!values.name || !values.email) {
    console.error(
      'Informe nome e e-mail: npm run create-owner -- --name "Seu nome" --email voce@agencia.com.br (ou --link para ver o link do primeiro acesso)',
    );
    process.exitCode = 1;
    return;
  }
  let password = process.env.OWNER_PASSWORD ?? '';
  let confirmation = password;
  if (password === '') {
    password = await askHidden('Senha (mínimo 10 caracteres): ');
    confirmation = await askHidden('Repita a senha: ');
  }
  const result = await createFirstOwner({
    name: values.name,
    email: values.email,
    password,
    passwordConfirmation: confirmation,
  });
  console.log(`Proprietário criado: ${result.user.email}. ${result.message}`);
}

main()
  .catch((error: unknown) => {
    if (error instanceof ValidationError) {
      for (const messages of Object.values(error.fieldErrors)) {
        for (const message of messages) {
          console.error(`- ${message}`);
        }
      }
    } else if (error instanceof DomainError) {
      console.error(error.message);
    } else {
      console.error(
        'Não foi possível criar o proprietário. Confira se o banco está no ar e se as migrations foram aplicadas (npm run db:migrate), e tente de novo.',
        error,
      );
    }
    process.exitCode = 1;
  })
  .finally(() => closeDb());
