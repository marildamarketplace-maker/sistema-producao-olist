import { z } from "zod";

export const fonteOfertasSchema = z.object({
  pagina: z.number().int().min(1).max(200), posicao: z.number().int().min(0).max(20),
  temMais: z.boolean(), consultadoEm: z.iso.datetime({ offset: true }),
  produtos: z.array(z.object({ sku: z.string().min(1).max(160), anuncioId: z.string().regex(/^\d{1,30}$/).nullable(), titulo: z.string().max(400), saldoERP: z.number().finite(), ordemERP: z.number().int().nonnegative() }).strict()).max(20),
}).strict();
export type FonteOfertas = z.infer<typeof fonteOfertasSchema>;
export const respostaFonteOfertasSchema = z.object({ ok: z.literal(true), revisao: z.number().int().nonnegative(), fonte: fonteOfertasSchema }).strict();
