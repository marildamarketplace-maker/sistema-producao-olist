import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { abrirPonteProgresso } from "../src/lib/automatizacao/ponte-progresso";
import { setTimeout as esperar } from "node:timers/promises";
import { carregarAmbienteWorkerV2, ErroInicializacaoWorkerV2, prepararWorkerV2 } from "../src/lib/automatizacao/inicializacao-worker-v2";
import { renovarEnquantoValida } from "../src/lib/automatizacao/renovacao";
import { consumirFaseWorkerV2 } from "../src/lib/automatizacao/worker-v2";
import { consumirFaseEtapasV2 } from "../src/lib/automatizacao/worker-etapas-v2";
import { consumirOfertaAnuncio } from "../src/lib/automatizacao/worker-ofertas-anuncio";
import { FLUXO_OFERTAS_ANUNCIO } from "../src/lib/automatizacao/ofertas-anuncio-v2";
import { CAPACIDADES_CONSUMIDOR_V2, respostaReservaConsumidorV2Schema } from "../src/lib/automatizacao/protocolo-fluxos-v2";
import { executarCodexCli, type EventoSeguroCodex } from "../src/services/image-analysis/executarCodexCli";

const parar = new AbortController();
process.once("SIGINT", () => parar.abort());
process.once("SIGTERM", () => parar.abort());

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== "--validar")) throw new ErroInicializacaoWorkerV2("ARGUMENTOS");
  const source = await carregarAmbienteWorkerV2();
  const { opcoesConsumidor, workerBuild, cli, browser, executable, env, api } = await prepararWorkerV2({
    source, cwd: process.cwd(), signal: parar.signal, registrarFalha: evento => console.error(evento),
    informar: requisito => console.info(JSON.stringify({ etapa: "V2_VALIDANDO_CONFIGURACAO", requisito })),
  });
  console.info(JSON.stringify({ etapa: "V2_CONFIGURACAO_OK", workerBuild, cli, protocolo: 2,
    tamanhoLote: opcoesConsumidor.tamanhoLote, maxFasesPorProcesso: opcoesConsumidor.maxFasesPorProcesso }));
  if (args[0] === "--validar") return;
  let fasesProcessadas = 0;
  let aguardandoTrabalho = false;
  const scriptProgresso = resolve("scripts/automatizacao-progresso-mcp.ts");
  // O despacho isolado é compartilhado pelos fluxos; regras e checkpoints ficam nos runners.
  const executar = async (options: {
    schema: object; prompt: string; signal: AbortSignal;
    onEvento: (evento: EventoSeguroCodex) => void; prepararDespacho: () => number;
    registrarResultado?: (entrada: unknown) => Promise<{ ok: true }>;
    tipoProgresso?: "OFERTA";
  }) => {
    const cwd = await mkdtemp(join(tmpdir(), "erp-automatizacao-v2-"));
    let ponte: Awaited<ReturnType<typeof abrirPonteProgresso>> | undefined;
    try {
      ponte = options.registrarResultado ? await abrirPonteProgresso(options.registrarResultado, options.tipoProgresso === "OFERTA" ? 131_072 : 16_384) : undefined;
      const progresso = ponte ? Object.entries({ command: process.execPath, args: ["--import", resolve("node_modules/tsx/dist/loader.mjs"), scriptProgresso],
        env: { ERP_PROGRESSO_ENDPOINT: ponte.endpoint, ERP_PROGRESSO_TOKEN: ponte.token, ERP_PROGRESSO_TIPO: options.tipoProgresso ?? "IMPULSIONAMENTO" }, enabled_tools: ["registrar_resultado"], required: true, tool_timeout_sec: 25,
        default_tools_approval_mode: "approve" }).flatMap(([chave, valor]) => ["-c", `mcp_servers.progresso.${chave}=${typeof valor === "object" && !Array.isArray(valor)
          ? `{ ${Object.entries(valor).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(", ")} }` : JSON.stringify(valor)}`]) : [];
      const schemaPath = join(cwd, "schema.json"), saidaPath = join(cwd, "resultado.json");
      await writeFile(schemaPath, JSON.stringify(options.schema), { mode: 0o600, flag: "wx" });
      await writeFile(saidaPath, "", { mode: 0o600, flag: "wx" });
      await executarCodexCli({ executable, cwd, env, timeoutMs: options.prepararDespacho(),
        signal: options.signal, onEvento: options.onEvento,
        args: ["exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--json", "--color", "never",
          "--output-schema", schemaPath, "--output-last-message", saidaPath,
          "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", 'forced_login_method="chatgpt"',
          ...browser.argsCodex, ...progresso, ...["shell_tool", "unified_exec", "apps", "plugins", "memories", "multi_agent", "image_generation"].flatMap(feature => ["-c", `features.${feature}=false`]), "-"],
        stdin: options.prompt });
      const arquivo = await stat(saidaPath);
      if (!arquivo.isFile() || !arquivo.size || arquivo.size > 512_000) throw new Error("SAIDA_INVALIDA");
      return JSON.parse(await readFile(saidaPath, "utf8"));
    } finally { await ponte?.fechar(); await rm(cwd, { recursive: true, force: true }); }
  };
  while (!parar.signal.aborted && (opcoesConsumidor.maxFasesPorProcesso === null || fasesProcessadas < opcoesConsumidor.maxFasesPorProcesso)) {
    try {
      const iniciadaEm = performance.now();
      const reserva = respostaReservaConsumidorV2Schema.parse(await api({ protocolo: 2, acao: "reservar", capacidades: [...CAPACIDADES_CONSUMIDOR_V2], workerBuild, cli }));
      const trabalho = reserva.trabalho;
      if (!trabalho) {
        if (!aguardandoTrabalho) console.info(JSON.stringify({ etapa: "V2_AGUARDANDO_TRABALHO", capacidades: CAPACIDADES_CONSUMIDOR_V2 }));
        aguardandoTrabalho = true;
        await esperar(Math.max(1_000, reserva.aguardarMs), undefined, { signal: parar.signal });
        continue;
      }
      aguardandoTrabalho = false;
      if (trabalho.versoes.workerBuild !== workerBuild || trabalho.versoes.cli !== cli) throw new Error("AUDITORIA_EXECUTOR");
      fasesProcessadas++;
      const fim = new AbortController();
      const signal = AbortSignal.any([fim.signal, parar.signal]);
      const renovacao = renovarEnquantoValida({
        iniciadaEm, signal, agora: () => performance.now(),
        esperar: ms => esperar(ms, undefined, { signal }).catch(() => {}),
        renovar: async timeout => {
          const r = await api({ protocolo: 2, acao: "renovar", reserva: trabalho.reserva }, timeout);
          return typeof r === "object" && r !== null && "ok" in r && r.ok === true && !("cancelar" in r && r.cancelar === true);
        },
      }).then(valida => { if (!valida) fim.abort(); });
      try {
        const fluxo = "fluxo" in trabalho ? trabalho.fluxo : "SHOPEE_OFERTA_RELAMPAGO";
        console.info(JSON.stringify({ etapa: "V2_INICIANDO_FASE", fluxo, fase: trabalho.checkpoint.fase, revisao: trabalho.revisao, workerBuild, cli, protocolo: 2 }));
        const resultado = "fluxo" in trabalho && trabalho.fluxo === FLUXO_OFERTAS_ANUNCIO ? await consumirOfertaAnuncio({trabalho,api,signal,executar}) : "fluxo" in trabalho
          ? await consumirFaseEtapasV2({ trabalho, api, signal, executar })
          : await consumirFaseWorkerV2({ trabalho, api, signal, executar, tamanhoLote: opcoesConsumidor.tamanhoLote });
        console.info(JSON.stringify({ etapa: "V2_FASE_REGISTRADA", fluxo, fase: trabalho.checkpoint.fase, desfecho: resultado?.desfecho ?? "INTERROMPIDA" }));
      } finally { fim.abort(); await renovacao; }
    } catch {
      if (!parar.signal.aborted) {
        console.error("V2: fase indisponível ou resultado não registrado. Estado incerto exige reconciliação; detalhes privados omitidos.");
        await esperar(10_000, undefined, { signal: parar.signal }).catch(() => {});
      }
    }
  }
}

main().catch((erro: unknown) => {
  if (parar.signal.aborted) return;
  console.error(JSON.stringify({ etapa: "V2_CONFIGURACAO_INVALIDA",
    codigo: erro instanceof ErroInicializacaoWorkerV2 ? erro.codigo : "INICIALIZACAO",
    motivo: erro instanceof ErroInicializacaoWorkerV2 ? erro.message : "V2 não iniciou. Confira a instalação e os requisitos; detalhes privados omitidos." }));
  process.exitCode = 1;
});
