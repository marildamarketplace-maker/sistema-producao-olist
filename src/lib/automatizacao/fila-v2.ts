import { restantePreparacao, MOTIVO_LIMITE_PREPARACAO } from "./preparacao-impulsionamento";
import { FLUXO_OFERTAS_ANUNCIO } from "./ofertas-anuncio-v2";
import { reservarOfertaAnuncio, persistirOfertaAnuncio } from "./fila-ofertas-anuncio";
import { impulsionamentoConcluido, CAPACIDADE_IMPULSIONAMENTO_V2 } from "./etapas-v2";
import { alvoImpulsionamento, resultadoImpulsionamentoSchema } from "./resultado-impulsionamento";
import { persistirResultadoImpulsionamento } from "./persistir-resultado-impulsionamento";
import { SOLICITACAO_MANUAL_IMEDIATA } from "./solicitacao-manual";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { comporIntervencao, nomeHabilidadeIntervencao } from "./intervencao-compartilhada";
import { colocarEmQuarentena, ConflitoAutomatizacao, lerRecursoBrowser, travarAplicativoBrowser } from "./recurso-browser";
import { prazoReservaMs } from "./renovacao";
import { notificarFimV2 } from "./notificacao-v2";
import { encerrarFaseV2 } from "./encerramento-fase-v2";
import { persistirFaseEtapasV2 } from "./fila-etapas-v2";
import { checkpointDoFluxoV2, fluxosSuportadosV2, trabalhoEtapasV2Schema, type OperacaoConsumidorV2, type RespostaConfiguracaoConsumidorV2 } from "./protocolo-fluxos-v2";
import { checkpointInicialEtapasV2, etapaPendenteV2, faseMutanteEtapasV2, faseAtualEtapasV2, fluxoEtapasV2Schema, hashProgressoEtapasV2, resumoEtapasV2 } from "./etapas-v2";
import {
  checkpointV2Schema, LIMITES_V2, respostaFaseV2Schema, trabalhoV2Schema,
  validarTransicaoCheckpointV2, validarConclusaoFaseV2, verificarPrazoEscritaV2, versoesTrabalhoV2Schema,
  operacaoIncertaV2Schema, type CheckpointV2, type OperacaoWorkerV2,
  faseV2Schema,
  anunciosHabilitadosV2, anunciosPendentesV2, anunciosAlteradosV2, faseExecucaoV2,
  tamanhoPersistenciaCheckpointV2, respostaConfiguracaoV2Schema, type RespostaConfiguracaoV2,
} from "./protocolo-v2";

type Tx = Prisma.TransactionClient;
type Escopo = { id: string; aplicativoId: string };
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const vazia = { trabalho: null, aguardarMs: 30_000 };

export function checkpointInicialV2(agora: Date): CheckpointV2 {
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(agora);
  const parte = (tipo: string) => partes.find((p) => p.type === tipo)!.value;
  const dataBase = `${parte("year")}-${parte("month")}-${parte("day")}`;
  const fim = new Date(`${dataBase}T23:59:59-03:00`);
  fim.setUTCDate(fim.getUTCDate() + 2);
  return checkpointV2Schema.parse({ versao: 1, loja: "meuryshop", fase: "PREPARAR",
    contexto: { timezone: "America/Sao_Paulo", dataBase, mesFonte: Number(parte("month")), anoFonte: Number(parte("year")), limiteInicio: agora.toISOString(), limiteFim: fim.toISOString() },
    campanha: { id: null, inicio: null, fim: null, capacidade: 20 },
    fonte: { pagina: 1, paginasLidas: [], coberturaCompleta: false, esgotada: false },
    candidatos: [], anunciosConfirmados: [], reconciliacaoObrigatoria: true, ultimaVerificacaoEm: null,
  });
}

export function resumoCheckpointV2(cp: CheckpointV2, revisao: number, pendencia: string | null = null) {
  return { fase: cp.fase, capacidade: cp.campanha.capacidade, habilitados: anunciosHabilitadosV2(cp).length,
    candidatos: cp.candidatos.length, ultimaEvolucaoEm: cp.ultimaVerificacaoEm, ofertaId: cp.campanha.id, pendencia, revisao };
}

function progresso(cp: CheckpointV2) {
  return createHash("sha256").update(JSON.stringify([
    cp.campanha.id, [...new Set(cp.fonte.paginasLidas)].sort((a, b) => a - b), cp.fonte.esgotada, cp.fonte.coberturaCompleta,
    cp.candidatos.map((a) => [a.anuncioId, a.variantes.map((v) => v.varianteId).sort()]).sort(),
    cp.anunciosConfirmados.map((a) => [a.anuncioId, a.variantes.map((v) => v.varianteId).sort()]).sort(),
    cp.observacoesRemotas.map((o) => [o.anuncioId, o.estado]).sort(),
  ])).digest("hex");
}

async function evento(tx: Tx, escopo: Escopo, execucaoId: string, reserva: string | null, tipo: string, dados: unknown, idOperacao?: string) {
  return tx.eventoAutomatizacaoV2.create({ data: { aplicativoId: escopo.aplicativoId, execucaoId, reserva, tipo, dados: json(dados), idOperacao } });
}

/** Retenção privada, limitada; o consumidor chama somente na primeira fase de cada job. */
export async function limparEventosV2(aplicativoId: string, db: Pick<PrismaClient, "$executeRaw"> = prisma) {
  return db.$executeRaw`DELETE FROM automatizacao_evento_v2 WHERE id IN (
    SELECT v.id FROM automatizacao_evento_v2 v JOIN automatizacao_execucao e ON e.id = v."execucaoId"
    WHERE v."aplicativoId" = ${aplicativoId}::uuid AND v."criadoEm" < now() - interval '30 days'
      AND e.status IN ('CONCLUIDA','FALHA_FINAL','SUBSTITUIDA')
    ORDER BY v."criadoEm", v.id LIMIT 100
  )`;
}

type ValidacaoV2 = Extract<OperacaoConsumidorV2, { acao: "validar" }>;
type MutacaoV2 = Exclude<OperacaoConsumidorV2, ValidacaoV2>;
type RespostaMutacaoFilaV2 = Awaited<ReturnType<typeof operarMutacaoFilaV2>>;
type RespostaFilaLegadaV2 = {
  trabalho: import("./protocolo-v2").TrabalhoV2 | null; aguardarMs: number; ok?: undefined; revisao?: undefined; status?: undefined;
} | { ok: boolean; revisao: number; status?: string; trabalho?: undefined; aguardarMs?: undefined } | null;

export function operarFilaV2(escopo: Escopo, op: ValidacaoV2, db?: PrismaClient): Promise<RespostaConfiguracaoV2 | RespostaConfiguracaoConsumidorV2>;
export function operarFilaV2(escopo: Escopo, op: Exclude<OperacaoWorkerV2, ValidacaoV2>, db?: PrismaClient): Promise<RespostaFilaLegadaV2>;
export function operarFilaV2(escopo: Escopo, op: MutacaoV2, db?: PrismaClient): Promise<RespostaMutacaoFilaV2>;
export function operarFilaV2(escopo: Escopo, op: OperacaoConsumidorV2, db?: PrismaClient): Promise<RespostaConfiguracaoV2 | RespostaConfiguracaoConsumidorV2 | RespostaMutacaoFilaV2>;
export async function operarFilaV2(escopo: Escopo, op: OperacaoConsumidorV2, db: PrismaClient = prisma): Promise<RespostaConfiguracaoV2 | RespostaConfiguracaoConsumidorV2 | RespostaMutacaoFilaV2 | RespostaFilaLegadaV2> {
  // Preflight autenticado: não reserva tarefas, adquire locks nem altera leases.
  if (op.acao === "validar") {
    const { modo, estado } = await lerRecursoBrowser(escopo.aplicativoId, db);
    const resposta = respostaConfiguracaoV2Schema.parse({ ok: true, protocolo: 2, modo, estado });
    return "capacidades" in op ? { ...resposta, capacidades: op.capacidades.filter(c => fluxosSuportadosV2([c]).length > 0) } : resposta;
  }
  return operarMutacaoFilaV2(escopo, op, db);
}

async function operarMutacaoFilaV2(escopo: Escopo, op: MutacaoV2, db: PrismaClient) {
  return db.$transaction(async (tx) => {
    await travarAplicativoBrowser(tx, escopo.aplicativoId);
    const recurso = await tx.recursoBrowserAutomatizacao.findUnique({ where: { aplicativoId: escopo.aplicativoId } });
    const agora = new Date();
    if (op.acao === "reservar") {
      const fluxos = fluxosSuportadosV2(op.capacidades);
      if (!fluxos.length) return vazia;
      if (!recurso || recurso.modo !== "V2" || recurso.estado === "QUARENTENA") return vazia;
      if (recurso.estado === "OCUPADO") {
        if (!recurso.reservaAte || recurso.reservaAte <= agora) await colocarEmQuarentena(tx, escopo.aplicativoId, "RESERVA_VENCIDA_SEM_PROVA_DE_ENCERRAMENTO");
        return vazia;
      }
      const [chave] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM automatizacao_execucao
        WHERE "aplicativoId" = ${escopo.aplicativoId}::uuid AND motor = 'V2' AND fluxo IN (${Prisma.join(fluxos)})
          AND status IN ('PENDENTE','AGUARDANDO_RETRY') AND "cancelamentoSolicitadoEm" IS NULL AND "disponivelEm" <= now()
        ORDER BY "disponivelEm", id LIMIT 1 FOR UPDATE SKIP LOCKED
      `;
      if (!chave) return vazia;
      const ex = await tx.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: chave.id },
        include: { versao: { select: { id: true, numero: true, markdown: true } } } });
      if (ex.fluxo === FLUXO_OFERTAS_ANUNCIO) return reservarOfertaAnuncio(tx, ex, escopo, op, agora);
      const salvo = ex.checkpointV2 ? checkpointDoFluxoV2(ex.fluxo, ex.checkpointV2)
        : ex.fluxo === "SHOPEE_OFERTA_RELAMPAGO" ? checkpointInicialV2(agora) : checkpointInicialEtapasV2(fluxoEtapasV2Schema.parse(ex.fluxo), agora);
      if (salvo.versao === 3) throw new ConflitoAutomatizacao("Checkpoint de ofertas fora do fluxo.");
      const cp = salvo.versao === 1 ? { ...salvo, fase: faseExecucaoV2(salvo) } : { ...salvo, fase: faseAtualEtapasV2(salvo) };
      if (cp.versao === 2 && cp.fluxo === "SHOPEE_IMPULSIONAMENTO" && cp.fase === "VERIFICAR" &&
        (!cp.impulsionamento.verificacaoFinal || agora.getTime() - new Date(cp.impulsionamento.verificacaoFinal.iniciadaEm).getTime() > 1_200_000)) {
        cp.impulsionamento.verificacaoFinal = { iniciadaEm: agora.toISOString(), anuncios: [] };
      }
      const resumir = (pendencia: string | null = null) => cp.versao === 1 ? resumoCheckpointV2(cp, ex.revisaoCheckpoint, pendencia) : resumoEtapasV2(cp, ex.revisaoCheckpoint, pendencia);
      if (!ex.fasesV2) await limparEventosV2(escopo.aplicativoId, tx);
      if (ex.intencaoV2) {
        await tx.recursoBrowserAutomatizacao.update({ where: { aplicativoId: escopo.aplicativoId }, data: { execucaoId: ex.id, estado: "QUARENTENA", motivo: "INTENCAO_NAO_ENCERRADA", revisao: { increment: 1 } } });
        await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { status: "QUARENTENA" } });
        return vazia;
      }
      const preparandoShopee = cp.versao === 2 && cp.fluxo === "SHOPEE_IMPULSIONAMENTO" && !impulsionamentoConcluido(cp) && (cp.fase === "PREPARAR" || cp.fase === "EXECUTAR" && !faseMutanteEtapasV2(cp));
      const legadoSemFonte = preparandoShopee && cp.versao === 2 && cp.fluxo === "SHOPEE_IMPULSIONAMENTO" && cp.fase === "PREPARAR" && cp.objetivo !== null && !cp.impulsionamento.fonte.calendario;
      const restante = preparandoShopee ? restantePreparacao(ex, agora) : LIMITES_V2.timeoutFaseMs;
      const rotina = ex.fluxo === "SHOPEE_IMPULSIONAMENTO" ? await tx.rotinaAutomatizacao.findUniqueOrThrow({ where: { id: ex.rotinaId }, select: { impulsionamentoLiberadoEm: true } }) : null;
      const semConfirmacoes = cp.versao === 2 && cp.impulsionamento && !cp.impulsionamento.candidatos.some(c => c.estado === "CONFIRMADO");
      const manual = semConfirmacoes && rotina?.impulsionamentoLiberadoEm && rotina.impulsionamentoLiberadoEm > agora
        ? await tx.eventoAutomatizacaoV2.findFirst({ where: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id,
          tipo: SOLICITACAO_MANUAL_IMEDIATA, idOperacao: SOLICITACAO_MANUAL_IMEDIATA }, select: { id: true } }) : null;
      if (semConfirmacoes && rotina?.impulsionamentoLiberadoEm && rotina.impulsionamentoLiberadoEm > agora && !ex.intencaoV2 && !manual) {
        await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: rotina.impulsionamentoLiberadoEm } });
        return vazia;
      }
      const semMargemPreparacao = preparandoShopee && restante < LIMITES_V2.minimoPreparacaoFaseMs;
      if (ex.fasesV2 >= 100 || ex.iniciadaV2 && agora.getTime() - ex.iniciadaV2.getTime() >= 7_200_000 || semMargemPreparacao || legadoSemFonte) {
        const motivo = legadoSemFonte ? "Checkpoint anterior sem fonte do calendário. Reconcilie o estado remoto e inicie uma execução com a configuração atual." : semMargemPreparacao ? `${MOTIVO_LIMITE_PREPARACAO} É necessário ao menos um minuto restante para iniciar outra fase com segurança.` : "Limite de fases ou duração da execução atingido.";
        const reserva = randomUUID();
        await tx.tentativaAutomatizacao.create({ data: { id: reserva, execucaoId: ex.id, worker: escopo.id, rodada: ex.rodada, status: "FALHA_FINAL", resultado: motivo, encerradaEm: agora } });
        await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { status: "FALHA_FINAL", resumoV2: json(resumir(motivo)) } });
        await evento(tx, escopo, ex.id, reserva, "LIMITE_EXECUCAO", { motivo });
        await notificarFimV2(tx, escopo.aplicativoId, ex.rotinaId, reserva, "FALHA_FINAL", motivo, `⚠️ Shopee: ${motivo}`, agora);
        return vazia;
      }
      const snapshot = ex.versoesV2 ? versoesTrabalhoV2Schema.parse(ex.versoesV2) : null;
      const compartilhada = snapshot?.compartilhadaId
        ? await tx.versaoHabilidadeAutomatizacao.findFirst({ where: { id: snapshot.compartilhadaId, aplicativoId: escopo.aplicativoId }, select: { id: true, markdown: true } })
        : !snapshot ? (await tx.habilidadeAutomatizacao.findMany({ where: { aplicativoId: escopo.aplicativoId, nome: nomeHabilidadeIntervencao, arquivada: false }, take: 2,
          select: { versoes: { orderBy: { numero: "desc" }, take: 1, select: { id: true, markdown: true } } } })).flatMap((h) => h.versoes) : [];
      const shared = Array.isArray(compartilhada) ? compartilhada.length === 1 ? compartilhada[0] : null : compartilhada;
      const markdown = comporIntervencao(ex.versao.markdown, shared?.markdown);
      const hashPrompt = createHash("sha256").update(markdown).digest("hex");
      if (snapshot && snapshot.hashPrompt !== hashPrompt) throw new ConflitoAutomatizacao("O prompt ancorado mudou.");
      const versoes = { tarefaId: ex.versao.id, tarefaNumero: ex.versao.numero, compartilhadaId: shared?.id ?? null, hashPrompt, workerBuild: op.workerBuild, cli: op.cli };
      const reserva = randomUUID();
      const reservaAte = new Date(agora.getTime() + prazoReservaMs);
      await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: {
        status: "EM_EXECUCAO", reserva, reservaAte, worker: escopo.id,
        preparacaoInicioEm: preparandoShopee ? ex.preparacaoInicioEm ?? agora : ex.preparacaoInicioEm,
        preparacaoFases: ex.preparacaoFases,
        checkpointV2: json(cp), resumoV2: json(resumir()), versoesV2: json(versoes),
        iniciadaV2: ex.iniciadaV2 ?? agora, fasesV2: { increment: 1 }, hashInicioV2: cp.versao === 1 ? progresso(cp) : hashProgressoEtapasV2(cp),
      } });
      await tx.tentativaAutomatizacao.create({ data: { id: reserva, execucaoId: ex.id, worker: escopo.id, rodada: ex.rodada } });
      await tx.recursoBrowserAutomatizacao.update({ where: { aplicativoId: escopo.aplicativoId }, data: { estado: "OCUPADO", reserva, execucaoId: ex.id, worker: escopo.id, reservaAte, motivo: null, revisao: { increment: 1 }, atualizadoEm: agora } });
      let alvoPiloto = cp.versao === 2 && op.capacidades.some(c => c === CAPACIDADE_IMPULSIONAMENTO_V2) ? alvoImpulsionamento(cp) : null;
      if (alvoPiloto?.tipo === "CONFERIR") {
        const pronta = await tx.eventoAutomatizacaoV2.findFirst({ where: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, tipo: "RESULTADO_ETAPA",
          criadoEm: { gte: new Date(agora.getTime()-90_000) }, AND: [
            { dados: { path: ["rodada"], equals: ex.rodada } },
            { dados: { path: ["observacao", "etapaId"], equals: alvoPiloto.etapaId } },
            { dados: { path: ["observacao", "anuncioId"], equals: alvoPiloto.anuncioId } },
            { dados: { path: ["observacao", "situacao"], equals: "DISPONIVEL" } }],
        }, select: { dados: true }, orderBy: [{ criadoEm: "desc" }, { id: "desc" }] });
        const d = pronta?.dados;
        const r = resultadoImpulsionamentoSchema.safeParse(d && typeof d === "object" && !Array.isArray(d) ? d.observacao : null);
        if (r.success && agora.getTime() - new Date(r.data.observadoEm).getTime() <= 90_000 && cp.versao === 2) alvoPiloto = alvoImpulsionamento(cp, true);
      }
      const etapaOriginal = cp.versao === 2 && cp.fase === "EXECUTAR" ? etapaPendenteV2(cp) : undefined;
      const etapa = etapaOriginal && alvoPiloto?.tipo === "CONFERIR" ? { ...etapaOriginal, tipo: "LEITURA" as const } : etapaOriginal;
      await evento(tx, escopo, ex.id, reserva, "FASE_INICIADA", { fase: cp.fase, revisao: ex.revisaoCheckpoint, workerBuild: op.workerBuild, cli: op.cli,
        ...(alvoPiloto ? { alvoImpulsionamento: alvoPiloto } : {}),
        ...(cp.versao === 2 ? { etapa: etapa ? { id: etapa.id, alvo: etapa.alvo, tipo: etapa.tipo } : null,
          reconciliacaoObrigatoria: cp.reconciliacaoObrigatoria } : {}),
      });
      const trabalho = { execucaoId: ex.id, reserva, revisao: ex.revisaoCheckpoint, checkpoint: cp, markdown, timeoutMs: Math.min(LIMITES_V2.timeoutFaseMs, restante), versoes };
      return { trabalho: cp.versao === 1 ? trabalhoV2Schema.parse(trabalho) : trabalhoEtapasV2Schema.parse({ ...trabalho, fluxo: cp.fluxo, ...(alvoPiloto ? { alvoImpulsionamento: alvoPiloto } : {}) }), aguardarMs: 0 };
    }

    const [chave] = await tx.$queryRaw<{ id: string }[]>`
      SELECT e.id FROM automatizacao_execucao e JOIN automatizacao_tentativa t ON t."execucaoId" = e.id
      WHERE e."aplicativoId" = ${escopo.aplicativoId}::uuid AND e.motor = 'V2' AND t.id = ${op.reserva}::uuid AND t.worker = ${escopo.id}
      FOR UPDATE OF e
    `;
    if (!chave) return null;
    const ex = await tx.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: chave.id } });
    const tentativa = await tx.tentativaAutomatizacao.findUniqueOrThrow({ where: { id: op.reserva } });
    if (op.acao === "finalizar" && tentativa.encerradaEm) return { ok: true, revisao: ex.revisaoCheckpoint, status: tentativa.status };
    if (!recurso || recurso.modo !== "V2" || recurso.estado !== "OCUPADO" || recurso.reserva !== op.reserva || recurso.worker !== escopo.id || ex.reserva !== op.reserva || ex.status !== "EM_EXECUCAO") return null;
    if (!ex.reservaAte || ex.reservaAte <= agora || !recurso.reservaAte || recurso.reservaAte <= agora) {
      await colocarEmQuarentena(tx, escopo.aplicativoId, "RESERVA_VENCIDA_SEM_PROVA_DE_ENCERRAMENTO");
      return null;
    }
    if (op.acao === "renovar") {
      const reservaAte = new Date(agora.getTime() + prazoReservaMs);
      await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { reservaAte } });
      await tx.recursoBrowserAutomatizacao.update({ where: { aplicativoId: escopo.aplicativoId }, data: { reservaAte, atualizadoEm: agora } });
      return { ok: true, revisao: ex.revisaoCheckpoint, cancelar: !!ex.cancelamentoSolicitadoEm };
    }
    if (op.acao === "eventos") {
      const total = await tx.eventoAutomatizacaoV2.count({ where: { reserva: op.reserva, tipo: "FERRAMENTA" } });
      const totalExecucao = await tx.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id } });
      if (total + op.eventos.length > LIMITES_V2.eventosPorFase || totalExecucao + op.eventos.length > (ex.fluxo===FLUXO_OFERTAS_ANUNCIO ? LIMITES_V2.maxFases*(LIMITES_V2.eventosPorFase+6) : 6_000)) throw new ConflitoAutomatizacao("Limite de eventos atingido.");
      await tx.eventoAutomatizacaoV2.createMany({ data: op.eventos.map((dados) => ({ aplicativoId: escopo.aplicativoId, execucaoId: ex.id, reserva: op.reserva, tipo: "FERRAMENTA", dados: json(dados) })) });
      return { ok: true, revisao: ex.revisaoCheckpoint };
    }
    if (ex.cancelamentoSolicitadoEm && (op.acao === "intencao" || op.acao === "intencao_oferta")) throw new ConflitoAutomatizacao("Cancelamento solicitado; novas ações estão suspensas.");
    if (ex.fluxo === FLUXO_OFERTAS_ANUNCIO) return persistirOfertaAnuncio({ tx, ex, tentativa, escopo, op, agora });
    if (op.acao === "resultado_oferta" || op.acao === "intencao_oferta" || op.acao === "fonte_oferta") throw new ConflitoAutomatizacao("Operação restrita ao fluxo de ofertas por anúncio.");
    if (op.acao === "resultado_etapa") return persistirResultadoImpulsionamento({ tx, ex, aplicativoId: escopo.aplicativoId, agora, op });
    if (op.revisaoEsperada !== ex.revisaoCheckpoint) throw new ConflitoAutomatizacao("Checkpoint mudou; reconcilie antes de gravar.");
    if (ex.fluxo !== "SHOPEE_OFERTA_RELAMPAGO") return persistirFaseEtapasV2({ tx, ex, tentativa, escopo, op, agora });
    const anterior = checkpointV2Schema.parse(ex.checkpointV2);
    const inicioFase = await tx.eventoAutomatizacaoV2.findFirst({ where: {
      execucaoId: ex.id, aplicativoId: escopo.aplicativoId, reserva: op.reserva, tipo: "FASE_INICIADA",
    }, select: { dados: true } });
    const dadosInicio = inicioFase?.dados;
    const faseAncorada = faseV2Schema.safeParse(dadosInicio && typeof dadosInicio === "object" && !Array.isArray(dadosInicio) ? dadosInicio.fase : undefined);
    if (!faseAncorada.success) throw new ConflitoAutomatizacao("Fase autorizada da reserva indisponível; reconcilie antes de continuar.");
    const faseExecutada = faseAncorada.data;
    if (op.acao === "intencao") {
      if (op.tipo === "EXECUTAR_ETAPA") throw new ConflitoAutomatizacao("A intenção não pertence ao fluxo de ofertas.");
      const previa = await tx.eventoAutomatizacaoV2.findUnique({ where: { execucaoId_idOperacao: { execucaoId: ex.id, idOperacao: op.idOperacao } }, select: { dados: true, reserva: true } });
      const dados = { tipo: op.tipo, recurso: op.recurso };
      if (previa) {
        const aberta = ex.intencaoV2 ? operacaoIncertaV2Schema.parse(ex.intencaoV2) : null;
        if (previa.reserva !== op.reserva || aberta?.idOperacao !== op.idOperacao || !isDeepStrictEqual(previa.dados, json(dados)) ||
          !isDeepStrictEqual(json({ tipo: aberta.tipo, recurso: aberta.recurso }), json(dados))) {
          throw new ConflitoAutomatizacao("Identificador de operação encerrado ou reutilizado fora da intenção e da reserva originais.");
        }
        return { ok: true, revisao: ex.revisaoCheckpoint };
      }
      if (ex.intencaoV2) throw new ConflitoAutomatizacao("Existe intenção em aberto; reconcilie antes de outra ação.");
      if (anterior.ultimaOperacaoIncerta) throw new ConflitoAutomatizacao("Reconcilie a operação incerta antes de outra intenção.");
      try { verificarPrazoEscritaV2(anterior, agora); }
      catch { throw new ConflitoAutomatizacao("O período não permite novas escritas."); }
      if (ex.fasesV2 >= 100 || ex.iniciadaV2 && agora.getTime() - ex.iniciadaV2.getTime() >= 7_200_000) throw new ConflitoAutomatizacao("Limite de execução atingido.");
      if (anterior.reconciliacaoObrigatoria || anterior.campanha.inicio !== op.recurso.inicio || anterior.campanha.fim !== op.recurso.fim || anterior.campanha.id !== op.recurso.ofertaId) throw new ConflitoAutomatizacao("Intenção divergente do checkpoint reconciliado.");
      if ((op.tipo === "CRIAR_OFERTA" && faseExecutada !== "CRIAR") || (op.tipo === "PREENCHER_LOTE" && faseExecutada !== "PREENCHER")) throw new ConflitoAutomatizacao("Ação incompatível com a fase autorizada da reserva.");
      if (new Set(op.recurso.anuncioIds).size !== op.recurso.anuncioIds.length || op.recurso.anuncioIds.some((id) => !anterior.candidatos.some((a) => a.anuncioId === id))) throw new ConflitoAutomatizacao("Lote fora dos candidatos autorizados.");
      if (op.tipo === "PREENCHER_LOTE" && op.recurso.anuncioIds.some(id => !anunciosPendentesV2(anterior).some(a => a.anuncioId === id))) throw new ConflitoAutomatizacao("Lote exige anúncio pendente de preenchimento ou reparo.");
      await evento(tx, escopo, ex.id, op.reserva, "INTENCAO", dados, op.idOperacao);
      await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { intencaoV2: json({ idOperacao: op.idOperacao, ...dados }) } });
      return { ok: true, revisao: ex.revisaoCheckpoint };
    }
    const proximo = op.checkpoint ? checkpointV2Schema.parse(op.checkpoint) : anterior;
    try { validarTransicaoCheckpointV2(anterior, proximo, agora); }
    catch { throw new ConflitoAutomatizacao("Transição de checkpoint inválida; preserve o escopo e o progresso confirmado."); }
    if (tamanhoPersistenciaCheckpointV2(proximo) > LIMITES_V2.checkpointBytes) throw new ConflitoAutomatizacao("Checkpoint acima do limite em bytes de JSONB, incluindo recuperação.");
    const revisao = ex.revisaoCheckpoint + 1;
    const intencao = ex.intencaoV2 ? operacaoIncertaV2Schema.parse(ex.intencaoV2) : null;
    const novos = proximo.anunciosConfirmados.filter((a) => !anterior.anunciosConfirmados.some((p) => p.anuncioId === a.anuncioId));
    const alterados = anunciosAlteradosV2(anterior, proximo);
    if (faseExecutada === "CRIAR" && novos.length) throw new ConflitoAutomatizacao("Criar cabeçalho não confirma produtos habilitados.");
    if (faseExecutada === "CRIAR" && proximo.campanha.id !== anterior.campanha.id && intencao?.tipo !== "CRIAR_OFERTA") throw new ConflitoAutomatizacao("Criação exige intenção persistida.");
    if ((faseExecutada === "PREENCHER" || intencao?.tipo === "PREENCHER_LOTE") && alterados.some(id => intencao?.tipo !== "PREENCHER_LOTE" || !intencao.recurso.anuncioIds.includes(id))) throw new ConflitoAutomatizacao("Confirmação ou observação fora do lote da intenção.");
    if (op.acao === "finalizar" && op.desfecho === "SUCESSO" && faseExecutada !== "VERIFICAR") throw new ConflitoAutomatizacao("Sucesso exige uma fase final de verificação.");
    if (alterados.length || (op.acao === "finalizar" && ["SUCESSO", "SEM_TRABALHO"].includes(op.desfecho)) || anterior.ultimaOperacaoIncerta && !proximo.ultimaOperacaoIncerta) {
      if (anterior.ultimaOperacaoIncerta && !proximo.ultimaOperacaoIncerta && (!proximo.ultimaVerificacaoEm || agora.getTime() - new Date(proximo.ultimaVerificacaoEm).getTime() > LIMITES_V2.validadeVerificacaoMs)) throw new ConflitoAutomatizacao("Reconciliação exige leitura remota atual.");
      const snapshot = await tx.eventoAutomatizacaoV2.findFirst({ where: {
        reserva: op.reserva, tipo: "FERRAMENTA", dados: { path: ["tipo"], equals: "ferramenta_concluida" },
        AND: { dados: { path: ["ferramenta"], equals: "browser_snapshot" } },
      }, select: { id: true } });
      if (!snapshot) throw new ConflitoAutomatizacao("Conclusão ou reconciliação exige registro de leitura remota nesta fase.");
    }
    if (op.acao === "checkpoint") {
      // Intenção em aberto continua em aberto, mesmo se o agente trocar seu checkpoint.
      await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { checkpointV2: json(proximo), resumoV2: json(resumoCheckpointV2(proximo, revisao)), revisaoCheckpoint: revisao } });
      await evento(tx, escopo, ex.id, op.reserva, "CHECKPOINT", { fase: proximo.fase, revisao });
      return { ok: true, revisao };
    }
    return encerrarFaseV2({ tx, ex, tentativa, escopo, op, agora, faseExecutada, intencao, anterior, proximo,
      progresso, reconciliar: cp => ({ ...cp, fase: "PREPARAR" as const, reconciliacaoObrigatoria: true }),
      resumo: resumoCheckpointV2,
      validarConclusao: () => validarConclusaoFaseV2(respostaFaseV2Schema.parse({ desfecho: op.desfecho, checkpoint: proximo,
        resultado: op.resultado, resumoWhatsapp: op.resumoWhatsapp, formularioSalvo: true, evidencia: null }), agora),
    });
  });
}
