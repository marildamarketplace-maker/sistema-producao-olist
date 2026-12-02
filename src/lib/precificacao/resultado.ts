import { z } from 'zod';
export const resumoPrecosSchema=z.object({id:z.string(),status:z.string(),total:z.number(),processados:z.number(),pendencias:z.number(),erro:z.string().nullable(),createdAt:z.string(),finalizadoEm:z.string().nullable()});
export const resultadoPrecosSchema=z.object({custo:z.number(),consumo:z.number(),precoFornecedor:z.number(),quantidade:z.number(),origem:z.string(),aviso:z.string(),prices:z.object({shopee:z.number().optional(),mercadoLivre:z.number().optional(),tiktokShop:z.number().optional(),dominioProprio:z.number().optional()})});
export const itemPrecosSchema=z.object({produtoId:z.string(),sku:z.string(),idOlist:z.string().nullable(),resultado:resultadoPrecosSchema.nullable(),motivo:z.string().nullable()});
export const paginaPrecosSchema=z.object({job:resumoPrecosSchema,itens:z.array(itemPrecosSchema),cursor:z.string().nullable()});
export type ResumoPrecos=z.infer<typeof resumoPrecosSchema>;
export type ItemPrecos=z.infer<typeof itemPrecosSchema>;
function celula(value:unknown) {let text=String(value??'');if(/^[\s]*[=+\-@\t\r]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';}
const decimal=(value:number|undefined)=>value===undefined?'':value.toFixed(2).replace('.',',');
export const CABECALHO_PRECOS='\ufeffSKU;ID Olist;Custo;Consumo;Preço fornecedor;Peças;Origem quantidade;Shopee;Mercado Livre Premium;TikTok Shop;Site próprio;Status;Motivo;Aviso\r\n';
export function linhaPrecos(item:ItemPrecos) {
  const r=item.resultado;
  return [item.sku,item.idOlist,decimal(r?.custo),r?.consumo?.toString().replace('.',','),decimal(r?.precoFornecedor),r?.quantidade,r?.origem,
    decimal(r?.prices.shopee),decimal(r?.prices.mercadoLivre),decimal(r?.prices.tiktokShop),decimal(r?.prices.dominioProprio),
    item.motivo?'PENDENTE':r?'CALCULADO':'NÃO PROCESSADO',item.motivo,r?.aviso].map(celula).join(';')+'\r\n';
}
