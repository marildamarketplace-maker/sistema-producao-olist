import type { CheckpointV2, TrabalhoV2 } from "../../src/lib/automatizacao/protocolo-v2";

export const agoraV2 = new Date("2026-12-04T10:00:00Z");
export function checkpointTesteV2(): CheckpointV2 {
  return { versao: 1, loja: "meuryshop", fase: "PREPARAR",
    contexto: { timezone: "America/Sao_Paulo", dataBase: "2026-12-04", mesFonte: 12, anoFonte: 2026, limiteInicio: "2026-12-04T03:00:00Z", limiteFim: "2026-12-07T02:59:59Z" },
    campanha: { id: null, inicio: "2026-12-05T03:00:00Z", fim: "2026-12-06T03:00:00Z", capacidade: 1 },
    fonte: { pagina: 1, paginasLidas: [1], esgotada: true, coberturaCompleta: true },
    candidatos: [{ anuncioId: "123456", sku: "SKU-1", variantes: [{ varianteId: "234567", sku: "SKU-1-A", saldoFisico: 10, saldoPermitido: 100, precoOriginalCentavos: 1000 }] }],
    anunciosConfirmados: [], observacoesRemotas: [], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: null, ultimaOperacaoIncerta: null };
}
export function trabalhoTesteV2(checkpoint = checkpointTesteV2()): TrabalhoV2 {
  return { execucaoId: "11111111-1111-4111-8111-111111111111", reserva: "22222222-2222-4222-8222-222222222222", revisao: 0,
    checkpoint, markdown: "Habilidade de teste sem dados privados.", timeoutMs: 180000,
    versoes: { tarefaId: "33333333-3333-4333-8333-333333333333", tarefaNumero: 1, compartilhadaId: null, hashPrompt: "a".repeat(64), workerBuild: "teste", cli: "1.0.0" } };
}
export function confirmarTesteV2(checkpoint: CheckpointV2): CheckpointV2 {
  return { ...checkpoint, fase: "VERIFICAR", campanha: { ...checkpoint.campanha, id: "345678" }, ultimaVerificacaoEm: agoraV2.toISOString(),
    observacoesRemotas: [{ anuncioId: "123456", verificadoEm: agoraV2.toISOString(), estado: "CONFIRMADO", motivo: null }],
    anunciosConfirmados: [{ anuncioId: "123456", verificadoEm: agoraV2.toISOString(), variantes: [{ varianteId: "234567", precoOriginalCentavos: 1000, precoOfertaCentavos: 850, estoqueCampanha: 10, habilitada: true, compraSemLimite: true }] }] };
}
