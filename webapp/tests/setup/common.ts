import { afterEach } from 'vitest';
import { resetEnvCache } from '@/server/lib/env';
import { installNetworkGuard } from '../helpers/http';

// Nenhum teste fala com a internet: fetch para fora de localhost falha, a
// menos que o teste intercepte a chamada com mockFetch() (tests/helpers/http.ts).
installNetworkGuard();

// Testes que mexem em process.env não contaminam o seguinte.
afterEach(() => {
  resetEnvCache();
});
