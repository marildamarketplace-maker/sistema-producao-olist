import { isDeepStrictEqual } from "node:util";
import { Prisma, type ExecucaoAutomatizacao } from "@prisma/client";
import { alvoImpulsionamentoSchema, aplicarResultadoImpulsionamento, type ResultadoImpulsionamento } from "./resultado-impulsionamento";
import { checkpointEtapasV2Schema, resumoEtapasV2, tamanhoPersistenciaEtapasV2, validarTransicaoEtapasV2 } from "./etapas-v2";
import { LIMITES_V2 } from "./protocolo-v2";
import { registrarIntervaloImpulsionamento } from "./intervalo-impulsionamento";
import { resolveuCandidato } from "./preparacao-impulsionamento";
import { ConflitoAutomatizacao } from "./recurso-browser";

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
export async function persistirResultadoImpulsionamento(o: {
  tx: Prisma.TransactionClient; ex: ExecucaoAutomatizacao; aplicativoId: string; agora: Date;
  op: { reserva: string; revisaoEsperada: number; observacao: ResultadoImpulsionamento; idOperacao: string | null };
}) {
  const { tx, ex, op, aplicativoId, agora } = o;
  if (ex.fluxo !== "SHOPEE_IMPULSIONAMENTO") throw new ConflitoAutomatizacao("Resultado restrito ao piloto Shopee.");
  const chave = `resultado:${op.reserva}`;
  const previa = await tx.eventoAutomatizacaoV2.findUnique({ where: { execucaoId_idOperacao: { execucaoId: ex.id, idOperacao: chave } }, select: { dados: true } });
  if (previa) {
    const p = previa.dados;
    if (!p || typeof p !== "object" || Array.isArray(p) || !isDeepStrictEqual(p.observacao, json(op.observacao)) || p.idOperacao !== op.idOperacao) throw new ConflitoAutomatizacao("Esta etapa já tem outro resultado salvo.");
    return { ok: true as const, revisao: ex.revisaoCheckpoint };
  }
  if (op.revisaoEsperada !== ex.revisaoCheckpoint) throw new ConflitoAutomatizacao("Revisão do resultado divergente.");
  const inicio = await tx.eventoAutomatizacaoV2.findFirst({ where: { execucaoId: ex.id, reserva: op.reserva, tipo: "FASE_INICIADA", aplicativoId }, select: { dados: true } });
  const dados = inicio?.dados;
  const alvo = alvoImpulsionamentoSchema.safeParse(dados && typeof dados === "object" && !Array.isArray(dados) ? dados.alvoImpulsionamento : null);
  if (!alvo.success) throw new ConflitoAutomatizacao("Alvo do piloto indisponível.");
  if (alvo.data.tipo === "IMPULSIONAR") {
    const i = ex.intencaoV2;
    if (!i || typeof i !== "object" || Array.isArray(i) || i.idOperacao !== op.idOperacao) throw new ConflitoAutomatizacao("Resultado sem intenção autorizada.");
  } else if (op.idOperacao) throw new ConflitoAutomatizacao("Leitura não admite intenção comercial.");
  const anterior = checkpointEtapasV2Schema.parse(ex.checkpointV2);
  let aplicado: ReturnType<typeof aplicarResultadoImpulsionamento>;
  try {
    aplicado = aplicarResultadoImpulsionamento(anterior, alvo.data, op.observacao, agora);
    validarTransicaoEtapasV2(anterior, aplicado.checkpoint, agora);
    if (tamanhoPersistenciaEtapasV2(aplicado.checkpoint) > LIMITES_V2.checkpointBytes) throw new Error("LIMITE");
  } catch { throw new ConflitoAutomatizacao("Observação incompatível com o alvo, estado, prazo ou limite do checkpoint."); }
  if (["DISPONIVEL", "IMPULSIONADO", "JA_ATIVO", "CONFERIDO"].includes(op.observacao.situacao)) {
    const eventos = await tx.eventoAutomatizacaoV2.findMany({ where: { reserva: op.reserva, tipo: "FERRAMENTA" }, select: { dados: true }, take: 301 });
    let snapshot = -1, clique = -1;
    for (const { dados: d } of eventos) {
      if (!d || typeof d !== "object" || Array.isArray(d) || typeof d.sequencia !== "number") continue;
      if (d.tipo === "ferramenta_concluida" && d.ferramenta === "browser_snapshot") snapshot = Math.max(snapshot, d.sequencia);
      if (d.ferramenta === "browser_click") clique = Math.max(clique, d.sequencia);
    }
    if (snapshot < 0 || op.observacao.situacao === "IMPULSIONADO" && (clique < 0 || snapshot <= clique)) throw new ConflitoAutomatizacao("Resultado exige snapshot posterior à interação.");
  }
  const revisao = ex.revisaoCheckpoint + 1;
  await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { checkpointV2: json(aplicado.checkpoint),
    resumoV2: json(resumoEtapasV2(aplicado.checkpoint, revisao)), revisaoCheckpoint: revisao,
    ...(resolveuCandidato(anterior, aplicado.checkpoint) ? { preparacaoInicioEm: null, preparacaoFases: 0 } : {}) } });
  await registrarIntervaloImpulsionamento(tx, ex, anterior, aplicado.checkpoint, agora);
  await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId, execucaoId: ex.id, reserva: op.reserva, idOperacao: chave,
    tipo: "RESULTADO_ETAPA", dados: json({ alvo: alvo.data, observacao: op.observacao, idOperacao: op.idOperacao, rodada: ex.rodada, desfecho: aplicado.desfecho }) } });
  return { ok: true as const, revisao };
}
