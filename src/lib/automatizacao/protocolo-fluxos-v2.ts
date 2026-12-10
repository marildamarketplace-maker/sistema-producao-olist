import { z } from "zod";
import { alvoImpulsionamentoSchema, resultadoImpulsionamentoSchema } from "./resultado-impulsionamento";
import { alvoOfertaSchema, CAPACIDADE_OFERTAS_ANUNCIO, checkpointOfertasSchema, FLUXO_OFERTAS_ANUNCIO, resultadoOfertaSchema } from "./ofertas-anuncio-v2";
import {
  CAPACIDADE_WORKER_V2, checkpointV2Schema, eventoV2Schema, operacaoWorkerV2Schema,
  respostaConfiguracaoV2Schema, respostaReservaV2Schema, trabalhoV2Schema, versoesTrabalhoV2Schema,
} from "./protocolo-v2";
import {
  CAPACIDADE_ETAPAS_V2, CAPACIDADE_IMPULSIONAMENTO_V2, checkpointEtapasV2Schema,
  recursoEtapaV2Schema, respostaEtapasV2Schema,
} from "./etapas-v2";

export const CAPACIDADES_CONSUMIDOR_V2 = [CAPACIDADE_WORKER_V2, CAPACIDADE_ETAPAS_V2, CAPACIDADE_IMPULSIONAMENTO_V2, CAPACIDADE_OFERTAS_ANUNCIO] as const;
export const CAPACIDADE_IMPULSIONAMENTO_LEGADA = "impulsionamento-shopee.etapas.v3" as const;
const capacidadeSchema = z.enum([...CAPACIDADES_CONSUMIDOR_V2, CAPACIDADE_IMPULSIONAMENTO_LEGADA]);
const capacidadesSchema = z.array(capacidadeSchema).min(1).max(4).refine(v => new Set(v).size === v.length);
export const respostaConfiguracaoConsumidorV2Schema = respostaConfiguracaoV2Schema.extend({ capacidades: capacidadesSchema });
export type RespostaConfiguracaoConsumidorV2 = z.infer<typeof respostaConfiguracaoConsumidorV2Schema>;
const versao = z.string().regex(/^[a-zA-Z0-9._+-]{1,80}$/);
const posse = { protocolo: z.literal(2), reserva: z.uuid() };
const cas = { ...posse, revisaoEsperada: z.number().int().nonnegative() };
const fasePreparadaEtapas = z.object({ tipo: z.literal("fase_preparada"), fase: z.literal("EXECUTAR"), hashPromptFase: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const eventoConsumidorV2Schema = z.union([eventoV2Schema, fasePreparadaEtapas]);

export const trabalhoEtapasV2Schema = z.object({
  execucaoId: z.uuid(), reserva: z.uuid(), revisao: z.number().int().nonnegative(),
  fluxo: z.enum(["HABILIDADE_ETAPAS", "SHOPEE_IMPULSIONAMENTO"]), checkpoint: checkpointEtapasV2Schema,
  markdown: z.string().trim().min(1).max(64_000).refine(v => !v.includes("\0")),
  timeoutMs: z.number().int().min(10_000).max(300_000), versoes: versoesTrabalhoV2Schema,
  alvoImpulsionamento: alvoImpulsionamentoSchema.optional(),
}).strict().refine(v => v.fluxo === v.checkpoint.fluxo, "Checkpoint incompatível com o fluxo reservado.");
export type TrabalhoEtapasV2 = z.infer<typeof trabalhoEtapasV2Schema>;
export const trabalhoOfertaAnuncioSchema = z.object({ fluxo: z.literal(FLUXO_OFERTAS_ANUNCIO), execucaoId: z.uuid(), reserva: z.uuid(), revisao: z.number().int().nonnegative(),
  checkpoint: checkpointOfertasSchema, alvoOferta: alvoOfertaSchema, markdown: z.string().min(1).max(64000), timeoutMs: z.number().int().min(10000).max(300000), versoes: versoesTrabalhoV2Schema }).strict();
export type TrabalhoOfertaAnuncio = z.infer<typeof trabalhoOfertaAnuncioSchema>;
export const trabalhoConsumidorV2Schema = z.union([trabalhoV2Schema, trabalhoEtapasV2Schema, trabalhoOfertaAnuncioSchema]);
export type TrabalhoConsumidorV2 = z.infer<typeof trabalhoConsumidorV2Schema>;
export const respostaReservaConsumidorV2Schema = z.object({ trabalho: trabalhoConsumidorV2Schema.nullable(), aguardarMs: respostaReservaV2Schema.shape.aguardarMs }).strict();

export const operacaoConsumidorV2Schema = z.union([
  operacaoWorkerV2Schema,
  z.object({ ...cas, acao: z.literal("fonte_oferta") }).strict(),
  z.object({ ...cas, acao: z.literal("intencao_oferta"), idOperacao: z.uuid(), alvo: alvoOfertaSchema }).strict(),
  z.object({ ...cas, acao: z.literal("resultado_oferta"), idOperacao: z.uuid().nullable(), observacao: resultadoOfertaSchema }).strict(),
  z.object({ ...cas, acao: z.literal("resultado_etapa"), observacao: resultadoImpulsionamentoSchema, idOperacao: z.uuid().nullable() }).strict(),
  z.object({ protocolo: z.literal(2), acao: z.literal("validar"), capacidades: capacidadesSchema }).strict(),
  z.object({ protocolo: z.literal(2), acao: z.literal("reservar"),
    capacidades: capacidadesSchema, workerBuild: versao, cli: versao }).strict(),
  z.object({ ...cas, acao: z.literal("intencao"), idOperacao: z.uuid(), tipo: z.literal("EXECUTAR_ETAPA"), recurso: recursoEtapaV2Schema }).strict(),
  z.object({ ...cas, acao: z.literal("checkpoint"), checkpoint: checkpointEtapasV2Schema }).strict(),
  z.object({ ...posse, acao: z.literal("eventos"), eventos: z.array(eventoConsumidorV2Schema).min(1).max(30) }).strict(),
  z.object({ ...cas, acao: z.literal("finalizar"), desfecho: respostaEtapasV2Schema.shape.desfecho,
    resultado: z.string().trim().min(1).max(2_000).refine(v => !v.includes("\0")),
    resumoWhatsapp: z.string().trim().min(1).max(360).refine(v => !v.includes("\0")),
    checkpoint: checkpointEtapasV2Schema.nullable(), encerramentoComprovado: z.boolean(), idOperacao: z.uuid().nullable() }).strict(),
]);
export type OperacaoConsumidorV2 = z.infer<typeof operacaoConsumidorV2Schema>;

/** A capacidade é negociada antes do claim: consumidores antigos só recebem ofertas. */
export function fluxosSuportadosV2(capacidades: readonly string[]): string[] {
  return [
    ...(capacidades.includes(CAPACIDADE_WORKER_V2) ? ["SHOPEE_OFERTA_RELAMPAGO"] : []),
    ...(capacidades.includes(CAPACIDADE_OFERTAS_ANUNCIO) ? [FLUXO_OFERTAS_ANUNCIO] : []),
    ...(capacidades.includes(CAPACIDADE_ETAPAS_V2) ? ["HABILIDADE_ETAPAS"] : []),
    ...(capacidades.includes(CAPACIDADE_IMPULSIONAMENTO_V2) || capacidades.includes(CAPACIDADE_IMPULSIONAMENTO_LEGADA) ? ["SHOPEE_IMPULSIONAMENTO"] : []),
  ];
}

export function checkpointDoFluxoV2(fluxo: string | null, dado: unknown) {
  if (fluxo === FLUXO_OFERTAS_ANUNCIO) return checkpointOfertasSchema.parse(dado);
  if (fluxo === "SHOPEE_OFERTA_RELAMPAGO") return checkpointV2Schema.parse(dado);
  const checkpoint = checkpointEtapasV2Schema.parse(dado);
  if (checkpoint.fluxo !== fluxo) throw new Error("Checkpoint fora do fluxo ancorado.");
  return checkpoint;
}
