import { registrarIntervaloImpulsionamento } from "./intervalo-impulsionamento";
import { checkpointEtapasV2Schema, impulsionamentoConcluido } from "./etapas-v2";
import { resolveuCandidato, restantePreparacao, MOTIVO_LIMITE_PREPARACAO } from "./preparacao-impulsionamento";
import { Prisma, type ExecucaoAutomatizacao, type TentativaAutomatizacao } from "@prisma/client";
import { LIMITES_V2 } from "./protocolo-v2";
import { eventoConsumidorV2Schema } from "./protocolo-fluxos-v2";
import { tamanhoCheckpointJsonbV2 } from "./tamanho-checkpoint-v2";
import { ConflitoAutomatizacao } from "./recurso-browser";
import { notificarFimV2 } from "./notificacao-v2";

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

/** Ciclo comum: prova de encerramento, orçamento, lease e persistência independem da rotina. */
export async function encerrarFaseV2<C extends { fase: string }>(o: {
  tx: Prisma.TransactionClient; escopo: { id: string; aplicativoId: string };
  ex: ExecucaoAutomatizacao; tentativa: TentativaAutomatizacao; agora: Date;
  op: { reserva: string; desfecho: string; encerramentoComprovado: boolean; idOperacao: string | null; resultado: string; resumoWhatsapp: string };
  faseExecutada: string; intencao: { idOperacao: string } | null; anterior: C; proximo: C;
  progresso: (cp: C) => string; reconciliar: (cp: C) => C;
  resumo: (cp: C, revisao: number, pendencia: string | null) => unknown;
  validarConclusao: () => void;
  exigirTrilhaCompleta?: boolean;
  preparacaoShopee?: boolean;
  reconciliacaoConcluida?: boolean;
  avancoOperacional?: boolean;
}) {
  const { tx, ex, op, agora, escopo, tentativa, faseExecutada, intencao, anterior, proximo } = o;
  const trilha = await tx.eventoAutomatizacaoV2.findMany({
    where: { reserva: op.reserva, tipo: "FERRAMENTA" }, take: LIMITES_V2.eventosPorFase + 1, select: { dados: true },
  });
  const chamadas = new Map<string, number>();
  let turnoConcluido = false, trilhaInvalida = trilha.length > LIMITES_V2.eventosPorFase;
  let preparadas = 0, processosNaoIniciados = 0, houveEventoProvider = false;
  for (const { dados } of trilha) {
    const validado = eventoConsumidorV2Schema.safeParse(dados);
    if (!validado.success) { trilhaInvalida = true; continue; }
    const evento = validado.data;
    if (evento.tipo === "fase_preparada") {
      if (evento.fase === faseExecutada) preparadas++; else trilhaInvalida = true;
    } else if (evento.tipo === "processo_nao_iniciado") processosNaoIniciados++;
    else houveEventoProvider = true;
    if (evento.tipo === "turno_concluido") turnoConcluido = true;
    if (evento.tipo === "fluxo_invalido") trilhaInvalida = true;
    if (evento.tipo === "ferramenta_iniciada" || evento.tipo === "ferramenta_concluida" || evento.tipo === "ferramenta_falhou") {
      if (!evento.itemId) { trilhaInvalida = true; continue; }
      chamadas.set(evento.itemId, (chamadas.get(evento.itemId) ?? 0) + (evento.tipo === "ferramenta_iniciada" ? 1 : -1));
    }
  }
  const chamadaEmVoo = [...chamadas.values()].some(saldo => saldo !== 0);
  const naoIniciado = preparadas === 1 && processosNaoIniciados === 1 && !houveEventoProvider && ["FALHA_RECUPERAVEL", "FALHA_FINAL"].includes(op.desfecho);
  if (processosNaoIniciados && !naoIniciado) trilhaInvalida = true;
  const incerta = op.desfecho === "INCERTA" || !op.encerramentoComprovado || trilhaInvalida || chamadaEmVoo ||
    !!o.exigirTrilhaCompleta && (preparadas !== 1 || !turnoConcluido && !naoIniciado) ||
    !!intencao && ((!turnoConcluido && !naoIniciado) || intencao.idOperacao !== op.idOperacao);
  if (!incerta && ["CONTINUAR", "SUCESSO", "SEM_TRABALHO"].includes(op.desfecho)) {
    try { o.validarConclusao(); }
    catch { throw new ConflitoAutomatizacao("A conclusão exige verificação remota atual e os critérios do fluxo."); }
  }
  const cpAntes = ex.fluxo === "SHOPEE_IMPULSIONAMENTO" ? checkpointEtapasV2Schema.parse(anterior) : null;
  const cpDepois = cpAntes ? checkpointEtapasV2Schema.parse(proximo) : null;
  const emPreparacao = !!cpAntes && !impulsionamentoConcluido(cpAntes) && (o.preparacaoShopee ?? faseExecutada === "PREPARAR");
  const resolucaoPersistida = emPreparacao ? await tx.eventoAutomatizacaoV2.findFirst({ where: {
    execucaoId: ex.id, reserva: op.reserva, tipo: "CHECKPOINT", dados: { path: ["resolucao"], equals: true },
  }, select: { id: true } }) : null;
  const resolveu = !!cpAntes && !!cpDepois && (resolveuCandidato(cpAntes, cpDepois) || !!resolucaoPersistida);
  const preparacaoFases = resolveu ? 0 : emPreparacao ? ex.preparacaoFases + 1 : ex.preparacaoFases;
  const preparacaoInicioEm = resolveu ? null : emPreparacao ? ex.preparacaoInicioEm ?? tentativa.iniciadaEm : ex.preparacaoInicioEm;
  const limitePreparacao = emPreparacao && (restantePreparacao(ex, agora) <= 0 || !resolveu && restantePreparacao({ preparacaoInicioEm, preparacaoFases }, agora) <= 0);
  const avancou = !!o.avancoOperacional || o.progresso(proximo) !== (ex.hashInicioV2 ?? o.progresso(anterior));
  // Falha técnica e a leitura obrigatória de recuperação usam o orçamento de
  // falhas/fases; não esgotam a trava de progresso antes da próxima tentativa.
  const recuperacao = o.exigirTrilhaCompleta && !incerta &&
    (op.desfecho === "FALHA_RECUPERAVEL" || op.desfecho === "CONTINUAR" && o.reconciliacaoConcluida);
  const semProgresso = avancou ? 0 : recuperacao ? ex.semProgressoV2 : ex.semProgressoV2 + 1;
  const falhas = op.desfecho === "FALHA_RECUPERAVEL" ? ex.falhasV2 + 1 : avancou ? 0 : ex.falhasV2;
  const sucesso = op.desfecho === "SUCESSO" || op.desfecho === "SEM_TRABALHO";
  const dentroLimites = ex.fasesV2 < LIMITES_V2.maxFases && (!ex.iniciadaV2 || agora.getTime() - ex.iniciadaV2.getTime() < LIMITES_V2.execucaoMs);
  const continua = op.desfecho === "CONTINUAR" && semProgresso < LIMITES_V2.repeticoesSemAvanco && dentroLimites;
  const retry = op.desfecho === "FALHA_RECUPERAVEL" && falhas < LIMITES_V2.falhasEtapa && dentroLimites;
  const status = incerta ? "QUARENTENA" : ex.cancelamentoSolicitadoEm ? "CANCELADA" : limitePreparacao ? "FALHA_FINAL" : sucesso ? "CONCLUIDA" : continua || retry ? "AGUARDANDO_RETRY" : op.desfecho === "BLOQUEADA" ? "BLOQUEADA" : "FALHA_FINAL";
  const resultadoFinal = ex.cancelamentoSolicitadoEm && !incerta ? "Cancelamento confirmado após encerramento das chamadas. Efeitos já confirmados foram preservados." : limitePreparacao && !incerta ? MOTIVO_LIMITE_PREPARACAO : op.resultado;
  const resumoFinal = ex.cancelamentoSolicitadoEm && !incerta ? "Execução cancelada; efeitos confirmados preservados." : limitePreparacao && !incerta ? MOTIVO_LIMITE_PREPARACAO : op.resumoWhatsapp;
  const checkpoint = incerta || op.desfecho === "FALHA_RECUPERAVEL" ? o.reconciliar(proximo) : proximo;
  if (tamanhoCheckpointJsonbV2(checkpoint) > LIMITES_V2.checkpointBytes) throw new ConflitoAutomatizacao("Checkpoint final acima do limite em bytes de JSONB.");
  const revisao = ex.revisaoCheckpoint + 1;
  await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: {
    status, reserva: null, reservaAte: null, worker: null,
    preparacaoFases, preparacaoInicioEm,
    checkpointV2: json(checkpoint), resumoV2: json(o.resumo(checkpoint, revisao, status === "CONCLUIDA" ? null : resultadoFinal.slice(0, 360))),
    revisaoCheckpoint: revisao, falhasV2: falhas, semProgressoV2: semProgresso,
    intencaoV2: incerta ? ex.intencaoV2 ?? Prisma.DbNull : Prisma.DbNull,
    disponivelEm: new Date(agora.getTime() + (retry ? Math.min(300_000, LIMITES_V2.backoffInicialMs * 2 ** Math.max(0, falhas - 1)) : o.avancoOperacional ? 0 : LIMITES_V2.backoffInicialMs)),
  } });
  await tx.tentativaAutomatizacao.update({ where: { id: op.reserva }, data: { status, resultado: resultadoFinal, encerradaEm: agora } });
  await tx.recursoBrowserAutomatizacao.update({ where: { aplicativoId: escopo.aplicativoId }, data: {
    estado: incerta ? "QUARENTENA" : "LIVRE", reserva: incerta ? op.reserva : null, execucaoId: incerta ? ex.id : null,
    worker: incerta ? escopo.id : null, reservaAte: null, motivo: incerta ? "CHAMADA_OU_EFEITO_SEM_ENCERRAMENTO_COMPROVADO" : null,
    revisao: { increment: 1 }, atualizadoEm: agora,
  } });
  await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, reserva: op.reserva,
    tipo: "FASE_ENCERRADA", dados: json({ fase: checkpoint.fase, revisao, motivo: status, idOperacao: op.idOperacao }) } });
  if (cpAntes && cpDepois) await registrarIntervaloImpulsionamento(tx, ex, cpAntes, cpDepois, agora);
  await notificarFimV2(tx, escopo.aplicativoId, ex.rotinaId, op.reserva, status, resultadoFinal, resumoFinal, tentativa.iniciadaEm);
  return { ok: true as const, revisao, status };
}
