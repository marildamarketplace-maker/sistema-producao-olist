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

export const rotinaSchema = z.object({
  nome: z.string().trim().min(1).max(120),
  habilidadeId: z.uuid(),
  horarios: horariosSchema,
  ativa: z.boolean().default(false),
  motor: z.enum(["V1", "V2"]).default("V1"),
  fluxo: z.literal("SHOPEE_OFERTA_RELAMPAGO").nullable().default(null),
}).refine((v) => v.motor === "V2" ? v.fluxo === "SHOPEE_OFERTA_RELAMPAGO" : v.fluxo === null,
  { message: "V2 exige o fluxo de ofertas Shopee; V1 preserva o executor original.", path: ["motor"] });

export const statusExecucao = ["PENDENTE", "EM_EXECUCAO", "AGUARDANDO_RETRY", "CONCLUIDA", "FALHA_FINAL", "BLOQUEADA", "QUARENTENA", "SUBSTITUIDA"] as const;
