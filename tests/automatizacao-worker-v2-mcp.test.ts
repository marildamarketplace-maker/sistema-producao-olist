import assert from "node:assert/strict";
import test from "node:test";
import { configurarBrowserWorker, FERRAMENTAS_BROWSER_WORKER } from "../src/lib/automatizacao/browser-worker";
import { ErroValidacaoMcpWorkerV2, validarMcpWorkerV2 } from "../src/lib/automatizacao/validar-mcp-worker-v2";

const url = "http://127.0.0.1:8931/mcp";
const ferramentas = FERRAMENTAS_BROWSER_WORKER;
type RequestRpc = { id: number; method: string; params: Record<string, unknown> };
const json = (valor: unknown, headers?: HeadersInit) => new Response(JSON.stringify(valor), {
  headers: { "content-type": "application/json", ...headers },
});
const resultado = (rpc: RequestRpc) => rpc.method === "initialize"
  ? { protocolVersion: "2024-11-05", capabilities: { tools: {} } }
  : rpc.method === "tools/list" ? { tools: ferramentas.map(name => ({ name })) }
    : { content: [{ type: "text", text: "Aba privada: https://conta.example.invalid/privado" }] };

function servidor(opcoes: {
  responder?: (rpc: RequestRpc, init: RequestInit) => Response | Promise<Response>;
  semSessao?: boolean;
} = {}) {
  const requests: { destino: RequestInfo | URL; init: RequestInit; rpc?: RequestRpc }[] = [];
  const requisitar: typeof fetch = async (destino, init = {}) => {
    if (init.method === "DELETE") {
      requests.push({ destino, init });
      return new Response(null, { status: 204 });
    }
    assert.equal(typeof init.body, "string");
    const rpc = JSON.parse(init.body as string) as RequestRpc;
    requests.push({ destino, init, rpc });
    if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
    return opcoes.responder?.(rpc, init) ?? json({ jsonrpc: "2.0", id: rpc.id, result: resultado(rpc) },
      rpc.method === "initialize" && !opcoes.semSessao ? { "mcp-session-id": "sessao-do-preflight" } : undefined);
  };
  return { requests, requisitar };
}

test("MCP preflight negocia sessão, valida ferramentas e lista abas sem navegar", async () => {
  const s = servidor();
  await validarMcpWorkerV2({ url, requisitar: s.requisitar });
  assert.deepEqual(s.requests.map(r => r.rpc?.method ?? r.init.method), [
    "initialize", "notifications/initialized", "tools/list", "tools/call", "DELETE",
  ]);
  assert.deepEqual(s.requests[0].rpc?.params, {
    protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "meury-worker-v2-preflight", version: "2" },
  });
  assert.deepEqual(s.requests[3].rpc?.params, { name: "browser_tabs", arguments: { action: "list" } });
  for (const [indice, request] of s.requests.entries()) {
    const headers = new Headers(request.init.headers);
    assert.equal(request.destino, url);
    assert.equal(request.init.redirect, "error");
    assert.ok(request.init.signal);
    assert.equal(headers.get("authorization"), null);
    assert.equal(headers.get("mcp-session-id"), indice === 0 ? null : "sessao-do-preflight");
    assert.equal(headers.get("mcp-protocol-version"), indice === 0 ? null : "2024-11-05");
  }
});

test("preflight usa as mesmas 15 ferramentas da configuração CLI V1/V2", () => {
  assert.equal(ferramentas.length, 15);
  const browser = configurarBrowserWorker({ NODE_ENV: "test", AUTOMATIZACAO_BROWSER_ENABLED: "true", AUTOMATIZACAO_BROWSER_MCP_URL: url });
  const argumento = browser!.argsCodex.find(valor => valor.startsWith("mcp_servers.browser.enabled_tools="));
  assert.ok(argumento);
  assert.deepEqual(JSON.parse(argumento.slice(argumento.indexOf("=") + 1)), ferramentas);
});

test("MCP preflight aceita servidor sem sessão e versão negociada compatível", async () => {
  const s = servidor({ semSessao: true, responder: rpc => json({ jsonrpc: "2.0", id: rpc.id,
    result: rpc.method === "initialize" ? { ...resultado(rpc), protocolVersion: "2025-11-25" } : resultado(rpc) }) });
  await validarMcpWorkerV2({ url, requisitar: s.requisitar });
  assert.equal(s.requests.length, 4);
  assert.equal(new Headers(s.requests[2].init.headers).get("mcp-protocol-version"), "2025-11-25");
});

test("SSE é consumido até o RPC esperado e cancelado sem esperar o servidor fechar stream", async () => {
  let cancelados = 0;
  const s = servidor({ responder: rpc => {
    const dados = `: heartbeat\r\n\r\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}\r\n\r\n` +
      `event: message\r\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: resultado(rpc) })}\r\n\r\n`;
    const bytes = new TextEncoder().encode(dados);
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 19));
        controller.enqueue(bytes.slice(19));
      },
      cancel() { cancelados++; },
    }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  } });
  await validarMcpWorkerV2({ url, requisitar: s.requisitar });
  assert.equal(cancelados, 3);
});

test("MCP preflight pagina ferramentas faltantes sem ultrapassar cinco páginas", async () => {
  let paginas = 0;
  const s = servidor({ responder: rpc => json({ jsonrpc: "2.0", id: rpc.id, result: rpc.method === "tools/list"
    ? ++paginas === 1 ? { tools: ferramentas.slice(0, 3).map(name => ({ name })), nextCursor: "proxima" }
      : { tools: ferramentas.slice(3).map(name => ({ name })) }
    : resultado(rpc) }) });
  await validarMcpWorkerV2({ url, requisitar: s.requisitar });
  assert.equal(paginas, 2);
  assert.deepEqual(s.requests.filter(r => r.rpc?.method === "tools/list").map(r => r.rpc?.params), [{}, { cursor: "proxima" }]);
});

test("MCP preflight rejeita corpo HTTP inesperado e cancela leitura", async () => {
  let cancelado = false;
  const s = servidor({ responder: () => new Response(new ReadableStream<Uint8Array>({
    cancel() { cancelado = true; },
  }), { headers: { "content-type": "text/html" } }) });
  await assert.rejects(validarMcpWorkerV2({ url, requisitar: s.requisitar }), { message: "MCP_CONEXAO" });
  assert.equal(cancelado, true);
});

test("MCP preflight preserva correlação em lote JSON e SSE com data em múltiplas linhas", async () => {
  const s = servidor({ responder: rpc => {
    const lote = [{ jsonrpc: "2.0", id: rpc.id + 100, result: {} }, { jsonrpc: "2.0", id: rpc.id, result: resultado(rpc) }];
    if (rpc.method === "initialize") return json(lote);
    const dados = JSON.stringify(lote, null, 2).split("\n").map(linha => `data: ${linha}`).join("\n");
    return new Response(`${dados}\n\n`, { headers: { "content-type": "text/event-stream" } });
  } });
  await validarMcpWorkerV2({ url, requisitar: s.requisitar });
});

test("MCP preflight rejeita ferramenta ausente antes de consultar navegador", async () => {
  const s = servidor({ responder: rpc => json({ jsonrpc: "2.0", id: rpc.id,
    result: rpc.method === "tools/list" ? { tools: [{ name: "browser_tabs" }] } : resultado(rpc) }) });
  await assert.rejects(validarMcpWorkerV2({ url, requisitar: s.requisitar }), { message: "MCP_FERRAMENTAS" });
  assert.ok(!s.requests.some(r => r.rpc?.method === "tools/call"));
});

test("MCP preflight rejeita ausência de select_option antes de consultar navegador", async () => {
  const s = servidor({ responder: rpc => json({ jsonrpc: "2.0", id: rpc.id,
    result: rpc.method === "tools/list" ? { tools: ferramentas.filter(nome => nome !== "browser_select_option").map(name => ({ name })) } : resultado(rpc) }) });
  await assert.rejects(validarMcpWorkerV2({ url, requisitar: s.requisitar }), { message: "MCP_FERRAMENTAS" });
  assert.ok(!s.requests.some(r => r.rpc?.method === "tools/call"));
});

test("MCP preflight rejeita loop na paginação e não repete chamadas indefinidamente", async () => {
  const s = servidor({ responder: rpc => json({ jsonrpc: "2.0", id: rpc.id,
    result: rpc.method === "tools/list" ? { tools: [], nextCursor: "repete" } : resultado(rpc) }) });
  await assert.rejects(validarMcpWorkerV2({ url, requisitar: s.requisitar }), { message: "MCP_FERRAMENTAS" });
  assert.equal(s.requests.filter(r => r.rpc?.method === "tools/list").length, 2);
});

test("MCP preflight identifica browser indisponível sem expor erro privado", async () => {
  const s = servidor({ responder: rpc => json({ jsonrpc: "2.0", id: rpc.id,
    result: rpc.method === "tools/call" ? { isError: true, content: [{ type: "text", text: "senha=privada" }] } : resultado(rpc) }) });
  await assert.rejects(validarMcpWorkerV2({ url, requisitar: s.requisitar }), erro => {
    assert.ok(erro instanceof ErroValidacaoMcpWorkerV2);
    assert.equal(erro.codigo, "MCP_BROWSER");
    assert.doesNotMatch(String(erro), /senha|privada/);
    return true;
  });
});

test("MCP preflight rejeita erros HTTP, RPC, JSON inválido e id divergente", async () => {
  for (const resposta of [
    () => new Response("Authorization: segredo", { status: 403 }),
    (rpc: RequestRpc) => json({ jsonrpc: "2.0", id: rpc.id, error: { message: "token=privado" } }),
    () => new Response("{token=privado", { headers: { "content-type": "application/json" } }),
    (rpc: RequestRpc) => json({ jsonrpc: "2.0", id: rpc.id + 1, result: resultado(rpc) }),
  ]) {
    const s = servidor({ responder: resposta });
    await assert.rejects(validarMcpWorkerV2({ url, requisitar: s.requisitar }), { message: "MCP_CONEXAO" });
  }
});

test("MCP preflight rejeita capacidades e protocolo incompatíveis", async () => {
  for (const result of [{ protocolVersion: "desconhecida", capabilities: { tools: {} } },
    { protocolVersion: "2024-11-05", capabilities: {} }]) {
    const s = servidor({ responder: rpc => json({ jsonrpc: "2.0", id: rpc.id, result }) });
    await assert.rejects(validarMcpWorkerV2({ url, requisitar: s.requisitar }), { message: "MCP_CONEXAO" });
    assert.equal(s.requests.length, 1);
  }
});

test("MCP preflight limita resposta em bytes inclusive sem Content-Length", async () => {
  const opcoesHeaders: HeadersInit[] = [{ "content-length": "256001" }, {}];
  for (const headers of opcoesHeaders) {
    const s = servidor({ responder: rpc => json({ jsonrpc: "2.0", id: rpc.id,
      result: { ...resultado(rpc), privado: "á".repeat(128_000) } }, headers) });
    await assert.rejects(validarMcpWorkerV2({ url, requisitar: s.requisitar }), { message: "MCP_CONEXAO" });
    assert.equal(s.requests.length, 1);
  }
});

test("MCP preflight respeita cancelamento até se fetch mock não cooperar", async () => {
  const controller = new AbortController();
  let chamadas = 0;
  const requisitar: typeof fetch = async () => {
    chamadas++;
    controller.abort();
    return new Promise<Response>(() => {});
  };
  await assert.rejects(validarMcpWorkerV2({ url, requisitar, signal: controller.signal }), { message: "MCP_CONEXAO" });
  assert.equal(chamadas, 1);
});

test("MCP preflight cancela SSE aberto sem resposta quando o processo é interrompido", async () => {
  const controller = new AbortController();
  let cancelado = false;
  const requisitar: typeof fetch = async () => new Response(new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(new TextEncoder().encode(": heartbeat\n\n")); queueMicrotask(() => controller.abort()); },
    cancel() { cancelado = true; },
  }), { headers: { "content-type": "text/event-stream" } });
  await assert.rejects(validarMcpWorkerV2({ url, requisitar, signal: controller.signal }), { message: "MCP_CONEXAO" });
  assert.equal(cancelado, true);
});

test("MCP preflight sanitiza exceções de rede e falha ao encerrar sessão não mascara sucesso", async () => {
  await assert.rejects(validarMcpWorkerV2({ url, requisitar: async () => { throw new Error("cookie=privado"); } }), { message: "MCP_CONEXAO" });
  const s = servidor();
  const requisitar: typeof fetch = async (destino, init) => {
    if (init?.method === "DELETE") throw new Error("cookie=privado");
    return s.requisitar(destino, init);
  };
  await validarMcpWorkerV2({ url, requisitar });
});
