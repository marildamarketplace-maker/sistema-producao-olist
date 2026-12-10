import { z } from "zod";

const horaSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const horarioSchema = z.union([z.object({
  dia: z.number().int().min(0).max(6),
  hora: horaSchema,
}).strict(), z.object({
  diaMes: z.number().int().min(1).max(31),
  hora: horaSchema,
}).strict()]);

export type HorarioRotina = z.infer<typeof horarioSchema>;

export const horariosSchema = z.array(horarioSchema).min(1).max(56).refine(
  (horarios) => new Set(horarios.map((item) => `${"dia" in item ? `semana:${item.dia}` : `mes:${item.diaMes}`}:${item.hora}`)).size === horarios.length,
  "Remova os horários duplicados.",
);

export const habilidadeSchema = z.object({
  nome: z.string().trim().min(1).max(120),
  markdown: z.string().min(1).max(32_000).refine((texto) => texto.trim().length > 0 && !texto.includes("\0")),
});

export const fluxosRotinaV2 = ["HABILIDADE_ETAPAS", "SHOPEE_IMPULSIONAMENTO", "SHOPEE_OFERTA_RELAMPAGO", "SHOPEE_OFERTA_ANUNCIO"] as const;
export const fluxoRotinaV2Schema = z.enum(fluxosRotinaV2);
export type FluxoRotinaV2 = z.infer<typeof fluxoRotinaV2Schema>;

export const rotinaSchema = z.object({
  nome: z.string().trim().min(1).max(120),
  habilidadeId: z.uuid(),
  horarios: horariosSchema,
  ativa: z.boolean().default(false),
  motor: z.enum(["V1", "V2"]).default("V1"),
  fluxo: fluxoRotinaV2Schema.nullable().optional(),
}).transform((v) => ({ ...v, fluxo: v.fluxo === undefined ? v.motor === "V2" ? "HABILIDADE_ETAPAS" as const : null : v.fluxo }))
  .refine((v) => v.motor === "V2" ? v.fluxo !== null : v.fluxo === null,
    { message: "Escolha um fluxo para o V2; o V1 preserva a execução por prompt sem fluxo de etapas.", path: ["fluxo"] });

export const statusExecucao = ["PENDENTE", "EM_EXECUCAO", "AGUARDANDO_RETRY", "CONCLUIDA", "FALHA_FINAL", "BLOQUEADA", "QUARENTENA", "SUBSTITUIDA", "CANCELADA"] as const;
