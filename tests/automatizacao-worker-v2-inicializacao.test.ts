import assert from "node:assert/strict";
import test from "node:test";
import { carregarAmbienteWorkerV2, ErroInicializacaoWorkerV2, prepararWorkerV2 } from "../src/lib/automatizacao/inicializacao-worker-v2";
import { CAPACIDADES_CONSUMIDOR_V2, type OperacaoConsumidorV2 } from "../src/lib/automatizacao/protocolo-fluxos-v2";

const source: NodeJS.ProcessEnv = {
  NODE_ENV: "test", HOME: "/home/operador", PATH: "/usr/bin", CODEX_HOME: "/home/operador/.codex",
  AUTOMATIZACAO_WORKER_TOKEN: "token-v1-existente", AUTOMATIZACAO_ERP_URL: "https://erp.example.invalid",
  DATABASE_URL: "segredo-banco", OPENAI_API_KEY: "segredo-api", AUTOMATIZACAO_WORKERS: "segredo-servidor",
};
const ajuda = "--json --output-schema --output-last-message --ephemeral --ignore-user-config";
const hash = "a".repeat(40);
const validacao = { protocolo: 2 as const, acao: "validar" as const, capacidades: [...CAPACIDADES_CONSUMIDOR_V2] };
const respostaConfiguracao = { ok: true, protocolo: 2, modo: "V2", estado: "LIVRE", capacidades: [...CAPACIDADES_CONSUMIDOR_V2] };
type Opcoes = Parameters<typeof prepararWorkerV2>[0];

function fixture(overrides: Partial<Opcoes> = {}) {
  const chamadas: string[] = [], operacoes: OperacaoConsumidorV2[] = [];
  const opcoes: Opcoes = {
    source, cwd: "/checkout",
    identificarBuild: async (cwd) => { assert.equal(cwd, "/checkout"); chamadas.push("git"); return hash; },
    executarCli: async (o) => {
      chamadas.push(o.args.join(" "));
      assert.equal(o.timeoutMs, 10_000);
      assert.equal(o.env?.HOME, source.HOME);
      for (const chave of ["DATABASE_URL", "OPENAI_API_KEY", "AUTOMATIZACAO_WORKERS", "AUTOMATIZACAO_WORKER_TOKEN"]) assert.equal(o.env?.[chave], undefined);
      if (o.args[0] === "--version") return { stdout: "codex-cli 0.123.0\n", stderr: "" };
      if (o.args[0] === "exec" && o.args[1] === "--help") return { stdout: ajuda, stderr: "" };
      assert.deepEqual(o.args, ["login", "status"]);
      return { stdout: "", stderr: "Logged in using ChatGPT" };
    },
    validarMcp: async (o) => { chamadas.push("mcp"); assert.equal(o.url, "http://127.0.0.1:8931/mcp"); },
    criarApi: ({ destino, token }) => {
      chamadas.push("cliente");
      assert.equal(destino.href, "https://erp.example.invalid/api/interno/automatizacao-v2");
      assert.equal(token, source.AUTOMATIZACAO_WORKER_TOKEN);
      return async (corpo, timeoutMs) => {
        assert.equal(timeoutMs, 10_000); operacoes.push(corpo);
        return respostaConfiguracao;
      };
    },
    ...overrides,
  };
  return { opcoes, chamadas, operacoes };
}

async function erroEsperado(opcoes: Opcoes, codigo: ErroInicializacaoWorkerV2["codigo"]) {
  await assert.rejects(prepararWorkerV2(opcoes), (erro: unknown) => {
    assert.ok(erro instanceof ErroInicializacaoWorkerV2);
    assert.equal(erro.codigo, codigo);
    assert.doesNotMatch(erro.message, /segredo-|token-v1-existente/);
    return true;
  });
}

test("V2 reaproveita V1 e identifica build/CLI antes de validar MCP/API sem reservar tarefa", async () => {
  const f = fixture();
  const r = await prepararWorkerV2(f.opcoes);
  assert.equal(r.workerBuild, hash);
  assert.equal(r.cli, "0.123.0");
  assert.equal(r.executable, "codex");
  assert.deepEqual(r.opcoesConsumidor, { tamanhoLote: 5, maxFasesPorProcesso: null });
  assert.deepEqual(f.chamadas, ["git", "--version", "exec --help", "login status", "cliente", "mcp"]);
  assert.deepEqual(f.operacoes, [validacao]);
  assert.ok(r.browser.argsCodex.some(v => v === 'mcp_servers.browser.url="http://127.0.0.1:8931/mcp"'));
  assert.equal(source.AUTOMATIZACAO_BROWSER_ENABLED, undefined);
  assert.equal(source.AUTOMATIZACAO_WORKER_BUILD, undefined);
});

test("overrides explícitos, pin do CLI e limites do piloto continuam respeitados", async () => {
  const f = fixture({ source: { ...source, AUTOMATIZACAO_V2_WORKER_TOKEN: "token-v2", AUTOMATIZACAO_V2_ERP_URL: "https://outro.example.invalid/erp",
    AUTOMATIZACAO_WORKER_BUILD: "release-v2", AUTOMATIZACAO_CODEX_VERSION: "0.123.0", CODEX_CLI_PATH: "/opt/bin/codex",
    AUTOMATIZACAO_BROWSER_MCP_URL: "http://127.0.0.1:9001/mcp", AUTOMATIZACAO_V2_TAMANHO_LOTE: "1", AUTOMATIZACAO_V2_MAX_FASES_POR_PROCESSO: "1" },
    validarMcp: async o => { assert.equal(o.url, "http://127.0.0.1:9001/mcp"); },
    criarApi: ({ destino, token }) => {
      assert.equal(token, "token-v2"); assert.equal(destino.host, "outro.example.invalid");
      return async () => respostaConfiguracao;
    },
  });
  const r = await prepararWorkerV2(f.opcoes);
  assert.equal(r.workerBuild, "release-v2"); assert.equal(r.executable, "/opt/bin/codex");
  assert.deepEqual(r.opcoesConsumidor, { tamanhoLote: 1, maxFasesPorProcesso: 1 });
  assert.ok(!f.chamadas.includes("git"));
});

test("configuração inválida falha antes das chamadas externas e não é substituída por default", async t => {
  const casos: [NodeJS.ProcessEnv, ErroInicializacaoWorkerV2["codigo"]][] = [
    [{ ...source, AUTOMATIZACAO_WORKER_TOKEN: "" }, "TOKEN"],
    [{ ...source, AUTOMATIZACAO_WORKER_TOKEN: "x".repeat(294) }, "TOKEN"],
    [{ ...source, AUTOMATIZACAO_WORKER_TOKEN: "x\nsegredo" }, "TOKEN"],
    [{ ...source, AUTOMATIZACAO_ERP_URL: "http://erp.example.invalid" }, "ERP_URL"],
    [{ ...source, AUTOMATIZACAO_ERP_URL: "https://segredo-api@erp.example.invalid" }, "ERP_URL"],
    [{ ...source, AUTOMATIZACAO_ERP_URL: "https://erp.example.invalid?token=segredo-api" }, "ERP_URL"],
    [{ ...source, AUTOMATIZACAO_V2_TAMANHO_LOTE: "6" }, "LIMITES"],
    [{ ...source, AUTOMATIZACAO_V2_MAX_FASES_POR_PROCESSO: "0" }, "LIMITES"],
    [{ ...source, AUTOMATIZACAO_BROWSER_ENABLED: "false" }, "BROWSER_CONFIG"],
    [{ ...source, AUTOMATIZACAO_BROWSER_MCP_URL: "http://outro.invalid/mcp" }, "BROWSER_CONFIG"],
    [{ ...source, AUTOMATIZACAO_BROWSER_MCP_URL: "" }, "BROWSER_CONFIG"],
    [{ ...source, HOME: "" }, "HOME_CODEX"],
    [{ ...source, HOME: "relativo" }, "HOME_CODEX"],
    [{ ...source, AUTOMATIZACAO_WORKER_BUILD: "" }, "BUILD"],
  ];
  for (const [source, codigo] of casos) await t.test(codigo, async () => {
    const f = fixture({ source }); await erroEsperado(f.opcoes, codigo);
    assert.deepEqual(f.chamadas, []); assert.deepEqual(f.operacoes, []);
  });
});

test("erros Git, CLI, MCP e API têm código acionável sem propagar dados privados ou reservar", async t => {
  const falhar = async (): Promise<never> => { throw new Error("segredo-api token-v1-existente"); };
  const casos: [Partial<Opcoes>, ErroInicializacaoWorkerV2["codigo"]][] = [
    [{ identificarBuild: falhar }, "BUILD"],
    [{ executarCli: falhar }, "CLI"],
    [{ validarMcp: falhar }, "MCP"],
    [{ criarApi: () => falhar }, "API"],
  ];
  for (const [overrides, codigo] of casos) await t.test(codigo, async () => {
    const f = fixture(overrides); await erroEsperado(f.opcoes, codigo);
    assert.ok(f.operacoes.every(o => o.acao === "validar"));
  });
});

test("CLI incompatível, pin divergente ou autenticação por API key impedem preflight remoto", async t => {
  for (const [codigo, versao, help, login, pin] of [
    ["VERSAO_CLI", "codex-cli 0.123.0", ajuda, "Logged in using ChatGPT", "0.122.0"],
    ["VERSAO_CLI", "segredo-api", ajuda, "Logged in using ChatGPT", undefined],
    ["CAPACIDADES_CLI", "codex-cli 0.123.0", "--json", "Logged in using ChatGPT", undefined],
    ["AUTH_CHATGPT", "codex-cli 0.123.0", ajuda, "Logged in using an API key", undefined],
  ] as const) await t.test(codigo, async () => {
    const f = fixture({ source: { ...source, AUTOMATIZACAO_CODEX_VERSION: pin }, executarCli: async ({ args }) => ({
      stdout: args[0] === "--version" ? versao : args[0] === "exec" ? help : login, stderr: "",
    }) });
    await erroEsperado(f.opcoes, codigo); assert.deepEqual(f.chamadas, ["git"]); assert.deepEqual(f.operacoes, []);
  });
});

test("modo V1, recurso ocupado/quarentena e backend incompatível impedem prontidão", async t => {
  for (const [resposta, codigo] of [
    [{ ...respostaConfiguracao, modo: "V1" }, "MODO_BROWSER"],
    [{ ...respostaConfiguracao, estado: "OCUPADO" }, "BROWSER_OCUPADO"],
    [{ ...respostaConfiguracao, estado: "QUARENTENA" }, "BROWSER_QUARENTENA"],
    [{ ok: true, protocolo: 2, modo: "V2", estado: "LIVRE" }, "API"],
    [{ ...respostaConfiguracao, capacidades: [CAPACIDADES_CONSUMIDOR_V2[0]] }, "API"],
    [{ ...respostaConfiguracao, capacidades: [CAPACIDADES_CONSUMIDOR_V2[0], CAPACIDADES_CONSUMIDOR_V2[0]] }, "API"],
    [{ ...respostaConfiguracao, capacidades: ["nao-suportada"] }, "API"],
    [{ trabalho: null, aguardarMs: 30_000 }, "API"],
    [null, "API"],
  ] as const) await t.test(codigo, async () => {
    const operacoes: OperacaoConsumidorV2[] = [];
    const f = fixture({ criarApi: () => async corpo => { operacoes.push(corpo); return resposta; } });
    await erroEsperado(f.opcoes, codigo); assert.deepEqual(operacoes, [validacao]);
    assert.ok(!f.chamadas.includes("mcp"));
  });
});

test("sinal cancelado impede consultas e cancelamento após MCP impede prontidão", async () => {
  const fim = new AbortController(); fim.abort();
  const f = fixture({ signal: fim.signal });
  await assert.rejects(prepararWorkerV2(f.opcoes)); assert.deepEqual(f.chamadas, []);
  const proximo = new AbortController();
  const g = fixture({ signal: proximo.signal, validarMcp: async () => { proximo.abort(); } });
  await assert.rejects(prepararWorkerV2(g.opcoes)); assert.deepEqual(g.operacoes, [validacao]);
});

test("arquivos privados seguem precedência processo > override V2 > base V1 sem executar conteúdo", async () => {
  const caminhos: string[] = [];
  const r = await carregarAmbienteWorkerV2({ source: { NODE_ENV: "test", HOME: "/home/operador", EXPLICITO: "processo", AUSENTE: undefined },
    lerArquivo: async caminho => {
      caminhos.push(caminho);
      return caminho.endsWith("worker-v2.env") ? "EXPLICITO=v2\nBASE=v2\nLITERAL='$(nao-executar)'" : "EXPLICITO=v1\nBASE=v1\nAUTOMATIZACAO_WORKER_TOKEN=token-v1-existente\nAUSENTE=arquivo";
    },
  });
  assert.deepEqual(caminhos, ["/home/operador/.config/meury-worker/worker.env", "/home/operador/.config/meury-worker/worker-v2.env"]);
  assert.equal(r.EXPLICITO, "processo"); assert.equal(r.BASE, "v2"); assert.equal(r.AUSENTE, "arquivo");
  assert.equal(r.LITERAL, "$(nao-executar)"); assert.equal(r.AUTOMATIZACAO_WORKER_TOKEN, "token-v1-existente");
});

test("env ausente permite configuração pelo processo; arquivo inacessível falha com erro sanitizado", async () => {
  const r = await carregarAmbienteWorkerV2({ source, lerArquivo: async () => { throw Object.assign(new Error("segredo-api"), { code: "ENOENT" }); } });
  assert.deepEqual(r, source);
  await assert.rejects(carregarAmbienteWorkerV2({ source, lerArquivo: async () => { throw new Error("segredo-api"); } }), (e: unknown) => {
    assert.ok(e instanceof ErroInicializacaoWorkerV2); assert.equal(e.codigo, "CONFIG_ARQUIVO"); assert.doesNotMatch(e.message, /segredo-api/); return true;
  });
});
