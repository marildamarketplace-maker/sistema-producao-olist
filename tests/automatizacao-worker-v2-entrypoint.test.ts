import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FERRAMENTAS_BROWSER_WORKER } from "../src/lib/automatizacao/browser-worker";
import { prepararWorkerV2 } from "../src/lib/automatizacao/inicializacao-worker-v2";
import type { OperacaoWorkerV2 } from "../src/lib/automatizacao/protocolo-v2";

const repo = process.cwd();
const token = "token-v1-ficticio-entrypoint";
const ajuda = "--json --output-schema --output-last-message --ephemeral --ignore-user-config";

type EventoFixture = {
  tipo: "processo" | "api" | "mcp";
  comando?: string;
  args?: string[];
  acao?: string;
  metodo?: string;
};

async function fixture(t: TestContext, opcoes: { modo?: "V1" | "V2"; semToken?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "worker-v2-entrypoint-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home"), configuracao = join(home, ".config/meury-worker");
  const cli = join(root, "codex-fixture.cjs"), cliLog = join(root, "cli.jsonl");
  const preload = join(root, "mock-fetch.mjs"), log = join(root, "requests.jsonl");
  await mkdir(configuracao, { recursive: true });
  await writeFile(cliLog, "", { mode: 0o600 });
  await writeFile(log, "", { mode: 0o600 });
  await writeFile(join(configuracao, "worker.env"), [
    ...opcoes.semToken ? [] : [`AUTOMATIZACAO_WORKER_TOKEN=${token}`],
    "AUTOMATIZACAO_ERP_URL=https://erp-fixture.example.invalid",
    `CODEX_CLI_PATH=${JSON.stringify(cli)}`,
    "AUTOMATIZACAO_WORKER_BUILD=build-fixture",
    "TRABALHOS_IA_WORKER_TOKEN=ia-ficticia-nao-iniciar",
    "OPENAI_API_KEY=segredo-api-ficticio",
    "DATABASE_URL=segredo-banco-ficticio",
  ].join("\n"), { mode: 0o600 });
  // Caminho do log é embutido porque o executor remove variáveis TEST_* do CLI.
  await writeFile(cli, `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(cliLog)}, JSON.stringify(args) + "\\n");
for (const chave of ["TEST_SEGREDO", "OPENAI_API_KEY", "DATABASE_URL", "AUTOMATIZACAO_WORKER_TOKEN", "TRABALHOS_IA_WORKER_TOKEN"]) {
  if (process.env[chave] !== undefined) process.exit(97);
}
if (JSON.stringify(args) === '["--version"]') process.stdout.write("codex-cli 0.123.0\\n");
else if (JSON.stringify(args) === '["exec","--help"]') process.stdout.write(${JSON.stringify(ajuda)});
else if (JSON.stringify(args) === '["login","status"]') process.stderr.write("Logged in using ChatGPT\\n");
else process.exit(98);
`, { mode: 0o700 });
  // Nunca delega ao fetch real. Também proíbe subprocessos além do CLI fictício.
  await writeFile(preload, `
import { appendFileSync } from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const registrar = evento => appendFileSync(${JSON.stringify(log)}, JSON.stringify(evento) + "\\n");
const spawn = childProcess.spawn;
childProcess.spawn = function(comando, args, options) {
  registrar({ tipo: "processo", comando, args });
  if (comando !== ${JSON.stringify(cli)}) throw new Error("Subprocesso não autorizado pela fixture.");
  return spawn.call(this, comando, args, options);
};
syncBuiltinESMExports();
const json = (body, headers = {}) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json", ...headers } });
globalThis.fetch = async function(destino, init = {}) {
  const url = String(destino);
  if (url === "https://erp-fixture.example.invalid/api/interno/automatizacao-v2") {
    const corpo = JSON.parse(init.body);
    registrar({ tipo: "api", acao: corpo.acao });
    if (init.method !== "POST" || corpo.protocolo !== 2 || corpo.acao !== "validar" ||
        new Headers(init.headers).get("authorization") !== ${JSON.stringify(`Bearer ${token}`)}) throw new Error("Operação de API não autorizada pela fixture.");
    return json({ ok: true, protocolo: 2, modo: ${JSON.stringify(opcoes.modo ?? "V2")}, estado: "LIVRE" });
  }
  if (url !== "http://127.0.0.1:8931/mcp") throw new Error("HTTP externo não autorizado pela fixture.");
  if (new Headers(init.headers).has("authorization")) throw new Error("Credencial do ERP encaminhada ao MCP.");
  if (init.method === "DELETE") {
    registrar({ tipo: "mcp", metodo: "DELETE" });
    return new Response(null, { status: 204 });
  }
  const rpc = JSON.parse(init.body);
  registrar({ tipo: "mcp", metodo: rpc.method });
  if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
  let result;
  if (rpc.method === "initialize") result = { protocolVersion: "2024-11-05", capabilities: { tools: {} } };
  else if (rpc.method === "tools/list") result = { tools: ${JSON.stringify(FERRAMENTAS_BROWSER_WORKER)}.map(name => ({ name })) };
  else if (rpc.method === "tools/call" && rpc.params.name === "browser_tabs" && rpc.params.arguments.action === "list") {
    result = { content: [{ type: "text", text: "Abas privadas da fixture" }] };
  } else throw new Error("Operação MCP não autorizada pela fixture.");
  return json({ jsonrpc: "2.0", id: rpc.id, result }, rpc.method === "initialize" ? { "mcp-session-id": "sessao-fixture" } : {});
};
`, { mode: 0o600 });
  const executar = () => spawnSync(process.execPath, ["--import", "tsx", "--import", pathToFileURL(preload).href,
    "scripts/automatizacao-worker-v2.ts", "--validar"], {
    cwd: repo, encoding: "utf8", timeout: 15_000, maxBuffer: 512_000,
    env: { NODE_ENV: "test", HOME: home, PATH: process.env.PATH, TEST_SEGREDO: "segredo-teste-ficticio" },
  });
  const lerEventos = async (): Promise<EventoFixture[]> => (await readFile(log, "utf8")).trim().split("\n").filter(Boolean).map(linha => JSON.parse(linha));
  const lerCli = async (): Promise<string[][]> => (await readFile(cliLog, "utf8")).trim().split("\n").filter(Boolean).map(linha => JSON.parse(linha));
  return { executar, lerEventos, lerCli, cli };
}

function verificarLogsPublicos(texto: string) {
  assert.doesNotMatch(texto, /token-v1-ficticio-entrypoint|ia-ficticia-nao-iniciar|segredo-api-ficticio|segredo-banco-ficticio|segredo-teste-ficticio|Abas privadas/);
}

test("entrypoint --validar reutiliza worker.env V1 e encerra sem reservar, executar prompt ou iniciar IA", { timeout: 20_000 }, async t => {
  const f = await fixture(t), r = f.executar();
  assert.equal(r.error, undefined);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  verificarLogsPublicos(r.stdout + r.stderr);
  const eventos = r.stdout.trim().split("\n").map(linha => JSON.parse(linha));
  assert.deepEqual(eventos.at(-1), { etapa: "V2_CONFIGURACAO_OK", workerBuild: "build-fixture", cli: "0.123.0",
    protocolo: 2, tamanhoLote: 5, maxFasesPorProcesso: null });
  assert.deepEqual(await f.lerCli(), [["--version"], ["exec", "--help"], ["login", "status"]]);
  const requests = await f.lerEventos();
  assert.deepEqual(requests.filter(e => e.tipo === "api"), [{ tipo: "api", acao: "validar" }]);
  assert.deepEqual(requests.filter(e => e.tipo === "mcp").map(e => e.metodo), ["initialize", "notifications/initialized", "tools/list", "tools/call", "DELETE"]);
  assert.deepEqual(requests.filter(e => e.tipo === "processo").map(e => e.comando), [f.cli, f.cli, f.cli]);
});

test("entrypoint recusa modo V1 sem chamar MCP, reservar tarefa ou iniciar IA", { timeout: 20_000 }, async t => {
  const f = await fixture(t, { modo: "V1" }), r = f.executar();
  assert.equal(r.error, undefined);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  verificarLogsPublicos(r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stderr.trim()).codigo, "MODO_BROWSER");
  assert.doesNotMatch(r.stdout, /V2_CONFIGURACAO_OK/);
  assert.deepEqual(await f.lerCli(), [["--version"], ["exec", "--help"], ["login", "status"]]);
  const requests = await f.lerEventos();
  assert.deepEqual(requests.filter(e => e.tipo !== "processo"), [{ tipo: "api", acao: "validar" }]);
});

test("entrypoint sem token encerra antes de CLI, API e MCP com mensagem sanitizada", { timeout: 20_000 }, async t => {
  const f = await fixture(t, { semToken: true }), r = f.executar();
  assert.equal(r.error, undefined);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  verificarLogsPublicos(r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stderr.trim()).codigo, "TOKEN");
  assert.deepEqual(await f.lerCli(), []);
  assert.deepEqual(await f.lerEventos(), []);
});

test("preflight identifica build pelo Git real de checkout isolado sem executar CLI ou HTTP reais", async t => {
  const root = await mkdtemp(join(tmpdir(), "worker-v2-build-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(["init"]);
  git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null",
    "commit", "--allow-empty", "-m", "fixture"]);
  const hash = git(["rev-parse", "HEAD"]), acoes: OperacaoWorkerV2[] = [];
  const resultado = await prepararWorkerV2({
    source: { NODE_ENV: "test", HOME: root, PATH: process.env.PATH,
      AUTOMATIZACAO_WORKER_TOKEN: token, AUTOMATIZACAO_ERP_URL: "https://erp-fixture.example.invalid" },
    cwd: root,
    executarCli: async ({ args }) => ({ stdout: args[0] === "--version" ? "codex-cli 0.123.0" : args[0] === "exec" ? ajuda : "Logged in using ChatGPT", stderr: "" }),
    validarMcp: async () => {},
    criarApi: () => async corpo => { acoes.push(corpo); return { ok: true, protocolo: 2, modo: "V2", estado: "LIVRE" }; },
  });
  assert.equal(resultado.workerBuild, hash);
  assert.deepEqual(acoes, [{ protocolo: 2, acao: "validar" }]);
});
