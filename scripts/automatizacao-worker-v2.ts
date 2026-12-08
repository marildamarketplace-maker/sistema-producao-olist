import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as esperar } from "node:timers/promises";
import { ambienteWorkerCodex } from "../src/lib/automatizacao/ambiente-worker-codex";
import { configurarBrowserWorker } from "../src/lib/automatizacao/browser-worker";
import { criarClienteFilaWorker } from "../src/lib/automatizacao/cliente-fila-worker";
import { renovarEnquantoValida } from "../src/lib/automatizacao/renovacao";
import { configurarConsumidorV2, consumirFaseWorkerV2, resolverTokenWorkerV2, type ApiWorkerV2 } from "../src/lib/automatizacao/worker-v2";
import { CAPACIDADE_WORKER_V2, respostaReservaV2Schema } from "../src/lib/automatizacao/protocolo-v2";
import { executarCodexCli } from "../src/services/image-analysis/executarCodexCli";

const parar = new AbortController();
process.once("SIGINT", () => parar.abort());
process.once("SIGTERM", () => parar.abort());

async function main() {
  const opcoesConsumidor = configurarConsumidorV2();
  let fasesProcessadas = 0;
  const token = resolverTokenWorkerV2();
  const workerBuild = process.env.AUTOMATIZACAO_WORKER_BUILD;
  const cli = process.env.AUTOMATIZACAO_CODEX_VERSION;
  const destino = new URL("/api/interno/automatizacao-v2", process.env.AUTOMATIZACAO_V2_ERP_URL || process.env.AUTOMATIZACAO_ERP_URL);
  const browser = configurarBrowserWorker();
  if (!token || !workerBuild || !cli || !/^[a-zA-Z0-9._+-]{1,80}$/.test(workerBuild) || !/^[a-zA-Z0-9._+-]{1,80}$/.test(cli) || destino.protocol !== "https:" || !browser || !process.env.AUTOMATIZACAO_BROWSER_MCP_URL) throw new Error("CONFIGURACAO_V2");
  const executable = process.env.CODEX_CLI_PATH || "codex";
  const env = ambienteWorkerCodex();
  const versao = await executarCodexCli({ executable, args: ["--version"], cwd: tmpdir(), env, timeoutMs: 10_000 });
  if (versao.stdout.trim().split(/\s+/).at(-1) !== cli) throw new Error("VERSAO_CLI");
  const ajuda = await executarCodexCli({ executable, args: ["exec", "--help"], cwd: tmpdir(), env, timeoutMs: 10_000 });
  if (["--json", "--output-schema", "--output-last-message", "--ephemeral", "--ignore-user-config"].some(flag => !ajuda.stdout.includes(flag))) throw new Error("CAPACIDADES_CLI");
  const login = await executarCodexCli({ executable, args: ["login", "status"], cwd: tmpdir(), env, timeoutMs: 10_000 });
  if (!/logged in using chatgpt/i.test(`${login.stdout}\n${login.stderr}`)) throw new Error("AUTH_CHATGPT");
  const cliente = criarClienteFilaWorker({ destino, token, registrarFalha: evento => console.error(evento) });
  const api: ApiWorkerV2 = (corpo, timeout) => cliente(corpo, timeout);
  while (!parar.signal.aborted && (opcoesConsumidor.maxFasesPorProcesso === null || fasesProcessadas < opcoesConsumidor.maxFasesPorProcesso)) {
    try {
      const iniciadaEm = performance.now();
      const reserva = respostaReservaV2Schema.parse(await api({ protocolo: 2, acao: "reservar", capacidades: [CAPACIDADE_WORKER_V2], workerBuild, cli }));
      const trabalho = reserva.trabalho;
      if (!trabalho) {
        await esperar(Math.max(1_000, reserva.aguardarMs), undefined, { signal: parar.signal });
        continue;
      }
      if (trabalho.versoes.workerBuild !== workerBuild || trabalho.versoes.cli !== cli) throw new Error("AUDITORIA_EXECUTOR");
      fasesProcessadas++;
      const fim = new AbortController();
      const signal = AbortSignal.any([fim.signal, parar.signal]);
      const renovacao = renovarEnquantoValida({
        iniciadaEm, signal, agora: () => performance.now(),
        esperar: ms => esperar(ms, undefined, { signal }).catch(() => {}),
        renovar: async timeout => {
          const r = await api({ protocolo: 2, acao: "renovar", reserva: trabalho.reserva }, timeout);
          return typeof r === "object" && r !== null && "ok" in r && r.ok === true;
        },
      }).then(valida => { if (!valida) fim.abort(); });
      try {
        console.info(JSON.stringify({ etapa: "V2_INICIANDO_FASE", fase: trabalho.checkpoint.fase, revisao: trabalho.revisao, workerBuild, cli, protocolo: 2 }));
        const resultado = await consumirFaseWorkerV2({ trabalho, api, signal, tamanhoLote: opcoesConsumidor.tamanhoLote,
          executar: async options => {
            const cwd = await mkdtemp(join(tmpdir(), "erp-automatizacao-v2-"));
            try {
              const schemaPath = join(cwd, "schema.json"), saidaPath = join(cwd, "resultado.json");
              await writeFile(schemaPath, JSON.stringify(options.schema), { mode: 0o600, flag: "wx" });
              await writeFile(saidaPath, "", { mode: 0o600, flag: "wx" });
              await executarCodexCli({ executable, cwd, env, timeoutMs: options.prepararDespacho(),
                signal: options.signal, onEvento: options.onEvento,
                args: ["exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--json", "--color", "never",
                  "--output-schema", schemaPath, "--output-last-message", saidaPath,
                  "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", 'forced_login_method="chatgpt"',
                  ...browser.argsCodex, ...["shell_tool", "unified_exec", "apps", "plugins", "memories", "multi_agent", "image_generation"].flatMap(feature => ["-c", `features.${feature}=false`]), "-"],
                stdin: options.prompt });
              const arquivo = await stat(saidaPath);
              if (!arquivo.isFile() || !arquivo.size || arquivo.size > 512_000) throw new Error("SAIDA_INVALIDA");
              return JSON.parse(await readFile(saidaPath, "utf8"));
            } finally { await rm(cwd, { recursive: true, force: true }); }
          },
        });
        console.info(JSON.stringify({ etapa: "V2_FASE_REGISTRADA", fase: trabalho.checkpoint.fase, desfecho: resultado?.desfecho ?? "INTERROMPIDA" }));
      } finally { fim.abort(); await renovacao; }
    } catch {
      if (!parar.signal.aborted) {
        console.error("V2: fase indisponível ou resultado não registrado. Estado incerto exige reconciliação; detalhes privados omitidos.");
        await esperar(10_000, undefined, { signal: parar.signal }).catch(() => {});
      }
    }
  }
}

main().catch(() => {
  console.error("V2 não iniciou. Confira a configuração do worker, modo exclusivo, build, CLI ChatGPT e MCP persistente.");
  process.exitCode = 1;
});
