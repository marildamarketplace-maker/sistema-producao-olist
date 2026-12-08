import { imagemWhatsappSchema, prefixoImagemWhatsapp } from "@/lib/whatsapp-image";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizarDestinatariosWhatsapp, prepararDadosNotification } from "@/lib/notification";
import { z } from "zod";
import { prazoReservaMs } from "./renovacao";
import { mensagemWhatsappAutomatizacao } from "./mensagem-whatsapp";
import { comporIntervencao, nomeHabilidadeIntervencao } from "./intervencao-compartilhada";
import { colocarEmQuarentena, travarAplicativoBrowser } from "./recurso-browser";

export const operacaoWorker = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("reservar") }),
  z.object({ acao: z.literal("renovar"), reserva: z.uuid() }),
  z.object({
    acao: z.literal("finalizar"), reserva: z.uuid(),
    desfecho: z.enum(["SUCESSO", "FALHA", "TEMPORARIA", "INDISPONIVEL", "BLOQUEADA"]),
    resumoWhatsapp: z.string().trim().min(1).max(360).optional(),
    evidencia: imagemWhatsappSchema.optional(),
    resultado: z.string().max(8_000).refine((texto) => !texto.includes("\0")),
  }),
]);

type Escopo = { id: string; aplicativoId: string };
type Transacao = Prisma.TransactionClient;
type Execucao = Awaited<ReturnType<Transacao["execucaoAutomatizacao"]["findUniqueOrThrow"]>>;

const limiteTentativas = 3;

async function fechar(tx: Transacao, execucao: Execucao, reserva: string, status: string, resultado: string, agora: Date, evidencia?: z.infer<typeof imagemWhatsappSchema>, resumoWhatsapp?: string) {
  const tentativa = await tx.tentativaAutomatizacao.update({
    where: { id: reserva }, data: { status, resultado, encerradaEm: agora },
    select: { iniciadaEm: true },
  });
  const indisponivel = status === "INDISPONIVEL";
  const reabrir = status === "AGUARDANDO_RETRY" || indisponivel;
  await tx.execucaoAutomatizacao.update({
    where: { id: execucao.id },
    data: {
      status: reabrir ? "AGUARDANDO_RETRY" : status,
      reserva: null, reservaAte: null, worker: null,
      disponivelEm: new Date(agora.getTime() + 60_000 * 2 ** Math.max(execucao.tentativa - 1, 0)),
      tentativa: indisponivel ? { decrement: 1 } : undefined,
    },
  });
  if (reabrir || execucao.tipo === "TESTE_ROTINA") return;
  const app = await tx.aplicativo.findUnique({ where: { id: execucao.aplicativoId }, select: { whatsapp: true } });
  let numeros: string[];
  try { numeros = app ? normalizarDestinatariosWhatsapp(app.whatsapp) : []; }
  catch { numeros = []; }
  const rotina = await tx.rotinaAutomatizacao.findUniqueOrThrow({
    where: { id: execucao.rotinaId }, select: { nome: true },
  });
  const aviso = mensagemWhatsappAutomatizacao(rotina.nome, status === "CONCLUIDA", resultado, tentativa.iniciadaEm, status === "BLOQUEADA", resumoWhatsapp);
  for (const numero of numeros) {
    const notification = await tx.notification.create({
      data: prepararDadosNotification({
        to: numero,
        ...aviso,
        mensagem: evidencia ? prefixoImagemWhatsapp + JSON.stringify({ ...evidencia, caption: aviso.mensagem }) : aviso.mensagem,
      }),
    });
    await tx.avisoAutomatizacao.create({
      data: { tentativaId: reserva, notificationId: notification.id, destinatario: numero },
    });
  }
}

export async function operarFila(escopo: Escopo, operacao: z.infer<typeof operacaoWorker>) {
  return prisma.$transaction(async (tx) => {
    await travarAplicativoBrowser(tx, escopo.aplicativoId);
    const recursos = await tx.$queryRaw<{ modo: string; estado: string; reservaAte: Date | null; reserva: string | null; worker: string | null }[]>`
        SELECT modo, estado, "reservaAte", reserva, worker FROM automatizacao_recurso_browser
        WHERE "aplicativoId" = ${escopo.aplicativoId}::uuid FOR UPDATE
      `;
    const recurso = recursos.find((row) => row.modo === "V1" || row.modo === "V2");
    if (operacao.acao === "reservar") {
      if (recurso && (recurso.modo !== "V1" || recurso.estado !== "LIVRE")) {
        if (recurso.estado === "OCUPADO" && recurso.reservaAte && recurso.reservaAte <= new Date()) {
          await colocarEmQuarentena(tx, escopo.aplicativoId, "RESERVA_VENCIDA_SEM_PROVA_DE_ENCERRAMENTO");
        }
        return { trabalho: null };
      }
      const [chave] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM automatizacao_execucao
        WHERE "aplicativoId" = ${escopo.aplicativoId}::uuid AND motor = 'V1' AND tipo IN ('EXECUTAR_PROMPT', 'TESTE_ROTINA')
        AND ((status IN ('PENDENTE', 'AGUARDANDO_RETRY') AND "disponivelEm" <= now())
          OR (status = 'EM_EXECUCAO' AND "reservaAte" <= now()))
        ORDER BY "disponivelEm", id LIMIT 1 FOR UPDATE SKIP LOCKED
      `;
      if (!chave) return { trabalho: null };
      const agora = new Date();
      const execucao = await tx.execucaoAutomatizacao.findUniqueOrThrow({
        where: { id: chave.id }, include: {
          versao: { select: { markdown: true } }, rotina: { select: { nome: true } },
          tentativas: { where: { resultado: { not: null } }, orderBy: [{ iniciadaEm: "desc" }, { id: "desc" }], take: 1, select: { resultado: true } },
        },
      });
      if (execucao.reserva) {
        if (execucao.tentativa >= limiteTentativas) {
          await fechar(tx, execucao, execucao.reserva, "FALHA_FINAL", "RESERVA_EXPIRADA", agora);
          return { trabalho: null };
        }
        await tx.tentativaAutomatizacao.update({
          where: { id: execucao.reserva },
          data: { status: "RESERVA_EXPIRADA", encerradaEm: agora },
        });
      }
      const reserva = randomUUID();
      await tx.execucaoAutomatizacao.update({
        where: { id: execucao.id },
        data: { reserva, reservaAte: new Date(agora.getTime() + prazoReservaMs), worker: escopo.id,
          status: "EM_EXECUCAO", tentativa: { increment: 1 } },
      });
      await tx.tentativaAutomatizacao.create({
        data: { id: reserva, execucaoId: execucao.id, worker: escopo.id, rodada: execucao.rodada },
      });
      if (recurso) await tx.recursoBrowserAutomatizacao.update({
        where: { aplicativoId: escopo.aplicativoId }, data: {
          estado: "OCUPADO", reserva, execucaoId: execucao.id, worker: escopo.id,
          reservaAte: new Date(agora.getTime() + prazoReservaMs), revisao: { increment: 1 }, atualizadoEm: agora,
        },
      });
      let markdown = 'Retorne exatamente {"resultado":"TESTE_ROTINA_OK"}.';
      if (execucao.tipo !== "TESTE_ROTINA") {
        const compartilhadas = await tx.habilidadeAutomatizacao.findMany({
          where: { aplicativoId: escopo.aplicativoId, nome: nomeHabilidadeIntervencao, arquivada: false },
          take: 2, select: { versoes: { orderBy: { numero: "desc" }, take: 1, select: { markdown: true } } },
        });
        // Nome não é chave única: ambiguidade usa o padrão seguro do código.
        const compartilhada = compartilhadas.length === 1 ? compartilhadas[0].versoes[0]?.markdown : undefined;
        const resultadoOrigem = !execucao.tentativas.length && execucao.origemId
          ? await tx.tentativaAutomatizacao.findFirst({ where: { execucaoId: execucao.origemId, execucao: { aplicativoId: escopo.aplicativoId }, resultado: { not: null } }, orderBy: [{ iniciadaEm: "desc" }, { id: "desc" }], select: { resultado: true } }) : null;
        markdown = comporIntervencao(execucao.versao.markdown, compartilhada, execucao.tentativas[0]?.resultado ?? resultadoOrigem?.resultado);
      }
      return { trabalho: { reserva, rotinaNome: execucao.rotina.nome, markdown } };
    }

    const [chave] = await tx.$queryRaw<{ id: string }[]>`
      SELECT e.id FROM automatizacao_execucao e
      JOIN automatizacao_tentativa t ON t."execucaoId" = e.id
      WHERE t.id = ${operacao.reserva}::uuid AND t.worker = ${escopo.id}
        AND e."aplicativoId" = ${escopo.aplicativoId}::uuid AND e.motor = 'V1' AND e.tipo IN ('EXECUTAR_PROMPT', 'TESTE_ROTINA')
      FOR UPDATE OF e
    `;
    if (!chave) return null;
    const agora = new Date();
    const execucao = await tx.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: chave.id } });
    const tentativa = await tx.tentativaAutomatizacao.findUniqueOrThrow({ where: { id: operacao.reserva } });
    if (operacao.acao === "finalizar" && tentativa.encerradaEm && tentativa.status !== "RESERVA_EXPIRADA" && tentativa.resultado !== "RESERVA_EXPIRADA") {
      return { status: tentativa.status };
    }
    if (recurso && (recurso.modo !== "V1" || recurso.estado !== "OCUPADO" || recurso.reserva !== operacao.reserva || recurso.worker !== escopo.id)) return null;
    if (execucao.reserva !== operacao.reserva || !execucao.reservaAte || execucao.reservaAte <= agora) return null;
    if (operacao.acao === "renovar") {
      await tx.execucaoAutomatizacao.update({
        where: { id: execucao.id }, data: { reservaAte: new Date(agora.getTime() + prazoReservaMs) },
      });
      await tx.$executeRaw`UPDATE automatizacao_recurso_browser SET "reservaAte" = ${new Date(agora.getTime() + prazoReservaMs)}
        WHERE "aplicativoId" = ${escopo.aplicativoId}::uuid AND reserva = ${operacao.reserva}::uuid AND estado = 'OCUPADO'`;
      return { ok: true };
    }
    const sucesso = operacao.desfecho === "SUCESSO" &&
      (execucao.tipo !== "TESTE_ROTINA" || operacao.resultado === "TESTE_ROTINA_OK");
    const status = sucesso ? "CONCLUIDA"
      : operacao.desfecho === "BLOQUEADA" && execucao.tipo !== "TESTE_ROTINA" ? "BLOQUEADA"
      : operacao.desfecho === "INDISPONIVEL" ? "INDISPONIVEL"
      : operacao.desfecho === "TEMPORARIA" && execucao.tentativa < limiteTentativas ? "AGUARDANDO_RETRY"
      : "FALHA_FINAL";
    await fechar(tx, execucao, operacao.reserva, status, operacao.resultado, agora, operacao.evidencia, operacao.resumoWhatsapp);
    // O protocolo V1 não declara encerramento de chamadas em voo em erro técnico.
    // Depois do opt-in do guard, essas falhas exigem confirmação humana.
    await tx.$executeRaw`UPDATE automatizacao_recurso_browser
      SET estado = ${operacao.desfecho === "SUCESSO" || operacao.desfecho === "BLOQUEADA" ? "LIVRE" : "QUARENTENA"},
          motivo = ${operacao.desfecho === "SUCESSO" || operacao.desfecho === "BLOQUEADA" ? null : "V1_SEM_PROVA_DE_ENCERRAMENTO"},
          revisao = revisao + 1, "atualizadoEm" = ${agora}
      WHERE "aplicativoId" = ${escopo.aplicativoId}::uuid AND reserva = ${operacao.reserva}::uuid`;
    return { status };
  });
}
