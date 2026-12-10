import assert from "node:assert/strict";
import test from "node:test";
import { criarObservadorSeguroCodex, type EventoSeguroCodex } from "../src/services/image-analysis/eventosSegurosCodexCli";
import { executarCodexCli, falhaInicializacaoCodexCli } from "../src/services/image-analysis/executarCodexCli";

const item = (type: string, status = "in_progress") => JSON.stringify({
  type, item: { type: "mcp_tool_call", id: "SECRET_ID", server: "browser", tool: "browser_click", status,
    arguments: { senha: "SECRET_ARGUMENTO" }, result: "SECRET_RESULTADO", error: "SECRET_ERRO" },
});

test("classifica timeout e alvo ambíguo sem persistir mensagem privada do MCP", () => {
  for (const [mensagem, motivo] of [["Timeout 5000ms exceeded SECRET_COOKIE", "TIMEOUT"],
    ["strict mode violation SECRET_SKU", "ALVO_AMBIGUO"],
    ["Element intercepts pointer events SECRET_TOKEN", "ELEMENTO_INDISPONIVEL"]]) {
    const eventos: EventoSeguroCodex[] = [];
    const observador = criarObservadorSeguroCodex(e => eventos.push(e));
    observador.escrever(item("item.started") + "\n");
    observador.escrever(JSON.stringify({ type: "item.completed", item: { type: "mcp_tool_call", id: "SECRET_ID", server: "browser", tool: "browser_click",
      status: "completed", result: { isError: true, content: [{ type: "text", text: mensagem }] } } }) + "\n");
    assert.equal(eventos.at(-1)?.tipo, "ferramenta_falhou");
    assert.equal(eventos.at(-1)?.motivoFalha, motivo);
    assert.doesNotMatch(JSON.stringify(eventos), /SECRET|5000|strict mode/);
  }
});

test("observa JSONL incremental e mantém somente metadados permitidos", () => {
  const eventos: EventoSeguroCodex[] = [];
  let tempo = 10;
  const observador = criarObservadorSeguroCodex(evento => eventos.push(evento), () => tempo);
  const inicio = item("item.started");
  observador.escrever(inicio.slice(0, 17));
  assert.equal(eventos.length, 0);
  observador.escrever(inicio.slice(17) + "\n" + item("item.updated") + "\n");
  tempo = 52;
  observador.escrever(item("item.completed", "completed") + '\n{"type":"turn.completed","usage":{"input_tokens":99}}');
  observador.finalizar();
  assert.deepEqual(eventos.map(e => e.tipo), ["ferramenta_iniciada", "ferramenta_concluida", "turno_concluido"]);
  assert.equal(eventos[0].itemId, eventos[1].itemId);
  assert.equal(eventos[1].duracaoMs, 42);
  assert.match(eventos[0].itemId!, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(eventos), /SECRET|arguments|usage|result|senha/);
});

test("ferramenta desconhecida e JSONL inválido não expõem nomes ou payload", () => {
  const eventos: EventoSeguroCodex[] = [];
  const observador = criarObservadorSeguroCodex(e => eventos.push(e));
  observador.escrever(JSON.stringify({ type: "item.started", item: {
    type: "mcp_tool_call", id: "PRIVATE", server: "PRIVATE", tool: "PRIVATE",
  } }) + "\n");
  observador.escrever("PRIVATE invalid json\nPRIVATE invalid json\n");
  observador.finalizar();
  assert.equal(eventos[0].ferramenta, "desconhecida");
  assert.equal(eventos.filter(e => e.tipo === "fluxo_invalido").length, 1);
  assert.doesNotMatch(JSON.stringify(eventos), /PRIVATE/);
});

test("término de ferramenta sem início torna a trilha inconclusiva", () => {
  const eventos: EventoSeguroCodex[] = [];
  const observador = criarObservadorSeguroCodex(e => eventos.push(e));
  observador.escrever(item("item.completed", "completed") + "\n");
  assert.equal(eventos[0].tipo, "fluxo_invalido");
  assert.equal(eventos[1].tipo, "ferramenta_concluida");
});

test("eventos já observados sobrevivem ao timeout do subprocesso", { timeout: 5000 }, async () => {
  const eventos: EventoSeguroCodex[] = [];
  await assert.rejects(executarCodexCli({
    executable: process.execPath, cwd: process.cwd(), timeoutMs: 500,
    args: ["-e", `process.stdout.write(${JSON.stringify(item("item.started") + "\n")});setInterval(()=>{},1000)`],
    onEvento: e => eventos.push(e),
  }), { code: "TIMEOUT" });
  assert.equal(eventos[0]?.tipo, "ferramenta_iniciada");
  assert.equal(eventos.some(e => e.tipo === "ferramenta_concluida"), false);
});

test("erro do observador encerra o subprocesso com mensagem sanitizada", { timeout: 5000 }, async () => {
  await assert.rejects(executarCodexCli({
    executable: process.execPath, cwd: process.cwd(), timeoutMs: 2000,
    args: ["-e", `process.stdout.write(${JSON.stringify(item("item.started") + "\n")});setInterval(()=>{},1000)`],
    onEvento: () => { throw new Error("SECRET_GRAVACAO"); },
  }), error => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /SECRET_GRAVACAO/);
    assert.match(error.message, /progresso seguro/);
    return true;
  });
});

test("somente prova local de não criação permite classificar falha pré-despacho", () => {
  for (const codigo of ["EAGAIN", "ENOMEM"]) {
    const error = Object.assign(new Error("SECRET_TEST"), { code: codigo });
    const falha = falhaInicializacaoCodexCli(error, { spawnConfirmado: false, pid: undefined });
    assert.equal(falha.code, "PROVIDER_TEMPORARY_ERROR");
    assert.equal(falha.retriable, true);
    assert.deepEqual(falha.details, { motivo: "INICIALIZACAO_FALHOU", processoIniciado: false });
    for (const indicios of [{ spawnConfirmado: true, pid: undefined }, { spawnConfirmado: false, pid: 123 }]) {
      const incerta = falhaInicializacaoCodexCli(error, indicios);
      assert.equal(incerta.retriable, false);
      assert.equal((incerta.details as { processoIniciado?: boolean }).processoIniciado, undefined);
    }
    assert.doesNotMatch(JSON.stringify(falha), /SECRET_TEST/);
  }
});

test("executável ausente comprova falha antes de criar o subprocesso", async () => {
  await assert.rejects(executarCodexCli({ executable: "/inexistente/codex-worker-v2", args: [], cwd: process.cwd(), timeoutMs: 1000 }), error => {
    assert.ok(error instanceof Error && "details" in error);
    assert.deepEqual(error.details, { motivo: "EXECUTAVEL_AUSENTE", processoIniciado: false });
    return true;
  });
});
