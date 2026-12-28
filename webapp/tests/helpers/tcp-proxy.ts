import { createServer, type Server, type Socket, connect as tcpConnect } from 'node:net';

/**
 * Proxy TCP entre a aplicação e o Redis de teste, para simular a queda do
 * Redis **depois** de a conexão ficar pronta (e a volta) sem derrubar o Redis
 * que os outros testes usam:
 * - `cut()`: fecha as conexões e para de aceitar novas (ECONNREFUSED);
 * - `stall()`: segura os comandos (aceita e não repassa nada ao Redis), como
 *   um Redis travado; o comando já escrito fica sem resposta;
 * - `restore()`: volta a aceitar e repassar, na mesma porta.
 */
export interface TcpProxy {
  readonly port: number;
  readonly url: string;
  cut(): Promise<void>;
  stall(): void;
  restore(): Promise<void>;
  close(): Promise<void>;
}

export async function startTcpProxy(targetUrl: string): Promise<TcpProxy> {
  const target = new URL(targetUrl);
  const targetPort = Number(target.port || 6379);
  const sockets = new Set<Socket>();
  let stalled = false;

  const handle = (client: Socket) => {
    const upstream = tcpConnect(targetPort, target.hostname);
    sockets.add(client);
    sockets.add(upstream);
    client.on('data', (chunk) => {
      if (!stalled) upstream.write(chunk);
    });
    upstream.on('data', (chunk) => client.write(chunk));
    const end = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on('close', end);
    upstream.on('close', end);
    client.on('error', end);
    upstream.on('error', end);
  };

  let server: Server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('O proxy TCP não abriu porta.');
  }
  const port = address.port;

  const stop = async () => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    if (server.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };

  return {
    port,
    url: `redis://127.0.0.1:${port}`,
    cut: stop,
    stall() {
      stalled = true;
    },
    async restore() {
      stalled = false;
      if (!server.listening) {
        server = createServer(handle);
        await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
      }
    },
    close: stop,
  };
}
