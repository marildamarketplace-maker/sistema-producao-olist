import test from 'node:test';
import assert from 'node:assert/strict';
import { calcularSku,quantidadeKit } from '../src/lib/precificacao/calculo';
import { parametrosIniciais,parametrosSchema,criarPrecosSchema } from '../src/lib/precificacao/contrato';
import { calculateKitPrices } from '../src/lib/kitPricing';
import { CABECALHO_PRECOS,linhaPrecos } from '../src/lib/precificacao/resultado';
import { filtroSelecao } from '../src/lib/precificacao/filtros';

test('kit integral e misto usa unidade média sem duplicar custo, extras e frete',()=>{
 const p=structuredClone(parametrosIniciais);p.extraCosts=3;p.channels.shopee.shipping=8;
 const r=calcularSku('KIT6-MIX',16.99,3,[2,4],p);
 const expected=calculateKitPrices({taxesPercentage:p.taxesPercentage,laborPercentage:p.laborPercentage,profitPercentage:p.profitPercentage,extraCosts:p.extraCosts,pricePerMeter:16.99,metersUsed:0.5},'shopee',p.channels.shopee,[6])[0];
 assert.equal(r.quantidade,6);assert.equal(r.origem,'cadastro');assert.equal(r.custo,50.97);
 assert.equal(r.prices.shopee,expected.recommendedPrice);assert.equal(r.detalhes.shopee?.totalCost,61.97);
 assert.equal(r.prices.dominioProprio,Math.min(r.prices.shopee!,r.prices.mercadoLivre!,r.prices.tiktokShop!));
 assert.equal(r.detalhes.dominioProprio?.estimatedProfit,r.prices.dominioProprio!-r.custo-3-r.detalhes.dominioProprio!.taxes-r.detalhes.dominioProprio!.labor);
});
test('cadastro tem precedência; prefixo só supre ausência; erros não viram unidade',()=>{
 assert.deepEqual(quantidadeKit('KIT6-A',[2,2]),{quantidade:4,origem:'cadastro'});
 assert.equal(quantidadeKit('KIT6-A',[]).quantidade,6);
 assert.equal(quantidadeKit('KIT1-A',[]).quantidade,1);
 assert.equal(quantidadeKit('A',[]).quantidade,1);
 for(const [sku,composicao] of [['KIT-A',[]],['KIT0-A',[]],['KIT2X',[]],['KIT6-A',[0]],['A',[Number.MAX_SAFE_INTEGER,1]]] as Array<[string,number[]]>)assert.throws(()=>quantidadeKit(sku,composicao));
 const r=calcularSku('KIT6-A',10,2,[2],parametrosIniciais);assert.match(r.aviso,/difere/);
});
test('parâmetros válidos, canais inviáveis e dados inválidos',()=>{
 assert.equal(parametrosSchema.safeParse(parametrosIniciais).success,true);
 assert.equal(parametrosSchema.safeParse({...parametrosIniciais,profitPercentage:99}).success,false);
 for(const v of [0,-1,NaN,Infinity])assert.throws(()=>calcularSku('A',v,1,[],parametrosIniciais));
 assert.throws(()=>calcularSku('A',null,null,[],parametrosIniciais),/vínculo/);
 assert.equal(criarPrecosSchema.safeParse({chave:crypto.randomUUID(),parametros:parametrosIniciais,selecao:{modo:'ids',ids:[]}}).success,false);
});
test('opções por canal influenciam o menor preço do site nos kits manuais',()=>{
 const p=structuredClone(parametrosIniciais);p.channels.tiktokShop.shipping=100;
 const input={taxesPercentage:p.taxesPercentage,laborPercentage:p.laborPercentage,profitPercentage:p.profitPercentage,extraCosts:p.extraCosts,pricePerMeter:10,metersUsed:1};
 const site=calculateKitPrices(input,'dominioProprio',p.channels.shopee,[2,4],p.channels);
 const channels=(['shopee','mercadoLivre','tiktokShop'] as const).map(id=>calculateKitPrices(input,id,p.channels[id],[2,4]));
 for(const [i,r] of site.entries())assert.equal(r.recommendedPrice,Math.min(...channels.map(c=>c[i].recommendedPrice)));
});
test('filtros SQL parametrizados, nunca interpolam SKU como código',()=>{
 const sku="x%' OR true --";
 const sql=filtroSelecao('00000000-0000-0000-0000-000000000001',{modo:'filtro',filtros:{sku,status:'ativos',estoque:'sem-meta',idOlist:'com',produtoFornecido:'com'}});
 assert.ok(!sql.text.includes(sku));assert.ok(sql.values.includes('%'+sku+'%'));assert.match(sql.text,/aplicativo_id/);assert.match(sql.text,/EXISTS/);
});
test('CSV preserva pendências, separadores, aspas e neutraliza fórmulas',()=>{
 const row=linhaPrecos({produtoId:'a',sku:'=HYPERLINK("x");a',idOlist:null,resultado:null,motivo:'Sem vínculo\nRevise'});
 assert.match(CABECALHO_PRECOS,/Site próprio/);assert.ok(row.startsWith('"\'=HYPERLINK(""x"");a";'));assert.match(row,/PENDENTE/);assert.match(row,/Sem vínculo\nRevise/);
});

test('canal inviável não produz mínimo incompleto para o site',()=>{
 const p=structuredClone(parametrosIniciais);p.channels.shopee.advertisingPercentage=99;
 const r=calcularSku('A',10,1,[],p);
 assert.equal(r.prices.shopee,undefined);assert.ok(r.prices.mercadoLivre);assert.ok(r.prices.tiktokShop);
 assert.equal(r.prices.dominioProprio,undefined);assert.match(r.motivo,/Shopee/);
});

test('cron rejeita chamada sem credencial antes de carregar repositório',async()=>{
 const {GET}=await import('../src/app/api/cron/processar-precificacao/route');
 const r=await GET(new Request('http://localhost/api/cron/processar-precificacao'));
 assert.equal(r.status,401);
});

test('exportação calcula frete do Mercado Livre pela metragem total do SKU',()=>{
 const p=structuredClone(parametrosIniciais);
 p.extraCosts=3;
 // Valor fixo antigo não deve somar nem substituir o frete automático.
 p.channels.mercadoLivre.shipping=99;
 for(const [sku,consumo,composicao,frete] of [
  ['LENCO',0.35,[],5],['FORRO',1.8,[],10.8],['FORRO',3,[],15],
  ['KIT5-FORRINHO',0.75,[5],5],['KIT10-FORRINHO',1.5,[10],9],['KIT20-FORRINHO',3,[20],15],
 ] as Array<[string,number,number[],number]>){
  const r=calcularSku(sku,10,consumo,composicao,p);
  assert.equal(r.motivo,'');
  assert.ok(Math.abs(r.detalhes.mercadoLivre!.totalCost-(10*consumo+3+frete))<1e-8);
  assert.equal(r.prices.dominioProprio,Math.min(r.prices.shopee!,r.prices.mercadoLivre!,r.prices.tiktokShop!));
  const csv=linhaPrecos({produtoId:'a',sku,idOlist:null,resultado:r,motivo:null});
  assert.equal(csv.split(';')[8].replaceAll('"',''),r.prices.mercadoLivre!.toFixed(2).replace('.',','));
 }
});

test('extras por metro somam ao fixo pelo consumo total, sem duplicar nos kits',()=>{
 for(const [sku,consumo,composicao] of [
  ['LENCO',0.35,[]],['FORRO',1.8,[]],['KIT6-MIX',3,[2,4]],['KIT6-MIX',3,[]],
 ] as Array<[string,number,number[]]>){
  const p=structuredClone(parametrosIniciais);p.extraCosts=3;p.extraCostsPerMeter=2;
  const r=calcularSku(sku,10,consumo,composicao,p);
  const equivalente=calcularSku(sku,10,consumo,composicao,{...p,extraCosts:3+2*consumo,extraCostsPerMeter:0});
  assert.deepEqual(r,equivalente);
  assert.equal(r.custo,10*consumo);
  for(const canal of ['shopee','mercadoLivre','tiktokShop','dominioProprio'] as const){
   assert.equal(r.detalhes[canal]!.extraCosts,3+2*consumo);
   assert.ok(Math.abs(r.detalhes[canal]!.totalCost-(10*consumo+3+2*consumo+r.detalhes[canal]!.shipping))<1e-8);
  }
 }
});

test('extras por metro validam limites e preservam parâmetros antigos',()=>{
 const {extraCostsPerMeter,...antigos}=parametrosIniciais;
 assert.equal(extraCostsPerMeter,0);
 const parsed=parametrosSchema.parse(antigos);
 assert.equal(parsed.extraCostsPerMeter,0);
 assert.deepEqual(calcularSku('A',10,1,[],parsed),calcularSku('A',10,1,[],parametrosIniciais));
 for(const valor of [-1,NaN,Infinity,1_000_001,'2',null]){
  assert.equal(parametrosSchema.safeParse({...parametrosIniciais,extraCostsPerMeter:valor}).success,false);
 }
 assert.equal(parametrosSchema.safeParse({...parametrosIniciais,extraCostsPerMeter:1_000_000}).success,true);
});
