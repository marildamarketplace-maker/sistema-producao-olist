import type { Prisma } from "@prisma/client";
import { normalizarDestinatariosWhatsapp, prepararDadosNotification } from "@/lib/notification";
import { mensagemWhatsappAutomatizacao } from "./mensagem-whatsapp";

export async function notificarFimV2(tx: Prisma.TransactionClient, aplicativoId: string, rotinaId: string, reserva: string, status: string, resultado: string, resumo: string, iniciadaEm: Date) {
  if (status === "AGUARDANDO_RETRY") return;
  const app = await tx.aplicativo.findUnique({ where: { id: aplicativoId }, select: { whatsapp: true } });
  let numeros: string[] = [];
  try { numeros = app ? normalizarDestinatariosWhatsapp(app.whatsapp) : []; } catch { /* Não expor configuração privada. */ }
  if (!numeros.length) return;
  const rotina = await tx.rotinaAutomatizacao.findUniqueOrThrow({ where: { id: rotinaId }, select: { nome: true } });
  const aviso = mensagemWhatsappAutomatizacao(rotina.nome, status === "CONCLUIDA", resultado, iniciadaEm, status === "BLOQUEADA" || status === "QUARENTENA", resumo);
  for (const numero of numeros) {
    const notification = await tx.notification.create({ data: prepararDadosNotification({ to: numero, ...aviso }) });
    await tx.avisoAutomatizacao.create({ data: { tentativaId: reserva, notificationId: notification.id, destinatario: numero } });
  }
}
