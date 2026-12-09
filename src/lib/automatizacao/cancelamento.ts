import { type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ConflitoAutomatizacao, travarAplicativoBrowser } from "./recurso-browser";

const terminais = ["CONCLUIDA", "FALHA_FINAL", "BLOQUEADA", "SUBSTITUIDA", "CANCELADA"];

/** O lock do aplicativo serializa cancelamento, claim, intenção e finalização. */
export async function cancelarExecucao(aplicativoId: string, id: string, db: PrismaClient = prisma) {
  return db.$transaction(async tx => {
    await travarAplicativoBrowser(tx, aplicativoId);
    const ex = await tx.execucaoAutomatizacao.findFirst({ where: { id, aplicativoId }, select: {
      id: true, motor: true, status: true, reserva: true, worker: true, intencaoV2: true,
      reservaAte: true, cancelamentoSolicitadoEm: true,
    } });
    if (!ex || ex.motor !== "V2") throw new ConflitoAutomatizacao("Execução V2 indisponível.");
    if (terminais.includes(ex.status)) return { situacao: ex.status };
    if (ex.cancelamentoSolicitadoEm) return { situacao: "CANCELAMENTO_SOLICITADO" };
    const recurso = await tx.recursoBrowserAutomatizacao.findUnique({ where: { aplicativoId }, select: { estado: true, execucaoId: true } });
    const semChamada = ["PENDENTE", "AGUARDANDO_RETRY"].includes(ex.status) && !ex.reserva && !ex.worker && !ex.reservaAte &&
      !ex.intencaoV2 && !(recurso?.execucaoId === ex.id && recurso.estado !== "LIVRE");
    const status = semChamada ? "CANCELADA" : ex.status;
    await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { status, cancelamentoSolicitadoEm: new Date() } });
    await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId, execucaoId: ex.id,
      tipo: semChamada ? "CANCELADA" : "CANCELAMENTO_SOLICITADO", dados: { motivo: semChamada ? "SEM_CHAMADA_ATIVA" : "AGUARDANDO_ENCERRAMENTO_COMPROVADO" } } });
    return { situacao: semChamada ? "CANCELADA" : "CANCELAMENTO_SOLICITADO" };
  });
}
