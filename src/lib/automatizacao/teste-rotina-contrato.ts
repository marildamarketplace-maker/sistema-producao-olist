import { z } from "zod";
import { fluxoRotinaV2Schema, statusExecucao } from "./contrato";

export const conflitoTesteRotinaSchema = z.object({
  execucaoAnterior: z.object({ id: z.uuid(), motor: z.enum(["V1", "V2"]),
    fluxo: fluxoRotinaV2Schema.nullable(), status: z.enum(statusExecucao) }).strict(),
  configuracaoAtual: z.object({ motor: z.enum(["V1", "V2"]), fluxo: fluxoRotinaV2Schema.nullable(), habilidadeId: z.uuid() }).strict(),
  revisaoRotina: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type ConflitoTesteRotina = z.infer<typeof conflitoTesteRotinaSchema>;

export const iniciarConfiguracaoAtualSchema = z.object({
  execucaoAnteriorId: z.uuid(), revisaoRotina: z.string().regex(/^[a-f0-9]{64}$/),
  confirmarEncerramento: z.literal(true), confirmarEstadoRemoto: z.literal(true),
}).strict();
export type EntradaIniciarConfiguracaoAtual = z.infer<typeof iniciarConfiguracaoAtualSchema>;
