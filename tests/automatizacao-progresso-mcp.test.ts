import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { abrirPonteProgresso } from "../src/lib/automatizacao/ponte-progresso";

for (const oferta of [false, true]) test(`${oferta ? "Oferta" : "Impulsionamento"}: MCP de progresso grava pelo canal local autenticado e restringe método e payload`, { timeout: 15_000 }, async t => {
  const recebidos: unknown[] = [];
  const ponte = await abrirPonteProgresso(async r => { recebidos.push(r); return { ok: true }; }, oferta ? 131_072 : 16_384);
  t.after(() => ponte.fechar());
  assert.equal((await fetch(ponte.endpoint, { method: "POST", body: "{}" })).status, 403);
  assert.equal((await fetch(ponte.endpoint, { method: "POST", headers: { authorization: `Bearer ${ponte.token}` }, body: "x".repeat(oferta ? 131_073 : 16_385) })).status, 409);
  const filho = spawn(process.execPath, ["--import", "tsx", resolve("scripts/automatizacao-progresso-mcp.ts")], {
    env: { NODE_ENV: "test", PATH: process.env.PATH, ERP_PROGRESSO_ENDPOINT: ponte.endpoint, ERP_PROGRESSO_TOKEN: ponte.token, ...(oferta ? { ERP_PROGRESSO_TIPO: "OFERTA" } : {}) }, stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => filho.kill());
  const linhas = createInterface({ input: filho.stdout })[Symbol.asyncIterator]();
  const rpc = async (id: number, method: string, params = {}) => {
    filho.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const resposta = await linhas.next(); assert.equal(resposta.done, false);
    return JSON.parse(resposta.value!);
  };
  assert.equal((await rpc(1, "initialize")).result.serverInfo.name, "progresso");
  assert.deepEqual((await rpc(2, "tools/list")).result.tools.map((r: { name: string }) => r.name), ["registrar_resultado"]);
  const r = oferta ? { alvo: "periodos:1", observadoEm: new Date().toISOString(), situacao: "PERIODOS", motivo: "NENHUM", periodos: [], pagina: 1, paginaConcluida: true, posicao: null, fonteEsgotada: null, candidatos: null, ofertaId: null, anuncioId: null, variantes: null, todasVariantesConferidas: false, statusAgendado: false, listaReconsultada: true, cursorPreparacao: null, submetido: false } : { etapaId: "etapa-1", anuncioId: "12345", situacao: "DISPONIVEL", observadoEm: new Date().toISOString(), cronometroSegundos: null, motivo: "NENHUM" };
  assert.equal((await rpc(3, "tools/call", { name: "registrar_resultado", arguments: r })).result.content[0].text, '{"ok":true}');
  assert.deepEqual(recebidos, [r]);
  assert.ok((await rpc(4, "tools/call", { name: "registrar_resultado", arguments: { ...r, segredo: "não registrar" } })).error);
  assert.ok((await rpc(5, "tools/call", { name: "executar_sql", arguments: r })).error);
  assert.equal(recebidos.length, 1);
  filho.stdin.end();
});
