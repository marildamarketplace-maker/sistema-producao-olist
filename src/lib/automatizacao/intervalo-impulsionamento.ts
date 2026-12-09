import type { Prisma } from "@prisma/client";
import type { CheckpointEtapasV2 } from "./etapas-v2";

/** A mesma confirmação pode chegar por checkpoint ou finalização, nunca prorroga duas vezes. */
export async function registrarIntervaloImpulsionamento(tx: Prisma.TransactionClient,
  escopo: { aplicativoId: string; rotinaId: string }, anterior: CheckpointEtapasV2, proximo: CheckpointEtapasV2, agora: Date) {
  if (!anterior.impulsionamento || !proximo.impulsionamento) return;
  const historico = anterior.impulsionamento.candidatos;
  const novaConfirmacao = proximo.impulsionamento.candidatos.some(c => c.estado === "CONFIRMADO" &&
    !historico.some(a => a.anuncioId === c.anuncioId && a.estado === "CONFIRMADO"));
  if (!novaConfirmacao) return;
  const liberadoEm = new Date(agora.getTime() + 14_400_000);
  await tx.rotinaAutomatizacao.updateMany({ where: { id: escopo.rotinaId, aplicativoId: escopo.aplicativoId,
    OR: [{ impulsionamentoLiberadoEm: null }, { impulsionamentoLiberadoEm: { lt: liberadoEm } }],
  }, data: { impulsionamentoLiberadoEm: liberadoEm } });
}
