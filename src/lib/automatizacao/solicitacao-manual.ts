import type { Prisma } from "@prisma/client";

export const SOLICITACAO_MANUAL_IMEDIATA = "SOLICITACAO_MANUAL_IMEDIATA";

// Só o servidor registra esta autorização, após validar a permissão de intervenção.
// O marcador vale para uma execução; não altera o intervalo das próximas ocorrências.
export async function registrarSolicitacaoManual(tx: Prisma.TransactionClient,
  aplicativoId: string, execucao: { id: string; motor: string; fluxo: string | null }) {
  if (execucao.motor !== "V2" || execucao.fluxo !== "SHOPEE_IMPULSIONAMENTO") return;
  await tx.eventoAutomatizacaoV2.upsert({
    where: { execucaoId_idOperacao: { execucaoId: execucao.id, idOperacao: SOLICITACAO_MANUAL_IMEDIATA } },
    create: { aplicativoId, execucaoId: execucao.id, idOperacao: SOLICITACAO_MANUAL_IMEDIATA,
      tipo: SOLICITACAO_MANUAL_IMEDIATA, dados: { origem: "TESTAR_ROTINA", intervaloEntreLotesDispensado: true } },
    update: {},
  });
}
