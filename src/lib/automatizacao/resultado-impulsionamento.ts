import { z } from "zod";
import { checkpointEtapasV2Schema, etapaPendenteV2, impulsionamentoConcluido, proximaConferenciaFinal, type CheckpointEtapasV2 } from "./etapas-v2";

export const alvoImpulsionamentoSchema = z.object({
  tipo: z.enum(["CONFERIR", "IMPULSIONAR", "CONFERIR_FINAL"]), etapaId: z.string().min(1).max(80), anuncioId: z.string().regex(/^\d{1,30}$/),
}).strict();
export type AlvoImpulsionamento = z.infer<typeof alvoImpulsionamentoSchema>;
export const resultadoImpulsionamentoSchema = z.object({
  etapaId: z.string().min(1).max(80), anuncioId: z.string().regex(/^\d{1,30}$/),
  situacao: z.enum(["DISPONIVEL", "IMPULSIONADO", "JA_ATIVO", "CONFERIDO", "FALHA_LEITURA", "BLOQUEADO", "INCERTO"]),
  observadoEm: z.iso.datetime({ offset: true }), cronometroSegundos: z.number().int().min(1).max(14_400).nullable(),
  motivo: z.enum(["NENHUM", "TIMEOUT", "ELEMENTO_INDISPONIVEL", "REFERENCIA_DESATUALIZADA", "LOGIN", "CAPTCHA", "DIVERGENCIA", "OUTRO"]),
}).strict().superRefine((r, ctx) => {
  const ativo = ["IMPULSIONADO", "JA_ATIVO", "CONFERIDO"].includes(r.situacao);
  if (ativo !== (r.cronometroSegundos !== null)) ctx.addIssue({ code: "custom", message: "Cronômetro obrigatório somente para resultado ativo." });
  if (["FALHA_LEITURA", "BLOQUEADO", "INCERTO"].includes(r.situacao) === (r.motivo === "NENHUM")) ctx.addIssue({ code: "custom", message: "Motivo incompatível com o resultado." });
});
export type ResultadoImpulsionamento = z.infer<typeof resultadoImpulsionamentoSchema>;

export function alvoImpulsionamento(cp: CheckpointEtapasV2, disponivel = false): AlvoImpulsionamento | null {
  if (cp.fluxo !== "SHOPEE_IMPULSIONAMENTO" || cp.reconciliacaoObrigatoria || cp.ultimaOperacaoIncerta) return null;
  if (cp.fase === "VERIFICAR") {
    const candidato = proximaConferenciaFinal(cp);
    return candidato?.anuncioId ? { tipo: "CONFERIR_FINAL", etapaId: `final:${candidato.anuncioId}`, anuncioId: candidato.anuncioId } : null;
  }
  const etapa = cp.fase === "EXECUTAR" ? etapaPendenteV2(cp) : null;
  return etapa?.tipo === "MUTACAO" ? { tipo: disponivel ? "IMPULSIONAR" : "CONFERIR", etapaId: etapa.id, anuncioId: etapa.alvo } : null;
}

/** O agente informa uma observação; só esta função altera o alvo e a fase autorizados. */
export function aplicarResultadoImpulsionamento(checkpoint: CheckpointEtapasV2, alvo: AlvoImpulsionamento, entrada: unknown, agora: Date) {
  const r = resultadoImpulsionamentoSchema.parse(entrada), cp = checkpointEtapasV2Schema.parse(checkpoint);
  if (cp.fluxo !== "SHOPEE_IMPULSIONAMENTO" || r.etapaId !== alvo.etapaId || r.anuncioId !== alvo.anuncioId) throw new Error("Resultado fora do alvo autorizado.");
  if (new Date(r.observadoEm) > agora || agora.getTime() - new Date(r.observadoEm).getTime() > 300_000) throw new Error("Resultado exige observação recente.");
  const permitidas = alvo.tipo === "CONFERIR" ? ["DISPONIVEL", "JA_ATIVO", "FALHA_LEITURA", "BLOQUEADO"]
    : alvo.tipo === "CONFERIR_FINAL" ? ["CONFERIDO", "FALHA_LEITURA", "BLOQUEADO"] : ["IMPULSIONADO", "JA_ATIVO", "INCERTO", "BLOQUEADO"];
  if (!permitidas.includes(r.situacao)) throw new Error("Resultado incompatível com a operação autorizada.");
  let desfecho: "CONTINUAR" | "FALHA_RECUPERAVEL" | "BLOQUEADA" | "INCERTA" = "CONTINUAR";
  if (r.situacao === "INCERTO" || alvo.tipo === "IMPULSIONAR" && r.situacao === "BLOQUEADO") desfecho = "INCERTA";
  else if (r.situacao === "BLOQUEADO") desfecho = "BLOQUEADA";
  else if (r.situacao === "FALHA_LEITURA") desfecho = "FALHA_RECUPERAVEL";
  else {
    cp.ultimaVerificacaoEm = r.observadoEm;
    const c = cp.impulsionamento.candidatos.find(c => c.anuncioId === alvo.anuncioId);
    if (!c) throw new Error("Anúncio fora do lote.");
    if (r.situacao === "CONFERIDO") {
      if (!cp.impulsionamento.verificacaoFinal) throw new Error("Conferência sem âncora do servidor.");
      cp.impulsionamento.verificacaoFinal.anuncios.push({ anuncioId: r.anuncioId, verificadoEm: r.observadoEm, cronometroSegundos: r.cronometroSegundos! });
    } else if (r.situacao === "IMPULSIONADO" || r.situacao === "JA_ATIVO") {
      const p = cp.plano.find(p => p.id === alvo.etapaId && p.alvo === alvo.anuncioId);
      if (!p || c.estado !== "PENDENTE") throw new Error("Etapa já encerrada ou indisponível.");
      c.estado = r.situacao === "IMPULSIONADO" ? "CONFIRMADO" : "JA_ATIVO";
      c.verificadoEm = r.observadoEm; c.cronometroSegundos = r.cronometroSegundos;
      p.estado = r.situacao === "IMPULSIONADO" ? "CONFIRMADA" : "DESCARTADA";
      p.evidencia = `Anúncio ${r.anuncioId}: ${r.situacao}, cronômetro ${r.cronometroSegundos}s observado.`;
      p.confirmadoEm = r.observadoEm; p.motivo = r.situacao === "JA_ATIVO" ? "Cronômetro preexistente." : null;
      cp.fase = impulsionamentoConcluido(cp) ? "VERIFICAR" : cp.impulsionamento.candidatos.some(c => c.estado === "PENDENTE") ? "EXECUTAR" : "PREPARAR";
    }
  }
  return { checkpoint: checkpointEtapasV2Schema.parse(cp), desfecho, resultado: `Shopee: ${r.situacao}; anúncio ${r.anuncioId}; motivo ${r.motivo}.`, observacao: r };
}

export function schemaResultadoImpulsionamento() {
  return z.toJSONSchema(resultadoImpulsionamentoSchema, { target: "draft-7", unrepresentable: "any", io: "input" });
}
