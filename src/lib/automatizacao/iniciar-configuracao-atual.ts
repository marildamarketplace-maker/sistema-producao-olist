import { FLUXO_OFERTAS_ANUNCIO, inicialOfertas } from "./ofertas-anuncio-v2";
import { type Prisma, type PrismaClient } from "@prisma/client";
import { registrarSolicitacaoManual } from "./solicitacao-manual";
import { prisma } from "@/lib/prisma";
import { fluxoRotinaV2Schema } from "./contrato";
import { ConflitoAutomatizacao, travarAplicativoBrowser } from "./recurso-browser";
import { revisaoRotina } from "./revisao-rotina";
import type { EntradaIniciarConfiguracaoAtual } from "./teste-rotina-contrato";

const substituiveis = ["PENDENTE", "AGUARDANDO_RETRY", "FALHA_FINAL", "BLOQUEADA"];
type RotinaAtual = {
  nome: string; habilidadeId: string; ativa: boolean; horarios: Prisma.JsonValue; motor: string; fluxo: string | null;
};

/** Inicia uma nova execução explícita; nunca converte o checkpoint ou o histórico anterior. */
export async function iniciarConfiguracaoAtual(
  aplicativoId: string, rotinaId: string, entrada: EntradaIniciarConfiguracaoAtual, db: PrismaClient = prisma,
) {
  if (entrada.confirmarEncerramento !== true || entrada.confirmarEstadoRemoto !== true) {
    throw new ConflitoAutomatizacao("Confirme o encerramento das chamadas e a conferência do estado remoto antes de iniciar outra execução.");
  }
  return db.$transaction(async (tx) => {
    // Mesma ordem dos consumidores: o worker não pode reservar a origem enquanto
    // o operador revisa e substitui o trabalho na mesma transação.
    await travarAplicativoBrowser(tx, aplicativoId);
    const [rotina] = await tx.$queryRaw<RotinaAtual[]>`
      SELECT nome, "habilidadeId", ativa, horarios, motor, fluxo FROM automatizacao_rotina
      WHERE id = ${rotinaId}::uuid AND "aplicativoId" = ${aplicativoId}::uuid AND NOT arquivada FOR UPDATE
    `;
    if (!rotina) throw new ConflitoAutomatizacao("Rotina indisponível.");
    if (revisaoRotina(rotina) !== entrada.revisaoRotina) throw new ConflitoAutomatizacao("A configuração da rotina mudou. Atualize a tela e revise novamente.");
    if (rotina.motor !== "V1" && rotina.motor !== "V2" ||
      rotina.motor === "V1" && rotina.fluxo !== null ||
      rotina.motor === "V2" && !fluxoRotinaV2Schema.safeParse(rotina.fluxo).success) {
      throw new ConflitoAutomatizacao("Motor ou fluxo atual inválido. Revise a configuração da rotina.");
    }
    const [chave] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM automatizacao_execucao
      WHERE id = ${entrada.execucaoAnteriorId}::uuid AND "aplicativoId" = ${aplicativoId}::uuid
        AND "rotinaId" = ${rotinaId}::uuid AND tipo <> 'TESTE_ROTINA' FOR UPDATE
    `;
    if (!chave) throw new ConflitoAutomatizacao("A execução anterior não está disponível nesta rotina.");
    const origem = await tx.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: chave.id }, select: {
      id: true, status: true, motor: true, fluxo: true, previstoEm: true, geracao: true,
      substituidaPorId: true, reserva: true, reservaAte: true, worker: true, intencaoV2: true,
    } });
    if (origem.substituidaPorId) {
      const sucessora = await tx.execucaoAutomatizacao.findFirst({
        where: { id: origem.substituidaPorId, aplicativoId, rotinaId, origemId: origem.id,
          motor: rotina.motor, fluxo: rotina.fluxo, versao: { habilidadeId: rotina.habilidadeId } },
        select: { id: true, motor: true, fluxo: true },
      });
      if (origem.status !== "SUBSTITUIDA" || !sucessora) throw new ConflitoAutomatizacao("A execução já foi substituída por outra configuração. Consulte a sucessora no Histórico.");
      return { ...sucessora, situacao: "EXISTENTE" as const };
    }
    if (origem.motor === rotina.motor && origem.fluxo === rotina.fluxo) {
      throw new ConflitoAutomatizacao("A execução já usa o motor e o fluxo atuais. Use Retomar original ou Aplicar versão atual no Histórico para preservar seu progresso.");
    }
    if (!substituiveis.includes(origem.status) || origem.reserva !== null || origem.reservaAte !== null ||
      origem.worker !== null || origem.intencaoV2 !== null) {
      throw new ConflitoAutomatizacao("A execução anterior ainda possui reserva, chamada ou intenção pendente. Encerre e reconcilie pelo recurso do navegador antes de substituí-la.");
    }
    const recurso = await tx.recursoBrowserAutomatizacao.findUnique({ where: { aplicativoId },
      select: { modo: true, estado: true, reserva: true, worker: true, reservaAte: true, execucaoId: true } });
    if (recurso && (recurso.estado !== "LIVRE" || recurso.reserva !== null || recurso.worker !== null ||
      recurso.reservaAte !== null || recurso.execucaoId !== null)) {
      throw new ConflitoAutomatizacao("O navegador está ocupado ou exige reconciliação. Uma reserva vencida não comprova o encerramento das chamadas.");
    }
    if ((recurso?.modo ?? "V1") !== rotina.motor) throw new ConflitoAutomatizacao("O modo do navegador precisa corresponder ao motor atual da rotina.");
    const ativa = await tx.execucaoAutomatizacao.findFirst({ where: {
      aplicativoId, id: { not: origem.id },
      OR: [{ status: { in: ["EM_EXECUCAO", "QUARENTENA"] } },
        { rotinaId, tipo: { not: "TESTE_ROTINA" }, status: { notIn: ["CONCLUIDA", "FALHA_FINAL", "BLOQUEADA", "SUBSTITUIDA", "CANCELADA"] } }],
    }, select: { id: true } });
    if (ativa) throw new ConflitoAutomatizacao("Há outra execução aberta ou uma chamada não encerrada. Confira o Histórico antes de iniciar.");
    const tentativaAberta = await tx.tentativaAutomatizacao.findFirst({ where: {
      encerradaEm: null, execucao: { aplicativoId },
    }, select: { id: true } });
    if (tentativaAberta) throw new ConflitoAutomatizacao("Há uma tentativa sem encerramento registrado. Confirme o término das chamadas antes de iniciar.");
    const versao = await tx.versaoHabilidadeAutomatizacao.findFirst({ where: {
      aplicativoId, habilidadeId: rotina.habilidadeId, habilidade: { arquivada: false },
    }, orderBy: { numero: "desc" }, select: { id: true } });
    if (!versao) throw new ConflitoAutomatizacao("A habilidade atual está indisponível.");
    const alterada = await tx.execucaoAutomatizacao.updateMany({ where: {
      id: origem.id, aplicativoId, rotinaId, status: origem.status, substituidaPorId: null,
      reserva: null, reservaAte: null, worker: null,
    }, data: { status: "SUBSTITUIDA" } });
    if (alterada.count !== 1) throw new ConflitoAutomatizacao("A execução anterior mudou. Atualize o Histórico antes de continuar.");
    const nova = await tx.execucaoAutomatizacao.create({ data: {
      aplicativoId, rotinaId, tipo: "EXECUTAR_PROMPT", versaoId: versao.id,
      motor: rotina.motor, fluxo: rotina.fluxo, previstoEm: origem.previstoEm,
      geracao: origem.geracao + 1, origemId: origem.id,
      ...(rotina.fluxo === FLUXO_OFERTAS_ANUNCIO ? { checkpointV2: inicialOfertas(new Date()), iniciadaV2: new Date() } : {}),
    }, select: { id: true, motor: true, fluxo: true } });
    await tx.execucaoAutomatizacao.update({ where: { id: origem.id }, data: { substituidaPorId: nova.id } });
    await registrarSolicitacaoManual(tx, aplicativoId, nova);
    if (nova.motor === "V2") await tx.eventoAutomatizacaoV2.create({ data: {
      aplicativoId, execucaoId: nova.id, tipo: "CONFIGURACAO_ATUAL_AGENDADA",
      dados: { execucaoAnteriorId: origem.id, motorAnterior: origem.motor, fluxoAnterior: origem.fluxo,
        motorAtual: nova.motor, fluxoAtual: nova.fluxo, confirmarEncerramento: true, confirmarEstadoRemoto: true },
    } });
    return { ...nova, situacao: "CRIADA" as const };
  }, { maxWait: 5_000, timeout: 10_000 });
}
