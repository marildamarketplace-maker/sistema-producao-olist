import { z } from 'zod';
import { DEFAULT_PERCENTAGES, MARKETPLACE_FEES, type MarketplaceId } from '@/lib/marketplaceFees';
import { EMPTY_KIT_OPTIONS } from '@/lib/kitPricing';
import { TIKTOK_SHIPPING_PERCENTAGE } from '@/lib/tiktokShippingFee';

const percentual = z.number().finite().min(0).max(99);
const options = z.object({ shipping: z.number().finite().min(0).max(1_000_000), advertisingPercentage: percentual, affiliatePercentage: percentual, shippingPercentage: percentual });
export const parametrosSchema = z.object({
  taxesPercentage: percentual, laborPercentage: percentual, profitPercentage: percentual,
  extraCosts: z.number().finite().min(0).max(1_000_000),
  extraCostsPerMeter: z.number().finite().min(0).max(1_000_000).default(0),
  channels: z.object({ shopee: options, mercadoLivre: options, tiktokShop: options }),
}).superRefine((p, ctx) => {
  for (const id of Object.keys(MARKETPLACE_FEES) as MarketplaceId[]) {
    const o = p.channels[id];
    const rate = p.taxesPercentage + p.laborPercentage + p.profitPercentage + o.advertisingPercentage
      + (id === 'tiktokShop' ? o.affiliatePercentage + o.shippingPercentage : 0);
    if (rate + Math.min(...MARKETPLACE_FEES[id].ranges.map(r => (r.percentage + (r.proportionalFixedFee ?? 0)) * 100)) >= 100) {
      ctx.addIssue({ code: 'custom', message: `Reduza os percentuais de ${MARKETPLACE_FEES[id].name}; a soma deve ser menor que 100%.` });
    }
  }
});
export const filtrosPrecosSchema = z.object({
  sku: z.string().trim().max(200), status: z.enum(['todos','ativos','inativos']),
  estoque: z.enum(['todos','com-meta','sem-meta','com-minimo','sem-minimo']),
  produtoFornecido: z.enum(['todos','com','sem']), idOlist: z.enum(['todos','com','sem']),
});
export const criarPrecosSchema = z.object({
  chave: z.uuid(), parametros: parametrosSchema,
  selecao: z.discriminatedUnion('modo', [
    z.object({ modo: z.literal('ids'), ids: z.array(z.uuid()).min(1).max(20_000) }),
    z.object({ modo: z.literal('filtro'), filtros: filtrosPrecosSchema }),
  ]),
});
export type ParametrosPrecos = z.infer<typeof parametrosSchema>;
export type FiltrosPrecos = z.infer<typeof filtrosPrecosSchema>;
export type EntradaPrecos = z.infer<typeof criarPrecosSchema>;
export const parametrosIniciais: ParametrosPrecos = { taxesPercentage: DEFAULT_PERCENTAGES.taxes, laborPercentage: DEFAULT_PERCENTAGES.labor, profitPercentage: DEFAULT_PERCENTAGES.profit, extraCosts: 0, extraCostsPerMeter: 0,
  channels: { shopee: {...EMPTY_KIT_OPTIONS}, mercadoLivre: {...EMPTY_KIT_OPTIONS}, tiktokShop: {...EMPTY_KIT_OPTIONS, shippingPercentage: TIKTOK_SHIPPING_PERCENTAGE} } };
export const ESTADOS_ATIVOS = ['PENDENTE','PROCESSANDO'] as const;
export function jobAtivo(status: string) { return ESTADOS_ATIVOS.some(s => s === status); }
export class ErroPrecos extends Error { constructor(message: string, public status = 400) { super(message); } }
