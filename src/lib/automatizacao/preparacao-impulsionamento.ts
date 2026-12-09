import type { CheckpointEtapasV2 } from "./etapas-v2";

export const PREPARACAO_SHOPEE_MS = 300_000;
export const PREPARACAO_SHOPEE_FASES = 3;
export const MOTIVO_LIMITE_PREPARACAO = "Preparação Shopee atingiu cinco minutos ou três fases sem resolver novos vínculos. Retomada manual necessária.";

type Orcamento = { preparacaoInicioEm: Date | null; preparacaoFases: number };
export function restantePreparacao(ex: Orcamento, agora: Date) {
  if (ex.preparacaoFases >= PREPARACAO_SHOPEE_FASES) return 0;
  return Math.max(0, PREPARACAO_SHOPEE_MS - (ex.preparacaoInicioEm ? agora.getTime() - ex.preparacaoInicioEm.getTime() : 0));
}
export function resolveuCandidato(anterior: CheckpointEtapasV2, proximo: CheckpointEtapasV2) {
  if (!anterior.impulsionamento || !proximo.impulsionamento) return false;
  return proximo.impulsionamento.candidatos.some(c => {
    const a = anterior.impulsionamento!.candidatos.find(p => p.sku === c.sku);
    return (!a?.anuncioId && !!c.anuncioId) || (["INELEGIVEL", "JA_ATIVO", "CONFIRMADO"].includes(c.estado) && (!a || a.estado === "PENDENTE"));
  });
}
export function periodoCalendario(agora: Date) {
  const partes = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", month: "numeric", year: "numeric" }).formatToParts(agora);
  return { mes: Number(partes.find(p => p.type === "month")!.value), ano: Number(partes.find(p => p.type === "year")!.value) };
}
export function fonteAtual(cp: CheckpointEtapasV2, agora: Date) {
  const fonte = cp.impulsionamento?.fonte.calendario, periodo = periodoCalendario(agora);
  return !!fonte && fonte.mes === periodo.mes && fonte.ano === periodo.ano &&
    new Date(fonte.atualizadoEm) <= agora && agora.getTime() - new Date(fonte.atualizadoEm).getTime() <= PREPARACAO_SHOPEE_MS;
}
