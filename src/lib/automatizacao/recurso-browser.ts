import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { anunciosHabilitadosV2, checkpointV2Schema, operacaoIncertaV2Schema } from "./protocolo-v2";
import { checkpointDoFluxoV2 } from "./protocolo-fluxos-v2";
import { reconciliarOfertas, resumoOfertas } from "./ofertas-anuncio-v2";
import { intencaoEtapaV2Schema, reconciliarEtapasV2, resumoEtapasV2 } from "./etapas-v2";
import { notificarFimV2 } from "./notificacao-v2";

export class ConflitoAutomatizacao extends Error {}
type Tx = Prisma.TransactionClient;

// A mesma trava serializa claims V1/V2 e mudanças de modo no aplicativo.
export async function travarAplicativoBrowser(tx: Tx, aplicativoId: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`automatizacao-browser:${aplicativoId}`}, 0))::text`;
}

export async function lerRecursoBrowser(aplicativoId: string, db: PrismaClient = prisma) {
  const row = await db.recursoBrowserAutomatizacao.findUnique({
    where: { aplicativoId }, select: { modo: true, estado: true, revisao: true, motivo: true, execucaoId: true, reservaAte: true },
  });
  if (!row) return { modo: "V1", estado: "LIVRE", revisao: 0, motivo: null, execucaoId: null };
  const { reservaAte, ...publico } = row;
  return row.estado === "OCUPADO" && (!reservaAte || reservaAte <= new Date())
    ? { ...publico, estado: "QUARENTENA", motivo: "RESERVA_VENCIDA_SEM_PROVA_DE_ENCERRAMENTO" } : publico;
}

export async function colocarEmQuarentena(tx: Tx, aplicativoId: string, motivo: string) {
  const anterior = await tx.recursoBrowserAutomatizacao.findUniqueOrThrow({ where: { aplicativoId }, select: { estado: true, reserva: true, execucaoId: true } });
  if (anterior.estado === "QUARENTENA") return;
  const recurso = await tx.recursoBrowserAutomatizacao.update({
    where: { aplicativoId }, data: { estado: "QUARENTENA", motivo, revisao: { increment: 1 }, atualizadoEm: new Date() },
    select: { execucaoId: true },
  });
  if (recurso.execucaoId) await tx.execucaoAutomatizacao.updateMany({
    where: { id: recurso.execucaoId, aplicativoId, status: "EM_EXECUCAO" }, data: { status: "QUARENTENA" },
  });
  if (anterior.reserva && anterior.execucaoId) {
    const tentativa = await tx.tentativaAutomatizacao.findUnique({ where: { id: anterior.reserva }, select: { encerradaEm: true, iniciadaEm: true } });
    if (tentativa && !tentativa.encerradaEm) {
      const resultado = "Reserva vencida sem comprovação de encerramento. Confirme que não há chamada ativa e reconcilie o efeito remoto antes de retomar.";
      await tx.tentativaAutomatizacao.update({ where: { id: anterior.reserva }, data: { status: "QUARENTENA", resultado, encerradaEm: new Date() } });
      const ex = await tx.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: anterior.execucaoId }, select: { rotinaId: true, motor: true } });
      if (ex.motor === "V2") await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId, execucaoId: anterior.execucaoId, reserva: anterior.reserva, tipo: "QUARENTENA", dados: { motivo } } });
      await notificarFimV2(tx, aplicativoId, ex.rotinaId, anterior.reserva, "QUARENTENA", resultado, "⚠️ Navegador: execução em quarentena; confirme o encerramento das chamadas antes de retomar.", tentativa.iniciadaEm);
    }
  }
}

export async function trocarModoBrowser(aplicativoId: string, entrada: {
  modo: "V1" | "V2"; revisao: number; confirmarSemChamadaAtiva: true;
}, db: PrismaClient = prisma) {
  return db.$transaction(async (tx) => {
    await travarAplicativoBrowser(tx, aplicativoId);
    const recurso = await tx.recursoBrowserAutomatizacao.upsert({
      where: { aplicativoId }, create: { aplicativoId }, update: {},
    });
    if (recurso.revisao !== entrada.revisao) throw new ConflitoAutomatizacao("O recurso mudou. Atualize o estado antes de confirmar.");
    // Estado de banco não comprova ausência de chamadas MCP. A confirmação humana é
    // obrigatória também ao ativar V2 e no rollback, mesmo sem uma lease vigente.
    if (!entrada.confirmarSemChamadaAtiva) throw new ConflitoAutomatizacao("Confirme o encerramento das chamadas no navegador.");
    const agora = new Date();
    const ativa = await tx.execucaoAutomatizacao.findFirst({
      where: { aplicativoId, status: "EM_EXECUCAO", reservaAte: { gt: agora } }, select: { id: true },
    });
    if (ativa || (recurso.estado === "OCUPADO" && recurso.reservaAte && recurso.reservaAte > agora)) {
      throw new ConflitoAutomatizacao("Há execução com reserva vigente. Pare o consumidor e aguarde o encerramento antes de trocar o modo.");
    }
    const interrompidas = await tx.execucaoAutomatizacao.findMany({
      where: { aplicativoId, motor: "V2", status: { in: ["EM_EXECUCAO", "QUARENTENA"] } },
      take: 100, select: { id: true, fluxo: true, checkpointV2: true, intencaoV2: true, revisaoCheckpoint: true, cancelamentoSolicitadoEm: true },
    });
    for (const execucao of interrompidas) {
      let checkpoint: ReturnType<typeof checkpointDoFluxoV2> | null;
      try {
        const salvo = execucao.checkpointV2 ? checkpointDoFluxoV2(execucao.fluxo, execucao.checkpointV2) : null;
        if (!salvo && execucao.intencaoV2) throw new Error("Intenção sem checkpoint.");
        checkpoint = salvo?.versao === 1 ? checkpointV2Schema.parse({ ...salvo, fase: "PREPARAR", reconciliacaoObrigatoria: true,
          ultimaOperacaoIncerta: execucao.intencaoV2 ? operacaoIncertaV2Schema.parse(execucao.intencaoV2) : salvo.ultimaOperacaoIncerta,
        }) : salvo?.versao === 3 ? reconciliarOfertas(salvo, execucao.intencaoV2) : salvo ? reconciliarEtapasV2(salvo, execucao.intencaoV2 ? intencaoEtapaV2Schema.parse(execucao.intencaoV2) : null) : null;
      } catch { throw new ConflitoAutomatizacao("Checkpoint ou intenção incompatível com o fluxo original. Preserve o progresso e reconcilie antes de liberar o navegador."); }
      if (execucao.intencaoV2) await tx.eventoAutomatizacaoV2.create({ data: {
        aplicativoId, execucaoId: execucao.id, tipo: "INTENCAO_ARQUIVADA_POR_OPERADOR",
        dados: { motivo: "CHAMADAS_ENCERRADAS_CONFIRMADAS; EFEITO_REMOTO_EXIGE_RECONCILIACAO", intencao: execucao.intencaoV2 },
      } });
      await tx.execucaoAutomatizacao.update({ where: { id: execucao.id }, data: {
        intencaoV2: Prisma.DbNull,
        checkpointV2: checkpoint ?? Prisma.DbNull,
        resumoV2: checkpoint?.versao === 1 ? {
          fase: "PREPARAR", capacidade: checkpoint.campanha.capacidade, habilitados: anunciosHabilitadosV2(checkpoint).length,
          candidatos: checkpoint.candidatos.length, ultimaEvolucaoEm: checkpoint.ultimaVerificacaoEm,
          ofertaId: checkpoint.campanha.id, pendencia: "Chamadas encerradas; reconciliar o efeito remoto antes de retomar.", revisao: execucao.revisaoCheckpoint,
        } : checkpoint?.versao === 3 ? resumoOfertas(checkpoint, execucao.revisaoCheckpoint, "Chamadas encerradas; reconciliar o efeito remoto antes de retomar.") : checkpoint ? resumoEtapasV2(checkpoint, execucao.revisaoCheckpoint, "Chamadas encerradas; reconciliar o efeito remoto antes de retomar.") : Prisma.DbNull,
      } });
      await tx.tentativaAutomatizacao.updateMany({ where: { execucaoId: execucao.id, encerradaEm: null },
        data: { status: "ENCERRAMENTO_CONFIRMADO", encerradaEm: agora, resultado: "Operador confirmou ausência de chamadas ativas; efeito remoto requer reconciliação." } });
    }
    if (interrompidas.some(e => e.cancelamentoSolicitadoEm)) await tx.execucaoAutomatizacao.updateMany({
      where: { aplicativoId, status: { in: ["EM_EXECUCAO", "QUARENTENA"] }, cancelamentoSolicitadoEm: { not: null } },
      data: { status: "CANCELADA", reserva: null, reservaAte: null, worker: null },
    });
    // Uma reserva vencida só é liberada pela confirmação humana acima. Checkpoints
    // permanecem estacionados; nenhuma execução é convertida ou reenfileirada.
    await tx.execucaoAutomatizacao.updateMany({
      where: { aplicativoId, status: { in: ["EM_EXECUCAO", "QUARENTENA"] } },
      data: { status: "BLOQUEADA", reserva: null, reservaAte: null, worker: null },
    });
    return tx.recursoBrowserAutomatizacao.update({
      where: { aplicativoId }, data: {
        modo: entrada.modo, estado: "LIVRE", reserva: null, execucaoId: null, worker: null,
        reservaAte: null, motivo: "ENCERRAMENTO_CONFIRMADO_POR_OPERADOR", revisao: { increment: 1 }, atualizadoEm: agora,
      }, select: { modo: true, estado: true, revisao: true, motivo: true, execucaoId: true },
    });
  });
}
