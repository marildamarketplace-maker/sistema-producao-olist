/** Estimativa comercial por venda/kit, não uma cotação do transportador. */
export function estimateMercadoLivreShipping(meters: number): number {
  if (!Number.isFinite(meters) || meters <= 0) throw new Error('Metragem inválida para estimar o frete.');
  return Math.round(Math.min(15, Math.max(5, meters * 6)) * 100) / 100;
}
