import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Plugin } from "esbuild";
import { HistoricoExecucao, type ExecucaoHistorico } from "../src/components/automatizacao/historico-execucao";
import { abrirChromeLocal, ate, chrome } from "./helpers/chrome-local";

const item: ExecucaoHistorico = {
  id: "execucao", tipo: "EXECUTAR_PROMPT", status: "EM_EXECUCAO", previstoEm: "2026-12-09T12:00:00Z",
  rotina: { nome: "Impulsionamento" }, versao: { numero: 11 }, motor: "V2", tentativas: [{
    id: "tentativa", iniciadaEm: "2026-12-09T12:00:00Z", encerradaEm: null, status: "EM_EXECUCAO", resultado: null, avisos: [],
  }], origemId: "origem/segura", substituidaPorId: "sucessora#segura",
};

test("cartão oferece links de detalhes e vínculos com parâmetros codificados", () => {
  const html = renderToStaticMarkup(React.createElement(HistoricoExecucao, {
    item, podeIntervir: false, ocupado: false, onRetentar() {}, detalhesHref: "/automatizacao/historico/execucao",
    visualizacao: { tentativasAbertas: true, eventosAbertos: false, paginaTentativas: 0, paginaEventos: 0 },
  }));
  assert.match(html, /href="\/automatizacao\/historico\/execucao"[^>]*>Ver detalhes/);
  assert.match(html, /href="\/automatizacao\/historico\/origem%2Fsegura"/);
  assert.match(html, /href="\/automatizacao\/historico\/sucessora%23segura"/);
  assert.match(html, /<details[^>]*open=""/);
});

const dependencias: Plugin = { name: "detalhes-componente-simulado", setup(builder) {
  builder.onResolve({ filter: /^next\/link$/ }, () => ({ path: "next/link", namespace: "detalhes-teste" }));
  builder.onLoad({ filter: /.*/, namespace: "detalhes-teste" }, () => ({ loader: "jsx", resolveDir: path.resolve("."),
    contents: "export default function Link(props){return <a {...props}/>;}" }));
} };
const botao = (texto: string) => `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(texto)})`;
const resumo = (texto: string) => `[...document.querySelectorAll('summary')].find(s=>s.textContent.includes(${JSON.stringify(texto)}))`;
const controle = "window.detalhesComponenteTeste";

test("detalhes controlados renovam dados visíveis e adiam os fechados sem perder estado", { skip: !chrome, timeout: 90000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-detalhes-componente.tsx", [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  await cdp.pedir("Page.navigate", { url });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Tentativa versão 1 página 0")'), "Tentativas iniciais não apareceram");
  assert.equal(await avaliar(`${controle}.chamadas.length`), 0);
  assert.equal(await avaliar(`${resumo("Ver tentativas")}.parentElement.open`), true);
  await avaliar(`${controle}.atualizar(2)`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Tentativa versão 2 página 0")'), "Mesma tentativa não recebeu o resultado novo");
  assert.equal(await avaliar(`${controle}.chamadas.length`), 0);
  await avaliar(`${resumo("Ver eventos")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Evento versão 2 página 0")'), "Eventos não carregaram sob demanda");
  await avaliar(`${botao("Tentativas anteriores")}.click();${botao("Próximos eventos")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Tentativa versão 2 página 1") && document.body.textContent.includes("Evento versão 2 página 1")'), "Paginação não avançou");
  await avaliar(`window.detailsAnterior=${resumo("Ver tentativas")}.parentElement;${controle}.atualizar(3)`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Tentativa versão 3 página 1") && document.body.textContent.includes("Evento versão 3 página 1")'), "Atualização não renovou páginas abertas");
  assert.equal(await avaliar(`window.detailsAnterior===${resumo("Ver tentativas")}.parentElement`), true);
  assert.equal(await avaliar(`${resumo("Ver tentativas")}.parentElement.open && ${resumo("Ver eventos")}.parentElement.open`), true);
  assert.deepEqual(await avaliar(`${controle}.chamadas.filter(c=>c.versao===3)`), [
    { tipo: "eventos", pagina: 1, versao: 3 }, { tipo: "tentativas", pagina: 1, versao: 3 },
  ]);
  await avaliar(`${resumo("Ver eventos")}.click();${resumo("Ver tentativas")}.click()`);
  await ate(() => avaliar<boolean>(`!${resumo("Ver eventos")}.parentElement.open && !${resumo("Ver tentativas")}.parentElement.open`), "Seções não fecharam");
  await avaliar(`${controle}.atualizar(4)`);
  assert.equal(await avaliar(`${controle}.chamadas.filter(c=>c.versao===4).length`), 0);
  await avaliar(`${resumo("Ver eventos")}.click();${resumo("Ver tentativas")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Tentativa versão 4 página 1") && document.body.textContent.includes("Evento versão 4 página 1")'), "Seções reabertas usaram dados antigos");
  await avaliar(`${controle}.falhar=true;${controle}.atualizar(5)`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Falha simulada ao atualizar tentativas") && document.body.textContent.includes("Falha simulada ao atualizar eventos")'), "Falha parcial não foi informada");
  assert.equal(await avaliar('document.body.textContent.includes("Tentativa versão 4 página 1") && document.body.textContent.includes("Evento versão 4 página 1")'), true);
  assert.equal(await avaliar('document.body.textContent.includes("podem estar desatualizados")'), true);
  await avaliar(`${controle}.falhar=false;${botao("Atualizar eventos")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Evento versão 5 página 1")'), "Falha de eventos não permitiu nova tentativa");
  assert.deepEqual(cdp.erros, []);
});

test("resposta superada não sobrescreve a página e desmontagem descarta requisições pendentes", { skip: !chrome, timeout: 90000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-detalhes-componente.tsx", [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  await cdp.pedir("Page.navigate", { url });
  await ate(() => avaliar<boolean>(`Boolean(${controle})`), "Componente não iniciou");
  await avaliar(`${controle}.atrasar=true;${resumo("Ver eventos")}.click()`);
  await ate(() => avaliar<boolean>(`${controle}.pendentes.length===1`), "Consulta inicial não ficou pendente");
  await avaliar(`${controle}.atrasar=false;${controle}.atualizar(2)`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Evento versão 2 página 0")'), "Consulta nova não prevaleceu");
  await avaliar(`${controle}.pendentes[0]()`);
  assert.equal(await avaliar('document.body.textContent.includes("Evento versão 1 página 0")'), false);
  assert.equal(await avaliar('document.body.textContent.includes("Evento versão 2 página 0")'), true);
  await avaliar(`${controle}.atrasar=true;${controle}.atualizar(3)`);
  await ate(() => avaliar<boolean>(`${controle}.pendentes.length===2`), "Consulta para desmontagem não ficou pendente");
  await avaliar(`${controle}.desmontar();${controle}.pendentes[1]()`);
  assert.deepEqual(cdp.erros, []);
});

test("paginação para no limite aceito pela API mesmo quando existem páginas posteriores", { skip: !chrome, timeout: 90000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-detalhes-componente.tsx", [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  await cdp.pedir("Page.navigate", { url });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Tentativa versão 1 página 0")'), "Componente não iniciou");
  await avaliar(`${controle}.muitasPaginas=true;${controle}.selecionar({tentativasAbertas:true,eventosAbertos:true,paginaTentativas:1000,paginaEventos:1000})`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Tentativa versão 1 página 1000") && document.body.textContent.includes("Evento versão 1 página 1000")'), "Páginas no limite não carregaram");
  await ate(() => avaliar<boolean>(`!${botao("Tentativas mais recentes")}.disabled && !${botao("Eventos anteriores")}.disabled`), "Consultas não encerraram no limite");
  assert.equal(await avaliar(`${botao("Tentativas anteriores")}.disabled`), true);
  assert.equal(await avaliar(`${botao("Próximos eventos")}.disabled`), true);
  assert.deepEqual(await avaliar(`${controle}.chamadas`), [
    { tipo: "eventos", pagina: 1000, versao: 1 }, { tipo: "tentativas", pagina: 1000, versao: 1 },
  ]);
  await avaliar(`${botao("Tentativas anteriores")}.click();${botao("Próximos eventos")}.click()`);
  assert.equal(await avaliar(`${controle}.alteracoes.length`), 0);
  assert.equal(await avaliar(`${controle}.chamadas.length`), 2);
  assert.equal(await avaliar(`${controle}.chamadas.some(c=>c.pagina===1001)`), false);
  assert.deepEqual(cdp.erros, []);
});
