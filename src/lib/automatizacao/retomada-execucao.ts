import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { checkpointV2Schema } from "./protocolo-v2";
import { checkpointDoFluxoV2 } from "./protocolo-fluxos-v2";
import { reconciliarEtapasV2 } from "./etapas-v2";
import { retomarPreparacaoOfertas } from "./ofertas-anuncio-v2";
import { ConflitoAutomatizacao, travarAplicativoBrowser } from "./recurso-browser";

export async function retomarExecucao(aplicativoId: string, id: string, aplicarAtual: boolean, db: PrismaClient = prisma) {
  return db.$transaction(async (tx) => {
    await travarAplicativoBrowser(tx, aplicativoId);
    const [chave] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM automatizacao_execucao WHERE id = ${id}::uuid AND "aplicativoId" = ${aplicativoId}::uuid
      AND tipo <> 'TESTE_ROTINA' FOR UPDATE
    `;
    if (!chave) throw new ConflitoAutomatizacao("Execução indisponível.");
    const origem = await tx.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: chave.id }, select: {
      id: true, status: true, substituidaPorId: true, motor: true, fluxo: true, checkpointV2: true, intencaoV2: true,
      rodada: true, fasesV2: true, falhasV2: true, semProgressoV2: true, iniciadaV2: true,
      rotinaId: true, tipo: true, previstoEm: true, geracao: true, resumoV2: true, cancelamentoSolicitadoEm: true,
    } });
    if (aplicarAtual && origem.substituidaPorId) return { id: origem.substituidaPorId, situacao: "EXISTENTE" };
    if (origem.substituidaPorId || origem.status === "SUBSTITUIDA") throw new ConflitoAutomatizacao("A execução foi substituída; use a sucessora no histórico.");
    if (origem.cancelamentoSolicitadoEm) throw new ConflitoAutomatizacao("Execução com cancelamento solicitado não pode ser retomada. Reconcilie e inicie uma nova ocorrência.");
    if (!["FALHA_FINAL", "BLOQUEADA"].includes(origem.status)) throw new ConflitoAutomatizacao("A execução precisa estar encerrada antes da retomada.");
    const recurso = await tx.recursoBrowserAutomatizacao.findUnique({ where: { aplicativoId }, select: { estado: true } });
    if (recurso?.estado === "QUARENTENA" || recurso?.estado === "OCUPADO") throw new ConflitoAutomatizacao("Confirme o encerramento das chamadas no recurso do navegador antes de retomar.");
    if (origem.intencaoV2) throw new ConflitoAutomatizacao("Há intenção em aberto. Confirme o encerramento das chamadas no recurso do navegador antes de retomar.");
    let checkpoint: ReturnType<typeof checkpointDoFluxoV2> | null;
    try {
      const salvo = origem.checkpointV2 ? checkpointDoFluxoV2(origem.fluxo, origem.checkpointV2) : null;
      checkpoint = salvo?.versao === 1 ? checkpointV2Schema.parse({ ...salvo, fase: "PREPARAR", reconciliacaoObrigatoria: true })
        : salvo?.versao === 3 ? retomarPreparacaoOfertas(salvo, new Date()) : salvo ? reconciliarEtapasV2(salvo) : null;
    } catch { throw new ConflitoAutomatizacao("O checkpoint não é compatível com o fluxo original. Preserve o progresso e reconcilie antes de retomar."); }
    if (checkpoint?.versao === 1 && checkpoint.campanha.inicio && new Date(checkpoint.campanha.inicio) <= new Date()) throw new ConflitoAutomatizacao("O período ancorado já começou ou terminou; preserve a oferta e aguarde uma nova ocorrência.");
    if (!aplicarAtual) {
      if (origem.motor === "V2") await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId, execucaoId: origem.id,
        tipo: "RODADA_MANUAL", dados: { rodadaAnterior: origem.rodada, fasesAnteriores: origem.fasesV2,
          falhasAnteriores: origem.falhasV2, semProgressoAnterior: origem.semProgressoV2, iniciadaAnteriormenteEm: origem.iniciadaV2?.toISOString() ?? null },
      } });
      await tx.execucaoAutomatizacao.update({ where: { id }, data: {
        status: "PENDENTE", disponivelEm: new Date(), tentativa: 0, rodada: { increment: 1 },
        falhasV2: 0, semProgressoV2: 0, preparacaoInicioEm: null, preparacaoFases: 0,
        ...(origem.motor === "V2" && checkpoint?.versao !== 3 ? { iniciadaV2: null, fasesV2: 0, hashInicioV2: null } : {}),
        checkpointV2: checkpoint ? { ...checkpoint, fase: "PREPARAR" } : undefined,
      } });
      return { id, situacao: "REENFILEIRADA" };
    }
    const rotina = await tx.rotinaAutomatizacao.findFirstOrThrow({ where: { id: origem.rotinaId, aplicativoId, arquivada: false }, select: { habilidadeId: true, motor: true, fluxo: true } });
    if (rotina.motor !== origem.motor || rotina.fluxo !== origem.fluxo) throw new ConflitoAutomatizacao("O motor da rotina mudou. Aplique a versão atual somente com o mesmo motor da execução original.");
    const versao = await tx.versaoHabilidadeAutomatizacao.findFirstOrThrow({ where: { aplicativoId, habilidadeId: rotina.habilidadeId, habilidade: { arquivada: false } }, orderBy: { numero: "desc" }, select: { id: true } });
    // Mesma ocorrência comercial e checkpoint ancorado. Geração distingue revisões,
    // sem inventar outra data para contornar a unicidade do agendamento.
    await tx.execucaoAutomatizacao.update({ where: { id }, data: { status: "SUBSTITUIDA" } });
    const sucessora = await tx.execucaoAutomatizacao.create({ data: {
      aplicativoId, rotinaId: origem.rotinaId, versaoId: versao.id, tipo: origem.tipo,
      motor: origem.motor, fluxo: origem.fluxo, previstoEm: origem.previstoEm,
      geracao: origem.geracao + 1, origemId: origem.id,
      ...(checkpoint?.versao===3?{iniciadaV2:origem.iniciadaV2,fasesV2:origem.fasesV2}:{}),
      checkpointV2: checkpoint ? { ...checkpoint, fase: "PREPARAR" } : Prisma.DbNull,
      resumoV2: origem.resumoV2 ?? Prisma.DbNull,
    }, select: { id: true } });
    await tx.execucaoAutomatizacao.update({ where: { id }, data: { substituidaPorId: sucessora.id } });
    return { id: sucessora.id, situacao: "CRIADA" };
  });
}
