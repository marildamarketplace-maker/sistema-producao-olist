import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { alvoOferta, inicialOfertas, normalizarOfertas } from "../src/lib/automatizacao/ofertas-anuncio-v2";
import { trabalhoOfertaAnuncioSchema } from "../src/lib/automatizacao/protocolo-fluxos-v2";
import { consumirOfertaAnuncio, promptOfertaAnuncio } from "../src/lib/automatizacao/worker-ofertas-anuncio";
import type { OperacaoConsumidorV2 } from "../src/lib/automatizacao/protocolo-fluxos-v2";

async function trabalho() {
  const agora = new Date(), cp=inicialOfertas(agora);
  cp.descoberta.concluida=true;
  cp.periodos.push({chave:"a".repeat(32),inicio:new Date(agora.getTime()+3600000).toISOString(),fim:new Date(agora.getTime()+7200000).toISOString(),capacidade:20,ofertaId:null,origem:"VAGA",anunciosExistentes:[],estado:"PENDENTE",motivo:null,confirmados:0});
  const checkpoint=normalizarOfertas(cp,agora);
  return trabalhoOfertaAnuncioSchema.parse({execucaoId:randomUUID(),reserva:randomUUID(),revisao:0,fluxo:cp.fluxo,checkpoint,alvoOferta:alvoOferta(checkpoint),timeoutMs:300000,markdown:await readFile("docs/habilidades/ofertas-shopee-v2.md","utf8"),versoes:{tarefaId:randomUUID(),tarefaNumero:17,compartilhadaId:null,hashPrompt:"a".repeat(64),workerBuild:"teste",cli:"teste"}});
}
test("preparação recebe dados ERP sem interação visual e mantém instrução customizada",async()=>{
  const w=await trabalho(),fonte={pagina:1,posicao:0,temMais:false,consultadoEm:new Date().toISOString(),produtos:[{sku:"SKU-1",titulo:"Produto",saldoERP:2,ordemERP:0,anuncioId:"123"}]};
  const prompt=promptOfertaAnuncio(w,fonte);
  assert.match(prompt,/Não abra nem pesquise o ERP/); assert.match(prompt,/SKU-1/); assert.match(prompt,/19|uma única abordagem corrigida/);
  const completo=promptOfertaAnuncio({...w,markdown:w.markdown+"\n"},fonte);
  assert.ok(prompt.length<completo.length*0.7, "prompt padrão deve evitar a repetição integral da habilidade");
  assert.match(promptOfertaAnuncio({...w,markdown:"REGRA COMERCIAL PERSONALIZADA"},fonte),/REGRA COMERCIAL PERSONALIZADA/);
});
test("fonte indisponível encerra sem lançar CLI nem repetir consulta",async()=>{
  const w=await trabalho(),ops:OperacaoConsumidorV2[]=[];
  await consumirOfertaAnuncio({trabalho:w,signal:new AbortController().signal,executar:async()=>{throw new Error("CLI não deveria iniciar");},api:async op=>{
    ops.push(op);if(op.acao==="fonte_oferta")throw new Error("indisponível");return{ok:true,revisao:0,status:"FALHA_FINAL"};
  }});
  assert.equal(ops.filter(o=>o.acao==="fonte_oferta").length,1);
  assert.ok(ops.some(o=>o.acao==="eventos"&&o.eventos.some(e=>e.tipo==="processo_nao_iniciado")));
  assert.ok(ops.some(o=>o.acao==="finalizar"&&o.desfecho==="FALHA_FINAL"&&o.encerramentoComprovado));
});
