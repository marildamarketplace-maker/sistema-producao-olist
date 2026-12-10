import { registrarIntervaloImpulsionamento } from "./intervalo-impulsionamento";
import { alvoImpulsionamentoSchema, resultadoImpulsionamentoSchema } from "./resultado-impulsionamento";
import { impulsionamentoConcluido, proximaConferenciaFinal } from "./etapas-v2";
import { resolveuCandidato } from "./preparacao-impulsionamento";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type ExecucaoAutomatizacao, type TentativaAutomatizacao } from "@prisma/client";
import { z } from "zod";
import {
  alterouEstadoRemotoEtapasV2, checkpointEtapasV2Schema, faseEtapasV2Schema,
  hashProgressoEtapasV2, intencaoEtapaV2Schema, reconciliarEtapasV2, respostaEtapasV2Schema,
  resumoEtapasV2, tamanhoPersistenciaEtapasV2, validarConclusaoEtapasV2,
  validarIntencaoEtapasV2, validarTransicaoEtapasV2,
} from "./etapas-v2";
import type { OperacaoConsumidorV2 } from "./protocolo-fluxos-v2";
import { LIMITES_V2 } from "./protocolo-v2";
import { ConflitoAutomatizacao } from "./recurso-browser";
import { encerrarFaseV2 } from "./encerramento-fase-v2";

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
type Operacao = Extract<OperacaoConsumidorV2, { acao: "intencao" | "checkpoint" | "finalizar" }>;
const inicioFaseSchema = z.object({ fase: faseEtapasV2Schema, reconciliacaoObrigatoria: z.boolean(), etapa: z.object({
  id: z.string().min(1).max(80), alvo: z.string().min(1).max(300), tipo: z.enum(["LEITURA", "MUTACAO"]),
}).strict().nullable(), alvoImpulsionamento: alvoImpulsionamentoSchema.optional() }).passthrough();

/** Regras do plano; posse, CAS, eventos e reserva são conferidos no coordenador comum. */
export async function persistirFaseEtapasV2(o: {
  tx: Prisma.TransactionClient; ex: ExecucaoAutomatizacao; tentativa: TentativaAutomatizacao;
  escopo: { id: string; aplicativoId: string }; op: Operacao; agora: Date;
}) {
  const { tx, ex, tentativa, escopo, op, agora } = o;
  const anterior = checkpointEtapasV2Schema.parse(ex.checkpointV2);
  if (anterior.fluxo !== ex.fluxo) throw new ConflitoAutomatizacao("Checkpoint fora do fluxo da execução.");
  const inicio = await tx.eventoAutomatizacaoV2.findFirst({ where: {
    execucaoId: ex.id, aplicativoId: escopo.aplicativoId, reserva: op.reserva, tipo: "FASE_INICIADA",
  }, select: { dados: true } });
  const dados = inicio?.dados;
  const ancora = inicioFaseSchema.safeParse(dados);
  if (!ancora.success) throw new ConflitoAutomatizacao("Fase ou etapa autorizada indisponível; reconcilie antes de continuar.");
  const fase = ancora.data.fase, atual = ancora.data.etapa;
  const piloto = ancora.data.alvoImpulsionamento;
  const intencao = ex.intencaoV2 ? intencaoEtapaV2Schema.parse(ex.intencaoV2) : null;
  if (op.acao === "intencao") {
    if (op.tipo !== "EXECUTAR_ETAPA" || fase !== "EXECUTAR" || atual?.tipo !== "MUTACAO" ||
      op.recurso.etapaId !== atual.id || op.recurso.chaveAlvo !== atual.alvo) throw new ConflitoAutomatizacao("A intenção não pertence ao alvo e à etapa autorizados na reserva.");
    const previa = await tx.eventoAutomatizacaoV2.findUnique({ where: { execucaoId_idOperacao: { execucaoId: ex.id, idOperacao: op.idOperacao } }, select: { dados: true, reserva: true } });
    const dados = { tipo: op.tipo, recurso: op.recurso };
    if (previa) {
      if (previa.reserva !== op.reserva || intencao?.idOperacao !== op.idOperacao ||
        !isDeepStrictEqual(previa.dados, json(dados)) || !isDeepStrictEqual(json({ tipo: intencao.tipo, recurso: intencao.recurso }), json(dados))) {
        throw new ConflitoAutomatizacao("Identificador de operação encerrado ou reutilizado fora da intenção e da reserva originais.");
      }
      return { ok: true as const, revisao: ex.revisaoCheckpoint };
    }
    if (intencao) throw new ConflitoAutomatizacao("Há intenção em aberto; reconcilie antes de outra ação.");
    try { validarIntencaoEtapasV2(anterior, op.recurso, agora); }
    catch { throw new ConflitoAutomatizacao("A etapa ou o alvo não permite essa intenção; reconcilie o estado atual."); }
    if (ex.fasesV2 >= LIMITES_V2.maxFases || ex.iniciadaV2 && agora.getTime() - ex.iniciadaV2.getTime() >= LIMITES_V2.execucaoMs) throw new ConflitoAutomatizacao("Limite de execução atingido.");
    await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, reserva: op.reserva, tipo: "INTENCAO", dados: json(dados), idOperacao: op.idOperacao } });
    await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { intencaoV2: json({ idOperacao: op.idOperacao, ...dados }) } });
    return { ok: true as const, revisao: ex.revisaoCheckpoint };
  }
  if (piloto && op.checkpoint) throw new ConflitoAutomatizacao("O piloto recebe observações; o checkpoint pertence ao servidor.");
  const proximo = op.checkpoint ? checkpointEtapasV2Schema.parse(op.checkpoint) : anterior;
  try { validarTransicaoEtapasV2(anterior, proximo, agora); }
  catch { throw new ConflitoAutomatizacao("Transição de etapas inválida; preserve o plano, alvo e progresso confirmado."); }
  if (tamanhoPersistenciaEtapasV2(proximo) > LIMITES_V2.checkpointBytes) throw new ConflitoAutomatizacao("Checkpoint acima do limite em bytes de JSONB, incluindo recuperação.");
  if (fase === "EXECUTAR") {
    const alteradas = proximo.plano.filter(e => JSON.stringify(e) !== JSON.stringify(anterior.plano.find(a => a.id === e.id)));
    if (alteradas.some(e => e.id !== atual?.id)) throw new ConflitoAutomatizacao("A fase só pode registrar a etapa autorizada.");
    if (atual?.tipo === "MUTACAO" && alterouEstadoRemotoEtapasV2(anterior, proximo) &&
      (!intencao || intencao.recurso.etapaId !== atual.id || intencao.recurso.chaveAlvo !== atual.alvo)) throw new ConflitoAutomatizacao("Confirmação de mutação exige intenção do mesmo alvo.");
    const novosConfirmados = proximo.impulsionamento?.candidatos.filter(c => c.estado === "CONFIRMADO" && anterior.impulsionamento?.candidatos.find(a => a.anuncioId === c.anuncioId)?.estado !== "CONFIRMADO") ?? [];
    if (novosConfirmados.some(c => c.anuncioId !== intencao?.recurso.chaveAlvo)) throw new ConflitoAutomatizacao("Impulsionamento fora do alvo da intenção.");
  }
  if (op.acao === "finalizar" && ["SUCESSO", "SEM_TRABALHO"].includes(op.desfecho) && fase !== "VERIFICAR" && !piloto) throw new ConflitoAutomatizacao("Sucesso exige uma fase final de verificação.");
  const reconciliacaoConcluida = ancora.data.reconciliacaoObrigatoria && !proximo.reconciliacaoObrigatoria;
  if (reconciliacaoConcluida && (fase !== "PREPARAR" || !proximo.ultimaVerificacaoEm ||
    new Date(proximo.ultimaVerificacaoEm) > agora || agora.getTime() - new Date(proximo.ultimaVerificacaoEm).getTime() > LIMITES_V2.validadeVerificacaoMs)) {
    throw new ConflitoAutomatizacao("Reconciliação exige leitura atual na fase de preparação.");
  }
  if (reconciliacaoConcluida || alterouEstadoRemotoEtapasV2(anterior, proximo) || anterior.ultimaOperacaoIncerta && !proximo.ultimaOperacaoIncerta ||
    op.acao === "finalizar" && ["SUCESSO", "SEM_TRABALHO"].includes(op.desfecho)) {
    const snapshot = await tx.eventoAutomatizacaoV2.findFirst({ where: {
      reserva: op.reserva, tipo: "FERRAMENTA", dados: { path: ["tipo"], equals: "ferramenta_concluida" },
      AND: { dados: { path: ["ferramenta"], equals: "browser_snapshot" } },
    }, select: { id: true } });
    if (!snapshot) throw new ConflitoAutomatizacao("Conclusão ou reconciliação exige leitura remota nesta fase.");
  }
  const revisao = ex.revisaoCheckpoint + 1;
  if (op.acao === "checkpoint") {
    const resolveu = resolveuCandidato(anterior, proximo);
    await registrarIntervaloImpulsionamento(tx, ex, anterior, proximo, agora);
    await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: {
      checkpointV2: json(proximo), resumoV2: json(resumoEtapasV2(proximo, revisao)), revisaoCheckpoint: revisao,
      ...(resolveu ? { preparacaoInicioEm: agora, preparacaoFases: 0 } : {}),
    } });
    await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, reserva: op.reserva, tipo: "CHECKPOINT", dados: json({ fase: proximo.fase, revisao, resolucao: resolveu }) } });
    return { ok: true as const, revisao };
  }
  let fechamento = op, manterFase = false, avancouNoPiloto = false, conclusaoComprovada = false;
  if (piloto) {
    const registro = await tx.eventoAutomatizacaoV2.findUnique({ where: { execucaoId_idOperacao: { execucaoId: ex.id, idOperacao: `resultado:${op.reserva}` } }, select: { dados: true } });
    const d = registro?.dados;
    const r = resultadoImpulsionamentoSchema.safeParse(d && typeof d === "object" && !Array.isArray(d) ? d.observacao : null);
    if (!r.success && ["CONTINUAR", "SUCESSO", "SEM_TRABALHO"].includes(op.desfecho)) throw new ConflitoAutomatizacao("Etapa sem resultado durável.");
    manterFase = piloto.tipo !== "IMPULSIONAR";
    if (r.success) {
      const desfecho = r.data.situacao === "INCERTO" || piloto.tipo === "IMPULSIONAR" && r.data.situacao === "BLOQUEADO" ? "INCERTA"
        : r.data.situacao === "BLOQUEADO" ? "BLOQUEADA" : r.data.situacao === "FALHA_LEITURA" ? "FALHA_RECUPERAVEL" : "CONTINUAR";
      fechamento = { ...op, desfecho };
      avancouNoPiloto = ["DISPONIVEL", "IMPULSIONADO", "JA_ATIVO", "CONFERIDO"].includes(r.data.situacao);
      const ultimoAvanco = r.data.situacao === "FALHA_LEITURA" ? await tx.eventoAutomatizacaoV2.findFirst({ where: {
        aplicativoId: escopo.aplicativoId, execucaoId: ex.id, tipo: "RESULTADO_ETAPA", AND: [
          { dados: { path: ["rodada"], equals: ex.rodada } }, { dados: { path: ["alvo", "tipo"], equals: piloto.tipo } },
          { dados: { path: ["observacao", "anuncioId"], equals: piloto.anuncioId } },
          { dados: { path: ["desfecho"], equals: "CONTINUAR" } }],
      }, select: { criadoEm: true }, orderBy: [{ criadoEm: "desc" }, { id: "desc" }] }) : null;
      const falhas = r.data.situacao === "FALHA_LEITURA" ? await tx.eventoAutomatizacaoV2.count({ where: {
        aplicativoId: escopo.aplicativoId, execucaoId: ex.id, tipo: "RESULTADO_ETAPA", ...(ultimoAvanco ? { criadoEm: { gt: ultimoAvanco.criadoEm } } : {}), AND: [
          { dados: { path: ["rodada"], equals: ex.rodada } },
          { dados: { path: ["alvo", "tipo"], equals: piloto.tipo } }, { dados: { path: ["observacao", "anuncioId"], equals: piloto.anuncioId } },
          { dados: { path: ["observacao", "situacao"], equals: "FALHA_LEITURA" } }],
      } }) : 0;
      if (falhas >= 2) fechamento = { ...op, desfecho: "BLOQUEADA", resultado: `Duas leituras sem avanço no anúncio ${piloto.anuncioId}. Motivo: ${r.data.motivo}. Intervenção necessária.` };
      if (impulsionamentoConcluido(proximo) && proximo.fluxo === "SHOPEE_IMPULSIONAMENTO") {
        const confirmados = proximo.impulsionamento.candidatos.filter(c => c.estado === "CONFIRMADO");
        const provas = await tx.eventoAutomatizacaoV2.findMany({ where: { execucaoId: ex.id, aplicativoId: escopo.aplicativoId,
          tipo: "RESULTADO_ETAPA", dados: { path: ["observacao", "situacao"], equals: "IMPULSIONADO" } }, select: { dados: true }, take: 100 });
        conclusaoComprovada = confirmados.length > 0 && confirmados.every(c => provas.some(p => {
          const d = p.dados;
          const v = resultadoImpulsionamentoSchema.safeParse(d && typeof d === "object" && !Array.isArray(d) ? d.observacao : null);
          return v.success && v.data.anuncioId === c.anuncioId && v.data.observadoEm === c.verificadoEm &&
            new Date(v.data.observadoEm).getTime() + (v.data.cronometroSegundos ?? 0)*1000 > agora.getTime();
        }));
        if (conclusaoComprovada || piloto.tipo === "CONFERIR_FINAL" && !proximaConferenciaFinal(proximo) && r.data.situacao === "CONFERIDO") {
          fechamento = { ...op, desfecho: "SUCESSO", resultado: "Shopee: lote concluído com as comprovações salvas. Nenhum impulsionamento foi repetido.", resumoWhatsapp: "✅ Shopee: lote concluído com comprovações salvas." };
        }
      }
    }
  }
  return encerrarFaseV2({ tx, ex, tentativa, escopo, op: fechamento, agora, faseExecutada: fase, intencao, anterior, proximo, exigirTrilhaCompleta: true, reconciliacaoConcluida, preparacaoShopee: !piloto && (fase === "PREPARAR" || fase === "EXECUTAR" && atual?.tipo !== "MUTACAO"), avancoOperacional: avancouNoPiloto,
    progresso: hashProgressoEtapasV2, reconciliar: cp => manterFase && fechamento.desfecho !== "INCERTA" && fechamento.encerramentoComprovado ? cp : reconciliarEtapasV2(cp, null), resumo: resumoEtapasV2,
    validarConclusao: () => {
      const resposta = respostaEtapasV2Schema.parse({ desfecho: fechamento.desfecho, checkpoint: proximo,
        resultado: fechamento.resultado, resumoWhatsapp: fechamento.resumoWhatsapp, formularioSalvo: true, evidencia: null });
      if (!conclusaoComprovada) validarConclusaoEtapasV2(resposta, agora);
    },
  });
}
