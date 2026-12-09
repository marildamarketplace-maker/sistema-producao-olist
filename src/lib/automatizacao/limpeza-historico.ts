import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ConflitoAutomatizacao, travarAplicativoBrowser } from "./recurso-browser";

export function revisaoHistorico(ids: string[]) {
  return createHash("sha256").update([...ids].sort().join("\n")).digest("hex");
}

/** Manutenção explícita; não exposta como ação comum da interface. */
export async function limparHistoricoRotinas(aplicativoId: string, opcoes: {
  confirmarChamadasEncerradas: boolean;
  corte: Date;
  revisaoEsperada: string;
}, db: PrismaClient = prisma) {
  if (!opcoes.confirmarChamadasEncerradas || !Number.isFinite(opcoes.corte.getTime()) || opcoes.corte > new Date()) {
    throw new ConflitoAutomatizacao("Confirme o encerramento das chamadas e um corte válido antes da limpeza.");
  }
  return db.$transaction(async tx => {
    await travarAplicativoBrowser(tx, aplicativoId);
    // O agendador trava as mesmas rotinas antes de criar ocorrências.
    await tx.$queryRaw`SELECT id FROM automatizacao_rotina WHERE "aplicativoId" = ${aplicativoId}::uuid ORDER BY id FOR UPDATE`;
    if (await tx.rotinaAutomatizacao.count({ where: { aplicativoId, ativa: true } })) throw new ConflitoAutomatizacao("Pause as rotinas antes da manutenção.");
    const recurso = await tx.recursoBrowserAutomatizacao.findUnique({ where: { aplicativoId }, select: { estado: true } });
    if (recurso?.estado === "OCUPADO" || await tx.execucaoAutomatizacao.count({ where: { aplicativoId,
      OR: [{ status: "EM_EXECUCAO" }, { reservaAte: { gt: new Date() } }, { intencaoV2: { not: Prisma.DbNull } }],
    } }) || await tx.tentativaAutomatizacao.count({ where: { encerradaEm: null, execucao: { aplicativoId } } })) {
      throw new ConflitoAutomatizacao("Há chamada, reserva ou intenção sem encerramento. Reconcilie antes de excluir.");
    }
    const ids = await tx.execucaoAutomatizacao.findMany({ where: { aplicativoId }, select: { id: true }, orderBy: { id: "asc" }, take: 100_001 });
    if (ids.length > 100_000 || revisaoHistorico(ids.map(e => e.id)) !== opcoes.revisaoEsperada) throw new ConflitoAutomatizacao("O histórico mudou ou excede o lote de manutenção. Revise o conjunto antes de excluir.");
    // Nenhuma cópia dos resultados: apenas cursor e próximo instante permitido.
    // Sem prova completa do último efeito, o intervalo conservador é quatro horas
    // desde a manutenção; cronômetros remotos ainda precisam ser conferidos.
    await tx.$executeRaw`UPDATE automatizacao_rotina r SET
      cursor = GREATEST(r.cursor, ${opcoes.corte}),
      "impulsionamentoLiberadoEm" = CASE WHEN r.fluxo = 'SHOPEE_IMPULSIONAMENTO'
        AND EXISTS (SELECT 1 FROM automatizacao_execucao e WHERE e."aplicativoId" = r."aplicativoId" AND e."rotinaId" = r.id)
        THEN GREATEST(r."impulsionamentoLiberadoEm", now() + interval '4 hours') ELSE r."impulsionamentoLiberadoEm" END
      WHERE r."aplicativoId" = ${aplicativoId}::uuid`;
    const total = await tx.execucaoAutomatizacao.count({ where: { aplicativoId } });
    if (total > 100_000) throw new ConflitoAutomatizacao("Histórico excede o lote de manutenção; prepare limpeza em lotes.");
    await tx.recursoBrowserAutomatizacao.updateMany({ where: { aplicativoId }, data: {
      execucaoId: null, reserva: null, worker: null, reservaAte: null,
      // Mantém quarentena: só a ação própria do operador pode liberar o browser.
    } });
    const avisos = await tx.avisoAutomatizacao.deleteMany({ where: { tentativa: { execucao: { aplicativoId } } } });
    const eventos = await tx.eventoAutomatizacaoV2.deleteMany({ where: { aplicativoId } });
    const tentativas = await tx.tentativaAutomatizacao.deleteMany({ where: { execucao: { aplicativoId } } });
    await tx.execucaoAutomatizacao.updateMany({ where: { aplicativoId }, data: { origemId: null, substituidaPorId: null } });
    const execucoes = await tx.execucaoAutomatizacao.deleteMany({ where: { aplicativoId } });
    const disparos = await tx.disparoAutomatizacao.deleteMany({ where: { aplicativoId } });
    return { execucoes: execucoes.count, tentativas: tentativas.count, eventos: eventos.count, avisos: avisos.count, disparos: disparos.count };
  }, { timeout: 30_000, maxWait: 5_000 });
}
