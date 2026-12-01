import { connection } from 'next/server';

// Provisório: será completado com checagem de banco, Redis e batimento do
// worker. Usado pelo healthcheck do container.
export async function GET() {
  await connection();
  return Response.json(
    { status: 'ok', time: new Date().toISOString() },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
