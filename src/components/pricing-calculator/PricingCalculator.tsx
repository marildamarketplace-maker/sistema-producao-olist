"use client";

import { calculateSaleChannel, calculateSaleChannels } from "@/lib/salePricing";
import { useMemo, useState } from "react";
import { calculateFabricConsumption } from "@/lib/fabricConsumption";
import { calculateAdvertisingScenarios } from "@/lib/advertisingReturn";
import { KitOptions, KitPricing, parseKitQuantities } from "@/lib/kitPricing";
import { SalesChannelId } from "@/lib/marketplaceFees";
import { DEFAULT_PERCENTAGES } from "@/lib/marketplaceFees";
import { PricingInput } from "@/lib/pricingCalculator";
import { TIKTOK_SHIPPING_PERCENTAGE } from "@/lib/tiktokShippingFee";

type FormState = {
  pricePerMeter: string;
  metersUsed: string;
  extraCosts: string;
  taxesPercentage: string;
  laborPercentage: string;
  profitPercentage: string;
};

const INITIAL_FORM: FormState = {
  pricePerMeter: "16,99",
  metersUsed: "3",
  extraCosts: "0,00",
  taxesPercentage: String(DEFAULT_PERCENTAGES.taxes),
  laborPercentage: String(DEFAULT_PERCENTAGES.labor),
  profitPercentage: String(DEFAULT_PERCENTAGES.profit),
};

const currencyFormatter = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const percentageFormatter = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

function parseDecimal(value: string) {
  const normalized = value.trim().includes(",")
    ? value.trim().replace(/\./g, "").replace(",", ".")
    : value.trim();
  return normalized === "" ? 0 : Number(normalized);
}

function formatCurrency(value: number) {
  return currencyFormatter.format(value);
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return <div className="flex items-center justify-between gap-4 py-1.5 text-sm">
    <span className="text-slate-500">{label}</span>
    <span className="text-right font-medium text-slate-800">{value}</span>
  </div>;
}

type KitFormState = Record<keyof KitOptions, string>;
const KIT_CHANNELS = [
  { id: "shopee", name: "Shopee" },
  { id: "mercadoLivre", name: "Mercado Livre Premium" },
  { id: "tiktokShop", name: "TikTok Shop" },
] as const;
const KIT_FIELDS: Array<{ key: keyof KitOptions; label: string; tiktokOnly?: boolean }> = [
  { key: "shipping", label: "Frete pago por você por kit (R$)" },
  { key: "advertisingPercentage", label: "Reserva para anúncios (%)" },
  { key: "affiliatePercentage", label: "Comissão de afiliados (%)", tiktokOnly: true },
  { key: "shippingPercentage", label: "Programa de envio (%, teto R$ 50)", tiktokOnly: true },
];
const INITIAL_KIT_FORM: KitFormState = {
  shipping: "0", advertisingPercentage: "0", affiliatePercentage: "0", shippingPercentage: "0",
};

function KitSimulation({ input, channelId, quantity, allOptions }: { allOptions: Record<SalesChannelId, KitFormState>; input: PricingInput; channelId: SalesChannelId; quantity: string }) {
  const ownDomain = channelId === "dominioProprio";
  const simulation = useMemo(() => {
    try {
      const quantities = parseKitQuantities(quantity);
      if (!quantities) return null;
      const channelOptions = Object.fromEntries(Object.entries(allOptions).map(([id, form]) => [id,
        Object.fromEntries(Object.entries(form).map(([key, value]) => [key, parseDecimal(value)]))])) as Record<SalesChannelId, KitOptions>;
      return calculateSaleChannel(input, channelId, quantities, channelOptions);
    } catch {
      return null;
    }
  }, [input, channelId, quantity, allOptions]);
  return <details className="mt-5 min-w-0 border-t border-slate-200 pt-4">
    <summary className="min-h-11 cursor-pointer rounded-md py-3 text-sm font-semibold text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">Preço recomendado para kits</summary>
    <p className="mt-2 text-xs text-slate-600">Metragem por peça × quantidade do kit. Gastos extras são por kit, sem multiplicar. Taxas recalculadas pelo preço final do kit. A meta de lucro por peça tem redução de 7% × quantidade de peças: 14% no kit de 2, 21% no de 3 e 35% no de 5, em relação à venda avulsa nas mesmas condições, limitada a 100% para kits maiores. A margem desejada e o arredondamento podem elevar o lucro final.</p>
    <p className="mt-3 text-xs text-slate-600">{ownDomain ? "Preço igual ao menor marketplace para a mesma quantidade. Sem taxas de marketplace ou reserva para anúncios no site." : "Mercado Livre: frete estimado de R$ 6/m, piso R$ 5 e teto R$ 15 pela metragem total do kit. Demais custos em Percentuais do cálculo; zero desconsidera esses custos. Lucro desejado preservado após a reserva para anúncios. As taxas são as cadastradas na calculadora; confirme as condições do anúncio."}</p>
    {!simulation ? <p role="alert" className="mt-3 text-sm text-red-700">Não foi possível calcular os kits. Informe uma quantidade inteira de pelo menos 2 unidades, revise os custos e reduza os percentuais; a soma das taxas e margens deve ser menor que 100%.</p> : <div className="mt-4 space-y-3" aria-live="polite">
      {simulation.map(kit => <details key={kit.quantity} className="rounded-md border border-slate-200 p-3">
        <summary className="min-h-11 cursor-pointer rounded-md py-2 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">
          <span className="font-semibold">Kit de {kit.quantity} — {formatCurrency(kit.recommendedPrice)}</span>
          <span className="mt-1 block text-xs text-slate-600">{formatCurrency(kit.unitPrice)} por peça · Lucro total {formatCurrency(kit.estimatedProfit)} · Lucro por peça {formatCurrency(kit.profitPerUnit)}</span>
        </summary>
        <div className="mt-3 border-t border-slate-200 pt-3">
          <DetailRow label="Redução na meta de lucro por peça" value={`${kit.profitReductionPercentage}%`} />
          <DetailRow label="Meta de lucro por peça" value={formatCurrency(kit.targetProfitPerUnit)} />
          <DetailRow label="Mínimo calculado" value={formatCurrency(kit.minimumPrice)} />
          <DetailRow label="Custo material" value={formatCurrency(kit.materialCost)} />
          <DetailRow label="Gastos extras por kit" value={formatCurrency(kit.extraCosts)} />
          {!ownDomain && <>
            <DetailRow label="Frete por kit" value={formatCurrency(kit.shipping)} />
            <DetailRow label="Taxas de marketplace" value={formatCurrency(kit.marketplaceCost)} />
            <DetailRow label="Taxa percentual" value={`${percentageFormatter.format(kit.percentageFee)}%`} />
            <DetailRow label="Taxa fixa" value={formatCurrency(kit.fixedFee)} />
            {channelId === "tiktokShop" && <>
              <DetailRow label="Afiliados" value={formatCurrency(kit.affiliates)} />
              <DetailRow label="Programa de envio" value={formatCurrency(kit.shippingService)} />
            </>}
            <DetailRow label="Reserva para anúncios" value={formatCurrency(kit.advertising)} />
          </>}
          <DetailRow label="Impostos" value={formatCurrency(kit.taxes)} />
          <DetailRow label="Trabalho" value={formatCurrency(kit.labor)} />
          <DetailRow label={ownDomain ? "Lucro antes de anúncios" : "Lucro após reserva para anúncios"} value={formatCurrency(kit.estimatedProfit)} />
          <DetailRow label="Margem de lucro" value={`${percentageFormatter.format(kit.netMargin)}%`} />
        </div>
      </details>)}
    </div>}
  </details>;
}

function ResultCard({ result, isLowest, input, kitQuantity, allOptions }: { allOptions: Record<SalesChannelId, KitFormState>; result: KitPricing; isLowest: boolean; input: PricingInput; kitQuantity: string }) {
  const isOwnDomain = result.marketplaceId === "dominioProprio";
  const scenarios = calculateAdvertisingScenarios(result);
  const metric = result.marketplaceId === "tiktokShop" ? "ROI" : "ROAS";
  return <article className={`rounded-xl border bg-white p-5 shadow-sm ${isLowest ? "border-emerald-400 ring-2 ring-emerald-100" : "border-slate-200"}`}>
    <div className="flex items-start justify-between gap-3">
      <h2 className="text-lg font-semibold text-slate-900">{result.marketplaceName}</h2>
      {isLowest && <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-700">Menor preço</span>}
    </div>
    <p className="mt-5 text-sm text-slate-500">Preço recomendado</p>
    <p className="mt-1 text-3xl font-bold tracking-tight text-slate-950">{formatCurrency(result.recommendedPrice)}</p>
    <p className="mt-2 text-xs text-slate-500">Mínimo calculado: {formatCurrency(result.minimumPrice)}</p>

    <details className="mt-5 border-t border-slate-200 pt-4">
      <summary className="min-h-11 cursor-pointer rounded-md py-3 text-sm font-semibold text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">{metric} publicitário por objetivo</summary>
      <div className="mt-3 space-y-3">
      <p className="text-xs text-slate-600">Receita atribuída ÷ gasto em anúncios, no preço recomendado acima.</p>
      {scenarios ? scenarios.map((scenario) => <div key={scenario.label} className="rounded-md border border-slate-200 p-3">
        <p className="text-sm font-medium text-slate-800">{scenario.label}</p>
        <p className="mt-1 text-xl font-semibold text-slate-900">{metric} {percentageFormatter.format(scenario.returnMultiple)}x</p>
        <p className="mt-1 text-xs text-slate-600">Anúncios por venda: até {formatCurrency(Math.floor(scenario.adCost * 100) / 100)}</p>
        <p className="mt-1 text-xs text-slate-600">Lucro após anúncios: {formatCurrency(scenario.profitAfterAds)} · margem {percentageFormatter.format(scenario.netMargin)}%</p>
      </div>) : <p role="status" className="text-sm text-slate-600">Sem sobra para anúncios. Aumente o preço ou revise os custos para calcular um retorno de equilíbrio.</p>}
      <p className="text-xs text-slate-600">{result.marketplaceId === "shopee"
        ? "Shopee: vendas atribuídas até 7 dias após o clique ou 1 dia após a visualização do anúncio."
        : result.marketplaceId === "tiktokShop"
          ? "TikTok: receita total dos pedidos atribuídos ao plano ÷ despesa publicitária. No GMV Max, pode incluir pedidos pagos e orgânicos."
          : isOwnDomain
            ? "Domínio Próprio: receita atribuída aos anúncios ÷ investimento em publicidade. Ex.: ROAS 2x = R$ 2 em receita por R$ 1 em anúncios."
            : "Mercado Livre: receita atribuída por real investido. Ex.: ROAS 2x = R$ 2 em receita por R$ 1 em anúncios."}</p>
      </div>
    </details>
    <div className="mt-5 border-t border-slate-200 pt-3">
      <DetailRow label="Custo material" value={formatCurrency(result.materialCost)} />
      <DetailRow label="Gastos extras" value={formatCurrency(input.extraCosts)} />
      {result.marketplaceId === "mercadoLivre" && <DetailRow label="Frete grátis estimado" value={formatCurrency(result.shipping)} />}
      {!isOwnDomain && <>
      <DetailRow label="Custo do produto" value={formatCurrency(result.totalCost)} />
      <DetailRow label="Marketplace" value={formatCurrency(result.marketplaceCost)} />
      {result.marketplaceId !== "mercadoLivre" && <DetailRow label="Frete" value={formatCurrency(result.shipping)} />}
      {([['advertising', 'Reserva para anúncios'], ['affiliates', 'Afiliados'], ['shippingService', 'Programa de envio']] as const).map(([key, label]) => <DetailRow key={key} label={label} value={formatCurrency(result[key])} />)}
      <DetailRow label="Taxa percentual" value={`${percentageFormatter.format(result.percentageFee)}%`} />
      <DetailRow label="Taxa fixa" value={formatCurrency(result.fixedFee)} />
      </>}
      <DetailRow label="Impostos" value={formatCurrency(result.taxes)} />
      <DetailRow label="Trabalho" value={formatCurrency(result.labor)} />
      <DetailRow label="Lucro após reserva para anúncios" value={formatCurrency(result.estimatedProfit)} />
    </div>
    <div className="mt-3 flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2.5 text-sm">
      <span className="font-medium text-slate-600">Margem após reserva para anúncios</span>
      <span className="font-semibold text-slate-900">{percentageFormatter.format(result.netMargin)}%</span>
    </div>
    <KitSimulation allOptions={allOptions} input={input} channelId={result.marketplaceId} quantity={kitQuantity} />
  </article>;
}

function FabricConsumption({ onApply }: { onApply: (meters: string) => void }) {
  const [dimensions, setDimensions] = useState({ fabricWidth: "145", pieceWidth: "45", pieceLength: "35" });
  let result: ReturnType<typeof calculateFabricConsumption> | null = null;
  let error = "";
  try {
    result = calculateFabricConsumption(parseDecimal(dimensions.fabricWidth), parseDecimal(dimensions.pieceWidth), parseDecimal(dimensions.pieceLength));
  } catch (cause) {
    error = cause instanceof Error ? cause.message : "Revise as medidas.";
  }
  const fields: Array<{ key: keyof typeof dimensions; label: string }> = [
    { key: "fabricWidth", label: "Largura útil do tecido (cm)" },
    { key: "pieceWidth", label: "Largura da peça no tecido (cm)" },
    { key: "pieceLength", label: "Comprimento da peça (cm)" },
  ];
  return <details className="mt-5 min-w-0 border-t border-slate-200 pt-4">
    <summary className="min-h-11 cursor-pointer rounded-md py-3 text-sm font-semibold text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">Calcular metragem pelas medidas da peça</summary>
    <p className="mt-2 text-xs text-slate-600">Informe as medidas de corte, incluindo bainha e margens necessárias. A largura da peça fica na largura do tecido; para girar o corte, inverta largura e comprimento.</p>
    <div className="mt-4 grid gap-4 md:grid-cols-3">
      {fields.map(field => <label key={field.key} className="block min-w-0 text-sm font-medium text-slate-700">
        {field.label}
        <input className="input mt-1.5 min-h-11" inputMode="decimal" value={dimensions[field.key]}
          onChange={event => setDimensions(current => ({ ...current, [field.key]: event.target.value }))} />
      </label>)}
    </div>
    {result ? <div className="mt-4 space-y-3">
      <p role="status" className="text-sm text-slate-700">{result.piecesPerRow} peças por fileira · {percentageFormatter.format(parseDecimal(dimensions.pieceLength))} cm ÷ {result.piecesPerRow} = {percentageFormatter.format(result.exactCmPerPiece)} cm por peça. Arredondado para cima: <strong>{result.roundedCmPerPiece} cm ({percentageFormatter.format(result.metersPerPiece)} m) por peça.</strong></p>
      <p className="text-xs text-slate-600">Consumo médio para fileiras completas, com a sobra lateral já considerada. Um lote que termine com fileira incompleta pode consumir mais por peça.</p>
      <button type="button" className="min-h-11 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 focus-visible:ring-offset-2"
        onClick={() => { if (result) onApply(String(result.metersPerPiece).replace(".", ",")); }}>Usar {percentageFormatter.format(result.metersPerPiece)} m por peça</button>
    </div> : <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
  </details>;
}

export function PricingCalculator() {
  const [form, setForm] = useState(INITIAL_FORM);
  const [kitQuantity, setKitQuantity] = useState("");
  const invalidKitQuantity = parseKitQuantities(kitQuantity) === null;
  const [kitForms, setKitForms] = useState<Record<SalesChannelId, KitFormState>>({
    shopee: { ...INITIAL_KIT_FORM }, mercadoLivre: { ...INITIAL_KIT_FORM },
    tiktokShop: { ...INITIAL_KIT_FORM, shippingPercentage: String(TIKTOK_SHIPPING_PERCENTAGE) }, dominioProprio: { ...INITIAL_KIT_FORM },
  });

  const calculation = useMemo(() => {
    const values = Object.fromEntries(Object.entries(form).map(([key, value]) => [key, parseDecimal(value)])) as Record<keyof FormState, number>;
    const hasInvalidValue = Object.values(values).some((value) => !Number.isFinite(value) || value < 0);
    const totalPercentage = values.taxesPercentage + values.laborPercentage + values.profitPercentage;
    if (hasInvalidValue || values.pricePerMeter <= 0 || values.metersUsed <= 0 || totalPercentage >= 80) return null;

    try {
      const channelOptions = Object.fromEntries(Object.entries(kitForms).map(([id, fields]) => [id,
        Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, parseDecimal(value)]))])) as Record<SalesChannelId, KitOptions>;
      const { results, errors } = calculateSaleChannels(values, channelOptions);
      return { results: Object.values(results), errors };
    } catch {
      return null;
    }
  }, [form, kitForms]);

  const prices = calculation?.results ?? [];
  const lowestPrice = prices.length ? Math.min(...prices.map((result) => result.recommendedPrice)) : null;

  function updateField(field: keyof FormState, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  const fields: Array<{ key: keyof FormState; label: string; suffix?: string }> = [
    { key: "pricePerMeter", label: "Preço por metro", suffix: "R$" },
    { key: "metersUsed", label: "Metragem por peça", suffix: "m" },
    { key: "extraCosts", label: "Gastos extras por venda/kit", suffix: "R$" },
  ];
  const optionalFields: Array<{ key: keyof FormState; label: string }> = [
    { key: "taxesPercentage", label: "Imposto" },
    { key: "laborPercentage", label: "Trabalho" },
    { key: "profitPercentage", label: "Lucro desejado" },
  ];

  return <div className="space-y-6">
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm md:p-6">
      <div className="grid gap-4 md:grid-cols-3">
        {fields.map((field) => <label key={field.key} className="block text-sm font-medium text-slate-700">
          {field.label}
          <div className="relative mt-1.5">
            <input className="input pr-11" inputMode="decimal" value={form[field.key]} onChange={(event) => updateField(field.key, event.target.value)} />
            <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-medium text-slate-400">{field.suffix}</span>
          </div>
        </label>)}
      </div>

      <FabricConsumption onApply={meters => updateField("metersUsed", meters)} />

      <label className="mt-5 block text-sm font-medium text-slate-700">
        Quantidades personalizadas de unidades por kit
        <input className="input mt-1.5 min-h-11" type="text" inputMode="text"
          value={kitQuantity} onChange={event => setKitQuantity(event.target.value)}
          placeholder="Ex.: 2,4,6" aria-invalid={invalidKitQuantity} aria-describedby={invalidKitQuantity ? "kit-quantity-help kit-quantity-error" : "kit-quantity-help"} />
      </label>
      <p id="kit-quantity-help" className="mt-2 text-xs text-slate-600">Separe as quantidades por vírgula, por exemplo: 2,4,6. Somente as quantidades informadas aparecem em todos os canais, sem repetições. Deixe vazio para ver os exemplos de 2, 3 e 5.</p>
      {invalidKitQuantity && <p id="kit-quantity-error" role="alert" className="mt-2 text-sm text-red-700">Informe números inteiros de pelo menos 2 unidades, separados por vírgula (ex.: 2,4,6).</p>}

      <details className="mt-5 border-t border-slate-200 pt-4">
        <summary className="cursor-pointer select-none text-sm font-medium text-slate-700">Percentuais do cálculo</summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          {optionalFields.map((field) => <label key={field.key} className="block text-sm font-medium text-slate-700">
            {field.label}
            <div className="relative mt-1.5">
              <input className="input pr-9" inputMode="decimal" value={form[field.key]} onChange={(event) => updateField(field.key, event.target.value)} />
              <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-slate-400">%</span>
            </div>
          </label>)}
        </div>
        <p className="mt-5 text-xs text-slate-600">Custos adicionais para vendas avulsas e kits. Frete em reais por kit; demais campos em percentual. Zero desconsidera o custo. Os valores são independentes por canal.</p>
        <div className="mt-4 space-y-4">
          {KIT_CHANNELS.map(channel => <fieldset key={channel.id} className="min-w-0 rounded-md border border-slate-200 p-4">
            <legend className="px-1 text-sm font-semibold text-slate-900">{channel.name}</legend>
            {channel.id === "mercadoLivre" && <p className="mb-3 text-sm text-slate-600">Frete grátis estimado: R$ 6 por metro consumido, com piso de R$ 5 e teto de R$ 15 por venda/kit. Nos kits, considera a metragem total.</p>}
            <div className="grid gap-4 sm:grid-cols-2">
              {KIT_FIELDS.filter(field => (field.key !== "shipping" || channel.id !== "mercadoLivre") && (!field.tiktokOnly || channel.id === "tiktokShop")).map(field => <label key={field.key} className="block text-sm font-medium text-slate-700">
                {field.label}
                <input className="input mt-1 min-h-11" inputMode="decimal" value={kitForms[channel.id][field.key]} onChange={event => {
                  const value = event.target.value;
                  setKitForms(current => ({ ...current, [channel.id]: { ...current[channel.id], [field.key]: value } }));
                }} />
              </label>)}
            </div>
          </fieldset>)}
        </div>
      </details>
    </section>

    {!calculation && <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Preencha valores positivos. A soma de imposto, trabalho e lucro deve permitir o cálculo do preço.</div>}

    {calculation && calculation.errors.length > 0 && <div role="alert" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      {calculation.errors.map(error => <p key={error}>{error} Revise os custos e percentuais desse canal.</p>)}
      <p>O preço do site está indisponível até que todos os marketplaces possam ser comparados. Os resultados disponíveis aparecem abaixo.</p>
    </div>}

    {prices.length > 0 && <>
      <p className="text-sm text-slate-600">ROAS (Shopee, Mercado Livre e Domínio Próprio) e ROI (TikTok) são múltiplos de receita por real gasto em publicidade. Mínimo = preço ÷ sobra após material, extras, taxas, impostos e trabalho. Intermediário e bom são simulações que preservam 25% e 50% dessa sobra como lucro após anúncios. Inclua todos os custos por venda; a simulação não consulta campanhas e considera a receita atribuída igual ao preço recomendado.</p>
      <div className="grid gap-5 xl:grid-cols-2">
        {prices.map((result) => <ResultCard allOptions={kitForms} key={result.marketplaceId} result={result} kitQuantity={kitQuantity} input={Object.fromEntries(Object.entries(form).map(([key, value]) => [key, parseDecimal(value)])) as PricingInput} isLowest={result.recommendedPrice === lowestPrice} />)}
      </div>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="font-semibold text-slate-900">Comparação final</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="px-5 py-3">Canal de venda</th><th className="px-5 py-3">Preço recomendado</th><th className="px-5 py-3">Taxas de marketplace</th><th className="px-5 py-3">Lucro após reserva para anúncios</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {prices.map((result) => <tr key={result.marketplaceId} className={result.recommendedPrice === lowestPrice ? "bg-emerald-50" : ""}>
                <td className="px-5 py-4 font-medium text-slate-900">{result.marketplaceName}{result.recommendedPrice === lowestPrice && <span className="ml-2 text-xs font-semibold text-emerald-700">Menor preço</span>}</td>
                <td className="px-5 py-4 font-semibold text-slate-900">{formatCurrency(result.recommendedPrice)}</td>
                <td className="px-5 py-4 text-slate-600">{formatCurrency(result.marketplaceCost)}</td>
                <td className="px-5 py-4 text-slate-600">{formatCurrency(result.estimatedProfit)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </section>
    </>}
  </div>;
}
