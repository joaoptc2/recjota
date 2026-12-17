'use strict';
/*
 * Preload do servidor web (Dockerfile: NODE_OPTIONS="--require /app/web/http-timeouts.cjs"):
 * desliga o `requestTimeout` dos servidores HTTP que o processo cria.
 *
 * O Node 22 dá a cada servidor 300 s para receber a requisição INTEIRA (`requestTimeout`): um envio
 * de vídeo que leva mais de 5 minutos para chegar — 100 MB (o limite do app) abaixo de ~2,7 Mbit/s
 * de subida, uso normal pelo celular no 4G — era cortado com 408 no meio, mesmo continuando a
 * chegar. O Next standalone cria o servidor com `http.createServer(listener)` e não tem opção nem
 * variável para esse prazo (o server.js só lê KEEP_ALIVE_TIMEOUT).
 *
 * O que continua valendo (ARQUITETURA §12, DEPLOY.md 7):
 * - o `headersTimeout` (60 s) para os cabeçalhos: a requisição que não termina os cabeçalhos cai;
 * - o `read_body_idle 1m` do Caddy, o único que fala com o web: o envio que fica 1 minuto sem mandar
 *   nada é cortado lá;
 * - o limite de 100 MB por mídia da aplicação e o `max_size 1GB` do Caddy.
 *
 * 0 desliga o prazo (o Node não confere o tempo total). Um valor positivo menor que o
 * `headersTimeout` (60 s) seria recusado pelo próprio Node; um maior cortaria o envio lento do mesmo
 * jeito, só mais tarde.
 *
 * Embrulha `http.createServer` e `https.createServer` (o Next chama `http.createServer` pelo módulo,
 * na hora de subir, então o embrulho vale). Em outros processos da imagem (worker, CLI, migrate,
 * healthcheck) não há servidor HTTP: o embrulho não faz nada.
 */
const http = require('node:http');
const https = require('node:https');

const REQUEST_TIMEOUT_MS = 0;

function wrap(module) {
  const original = module.createServer;
  if (original.__recjotaRequestTimeout === true) {
    return;
  }
  const createServer = function createServer(...args) {
    const server = original.apply(this, args);
    server.requestTimeout = REQUEST_TIMEOUT_MS;
    return server;
  };
  createServer.__recjotaRequestTimeout = true;
  module.createServer = createServer;
}

wrap(http);
wrap(https);
