import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { parse } from "dotenv";
import { executarCodexCli } from "@/services/image-analysis/executarCodexCli";
import { ambienteWorkerCodex } from "./ambiente-worker-codex";
import { configurarBrowserWorker } from "./browser-worker";
import { criarClienteFilaWorker } from "./cliente-fila-worker";
import { CAPACIDADES_CONSUMIDOR_V2, respostaConfiguracaoConsumidorV2Schema } from "./protocolo-fluxos-v2";
import { validarMcpWorkerV2 } from "./validar-mcp-worker-v2";
import { configurarConsumidorV2, resolverTokenWorkerV2 } from "./worker-v2";
import type { ApiEtapasV2 } from "./worker-etapas-v2";

const mensagens = {
  ARGUMENTOS: "Use o iniciador V2 sem argumentos para executar, ou com --validar para conferir a configuração sem consumir tarefas.",
  CONFIG_ARQUIVO: "Não foi possível ler worker.env ou worker-v2.env. Confira o acesso do operador aos arquivos privados.",
  HOME_CODEX: "Configure HOME com a pasta do operador que já possui o login ChatGPT do Codex.",
  TOKEN: "Credencial ausente ou inválida. Reutilize AUTOMATIZACAO_WORKER_TOKEN do worker.env da V1.",
  ERP_URL: "Configure AUTOMATIZACAO_ERP_URL (ou o override V2) com a URL HTTPS do ERP, sem credenciais ou parâmetros.",
  LIMITES: "Limites do V2 inválidos. Lote deve estar entre 1 e 5; fases por processo, entre 1 e 100 quando definido.",
  BUILD: "Não foi possível identificar o commit do checkout. Inicie na pasta do projeto ou defina AUTOMATIZACAO_WORKER_BUILD.",
  CLI: "Codex CLI indisponível. Confira a instalação e CODEX_CLI_PATH no ambiente do operador.",
  VERSAO_CLI: "Versão do CLI inválida ou diferente de AUTOMATIZACAO_CODEX_VERSION. Atualize o pin explícito ou remova-o para detectar a versão instalada.",
  CAPACIDADES_CLI: "O Codex CLI instalado não suporta as opções de execução isolada exigidas pelo V2.",
  AUTH_CHATGPT: "Login ChatGPT do Codex indisponível. Execute codex login como o operador do worker.",
  BROWSER_CONFIG: "O V2 exige navegador persistente habilitado e MCP em http://127.0.0.1:PORTA/mcp, sem credenciais ou parâmetros.",
  MCP: "MCP ou Chromium persistente indisponível/incompatível. Confira meury-browser.service; responder em 9222 não valida a conexão MCP em 8931.",
  API: "API V2 indisponível ou incompatível. Confira o diagnóstico HTTP, o backend publicado, a migration e a credencial existente da V1.",
  MODO_BROWSER: "Selecione o modo V2 no controle de navegador da tela de rotinas, após parar o consumidor V1 e conferir as chamadas em andamento.",
  BROWSER_OCUPADO: "O navegador está ocupado. Pare o outro consumidor e aguarde a liberação antes de iniciar o V2.",
  BROWSER_QUARENTENA: "O navegador está em quarentena. Confira as chamadas e reconcilie/libere o recurso na tela de rotinas antes de iniciar.",
} as const;

export class ErroInicializacaoWorkerV2 extends Error {
  constructor(readonly codigo: keyof typeof mensagens) {
    super(mensagens[codigo]);
    this.name = "ErroInicializacaoWorkerV2";
  }
}

/** Arquivos são dados dotenv, nunca scripts. Variáveis do processo têm precedência. */
export async function carregarAmbienteWorkerV2(opcoes: {
  source?: NodeJS.ProcessEnv;
  lerArquivo?: (caminho: string) => Promise<string>;
} = {}): Promise<NodeJS.ProcessEnv> {
  const source = opcoes.source ?? process.env;
  if (!source.HOME || !isAbsolute(source.HOME)) throw new ErroInicializacaoWorkerV2("HOME_CODEX");
  const ler = opcoes.lerArquivo ?? (caminho => readFile(caminho, "utf8"));
  const arquivos: Record<string, string> = {};
  for (const nome of ["worker.env", "worker-v2.env"]) {
    try { Object.assign(arquivos, parse(await ler(join(source.HOME, ".config/meury-worker", nome)))); }
    catch (erro) {
      if (typeof erro === "object" && erro !== null && "code" in erro && erro.code === "ENOENT") continue;
      throw new ErroInicializacaoWorkerV2("CONFIG_ARQUIVO");
    }
  }
  const nodeEnv = source.NODE_ENV ?? arquivos.NODE_ENV ?? "production";
  if (nodeEnv !== "production" && nodeEnv !== "development" && nodeEnv !== "test") throw new ErroInicializacaoWorkerV2("CONFIG_ARQUIVO");
  return { ...arquivos, ...Object.fromEntries(Object.entries(source).filter(([, valor]) => valor !== undefined)), NODE_ENV: nodeEnv };
}

const versaoSegura = /^[a-zA-Z0-9._+-]{1,80}$/;
const executarArquivo = promisify(execFile);
async function identificarBuild(cwd: string, signal?: AbortSignal) {
  const r = await executarArquivo("git", ["rev-parse", "--verify", "HEAD"], { cwd, signal, timeout: 5_000, maxBuffer: 256 });
  const hash = r.stdout.trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash)) throw new Error("BUILD");
  return hash;
}

/** Preflight não reserva tarefas, não executa prompts e não altera o modo do navegador. */
export async function prepararWorkerV2(opcoes: {
  source: NodeJS.ProcessEnv;
  cwd: string;
  signal?: AbortSignal;
  executarCli?: typeof executarCodexCli;
  identificarBuild?: (cwd: string, signal?: AbortSignal) => Promise<string>;
  validarMcp?: typeof validarMcpWorkerV2;
  criarApi?: (config: { destino: URL; token: string }) => ApiEtapasV2;
  registrarFalha?: (evento: string) => void;
  informar?: (requisito: "CONFIGURACAO" | "BUILD" | "CLI" | "MCP" | "API") => void;
}) {
  const source: NodeJS.ProcessEnv = { ...opcoes.source,
    AUTOMATIZACAO_BROWSER_ENABLED: opcoes.source.AUTOMATIZACAO_BROWSER_ENABLED ?? "true",
    AUTOMATIZACAO_BROWSER_MCP_URL: opcoes.source.AUTOMATIZACAO_BROWSER_MCP_URL ?? "http://127.0.0.1:8931/mcp",
  };
  opcoes.signal?.throwIfAborted();
  opcoes.informar?.("CONFIGURACAO");
  const token = resolverTokenWorkerV2(source);
  if (!token || token.length > 293 || /[\u0000-\u001f\u007f]/.test(token)) throw new ErroInicializacaoWorkerV2("TOKEN");
  let destino: URL;
  try {
    const base = new URL(source.AUTOMATIZACAO_V2_ERP_URL || source.AUTOMATIZACAO_ERP_URL || "");
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) throw new Error("URL");
    destino = new URL("/api/interno/automatizacao-v2", base);
  } catch { throw new ErroInicializacaoWorkerV2("ERP_URL"); }
  let opcoesConsumidor: ReturnType<typeof configurarConsumidorV2>;
  try { opcoesConsumidor = configurarConsumidorV2(source); }
  catch { throw new ErroInicializacaoWorkerV2("LIMITES"); }
  let browser: NonNullable<ReturnType<typeof configurarBrowserWorker>>;
  try {
    const configurado = configurarBrowserWorker(source);
    if (!configurado || !source.AUTOMATIZACAO_BROWSER_MCP_URL) throw new Error("BROWSER");
    browser = configurado;
  } catch { throw new ErroInicializacaoWorkerV2("BROWSER_CONFIG"); }
  let env: NodeJS.ProcessEnv;
  try {
    if (!source.HOME || !isAbsolute(source.HOME)) throw new Error("HOME");
    env = ambienteWorkerCodex(source);
  }
  catch { throw new ErroInicializacaoWorkerV2("HOME_CODEX"); }
  const executable = source.CODEX_CLI_PATH || "codex";

  opcoes.informar?.("BUILD");
  let workerBuild: string;
  try {
    workerBuild = source.AUTOMATIZACAO_WORKER_BUILD ?? await (opcoes.identificarBuild ?? identificarBuild)(opcoes.cwd, opcoes.signal);
    if (!versaoSegura.test(workerBuild)) throw new Error("BUILD");
  } catch { throw new ErroInicializacaoWorkerV2("BUILD"); }

  opcoes.informar?.("CLI");
  const executar = async (args: string[], codigo: keyof typeof mensagens) => {
    try {
      opcoes.signal?.throwIfAborted();
      return await (opcoes.executarCli ?? executarCodexCli)({ executable, args, cwd: tmpdir(), env, signal: opcoes.signal, timeoutMs: 10_000 });
    } catch { throw new ErroInicializacaoWorkerV2(codigo); }
  };
  const versao = await executar(["--version"], "CLI");
  const cli = /^codex(?:-cli)?\s+([a-zA-Z0-9._+-]{1,80})$/.exec(versao.stdout.trim())?.[1];
  if (!cli || (source.AUTOMATIZACAO_CODEX_VERSION !== undefined && source.AUTOMATIZACAO_CODEX_VERSION !== cli)) throw new ErroInicializacaoWorkerV2("VERSAO_CLI");
  const ajuda = await executar(["exec", "--help"], "CAPACIDADES_CLI");
  if (["--json", "--output-schema", "--output-last-message", "--ephemeral", "--ignore-user-config"].some(flag => !ajuda.stdout.includes(flag))) throw new ErroInicializacaoWorkerV2("CAPACIDADES_CLI");
  const login = await executar(["login", "status"], "AUTH_CHATGPT");
  if (!/logged in using chatgpt/i.test(`${login.stdout}\n${login.stderr}`)) throw new ErroInicializacaoWorkerV2("AUTH_CHATGPT");

  opcoes.signal?.throwIfAborted();
  opcoes.informar?.("API");
  const api: ApiEtapasV2 = opcoes.criarApi?.({ destino, token }) ?? criarClienteFilaWorker({ destino, token, registrarFalha: opcoes.registrarFalha ?? (() => {}) });
  let recurso: ReturnType<typeof respostaConfiguracaoConsumidorV2Schema.parse>;
  try {
    recurso = respostaConfiguracaoConsumidorV2Schema.parse(await api({ protocolo: 2, acao: "validar", capacidades: [...CAPACIDADES_CONSUMIDOR_V2] }, 10_000));
    if (CAPACIDADES_CONSUMIDOR_V2.some(capacidade => !recurso.capacidades.includes(capacidade))) throw new Error("CAPACIDADES_API");
  }
  catch { throw new ErroInicializacaoWorkerV2("API"); }
  if (recurso.modo !== "V2") throw new ErroInicializacaoWorkerV2("MODO_BROWSER");
  if (recurso.estado === "QUARENTENA") throw new ErroInicializacaoWorkerV2("BROWSER_QUARENTENA");
  if (recurso.estado !== "LIVRE") throw new ErroInicializacaoWorkerV2("BROWSER_OCUPADO");
  opcoes.signal?.throwIfAborted();
  opcoes.informar?.("MCP");
  try { await (opcoes.validarMcp ?? validarMcpWorkerV2)({ url: source.AUTOMATIZACAO_BROWSER_MCP_URL!, signal: opcoes.signal }); }
  catch { throw new ErroInicializacaoWorkerV2("MCP"); }
  opcoes.signal?.throwIfAborted();
  return { opcoesConsumidor, workerBuild, cli, executable, browser, env, api };
}
