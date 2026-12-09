import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "esbuild";
import { abrirChromeLocal, ate, chrome } from "./helpers/chrome-local";

const fixture = "tests/fixtures/automatizacao-execucao-detalhe-browser.tsx";
const dependencias: Plugin = { name: "detalhe-execucao-simulado", setup(builder) {
  builder.onResolve({ filter: /^@\/components\/auth-provider$/ }, () => ({ path: path.resolve(fixture) }));
  builder.onResolve({ filter: /^@\/components\/access-guard$|^next\/(link|navigation)$/ }, args => ({ path: args.path, namespace: "detalhe-teste" }));
  builder.onLoad({ filter: /.*/, namespace: "detalhe-teste" }, args => ({ loader: "jsx", resolveDir: process.cwd(), contents: args.path === "next/link"
    ? 'export default function Link(props){return <a {...props}/>;}'
    : args.path.includes("access-guard") ? 'export function AccessGuard({children}){return <>{children}</>;}'
    : 'import {useSyncExternalStore} from "react"; const subscribe=fn=>{window.addEventListener("popstate",fn);return ()=>window.removeEventListener("popstate",fn)}; const router={replace(path,opcoes){window.detalheTeste.navegacoes.push({caminho:path,opcoes});const u=new URL(path,"https://erp.test");history.replaceState(null,"",location.pathname+u.search);window.dispatchEvent(new Event("popstate"));}}; export const useRouter=()=>router; export function useSearchParams(){const q=useSyncExternalStore(subscribe,()=>location.search,()=>"");return new URLSearchParams(q)}; export const usePathname=()=>"/automatizacao/historico/11111111-1111-4111-8111-111111111111";' }));
} };
const botao = (texto: string) => `[...document.querySelectorAll("button")].find(b => b.textContent.trim() === ${JSON.stringify(texto)})`;
const secao = (texto: string) => `[...document.querySelectorAll("details")].find(d => d.querySelector("summary").textContent.includes(${JSON.stringify(texto)}))`;
const chamadas = (recurso: string) => `window.detalheTeste.chamadas.filter(c=>c.caminho.startsWith(${JSON.stringify(`${recurso}?`)}))`;

test("detalhes atualizam a mesma tentativa e os eventos abertos sem recarregar listagens", { skip: !chrome, timeout: 90_000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, fixture, [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  await cdp.pedir("Page.navigate", { url });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Resultado da tentativa 23 geração 1")'), "Detalhe não carregou");
  assert.equal(await avaliar(`${secao("tentativas")}.open`), true);
  assert.equal(await avaliar(`${chamadas("execucao")}.length`), 1);
  assert.equal(await avaliar(`${chamadas("eventos")}.length`), 0);
  await avaliar(`${secao("eventos")}.querySelector("summary").click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("EVENTO_PAGINA_0_GERACAO_1")'), "Eventos não carregaram");
  await avaliar('window.detalheTeste.geracao=2');
  await avaliar(`${botao("Atualizar")}.focus()`);
  await cdp.pedir("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await cdp.pedir("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Resultado da tentativa 23 geração 2") && document.body.textContent.includes("EVENTO_PAGINA_0_GERACAO_2")'), "Atualização não renovou tentativa e evento");
  assert.equal(await avaliar(`${secao("tentativas")}.open && ${secao("eventos")}.open`), true);
  assert.equal(await avaliar('document.body.textContent.includes("1 de 4")'), true);
  assert.equal(await avaliar('Boolean(window.injetado)'), false);
  assert.equal(await avaliar('document.querySelector("article script") === null'), true);
  assert.equal(await avaliar('document.body.textContent.includes("SECRET_TEST")'), false);
  assert.equal(await avaliar('window.detalheTeste.chamadas.every(c=>c.metodo==="GET" && /^(execucao|tentativas|eventos)\?/.test(c.caminho))'), true);
  await avaliar(`${secao("eventos")}.querySelector("summary").click()`);
  await ate(() => avaliar<boolean>(`${secao("eventos")}.open === false`), "Eventos não fecharam");
  const eventosAntes = await avaliar<number>(`${chamadas("eventos")}.length`);
  await avaliar('window.detalheTeste.geracao=3');
  await avaliar(`${botao("Atualizar")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Resultado da tentativa 23 geração 3")'), "Resumo não atualizou com eventos fechados");
  assert.equal(await avaliar(`${chamadas("eventos")}.length`), eventosAntes, "Evento fechado foi consultado sem necessidade");
  await avaliar(`${secao("eventos")}.querySelector("summary").click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("EVENTO_PAGINA_0_GERACAO_3")'), "Evento reaberto mostrou cache anterior");
  const contagem = await avaliar<number>('window.detalheTeste.chamadas.length');
  await avaliar('new Promise(resolve=>setTimeout(resolve,200))');
  assert.equal(await avaliar('window.detalheTeste.chamadas.length'), contagem, "Tela consultou novamente sem ação do operador");
  assert.deepEqual(cdp.erros, []);
});

test("URL e F5 preservam seções e páginas em mobile e desktop nos dois temas", { skip: !chrome, timeout: 90_000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, fixture, [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  for (const largura of [360, 1280]) for (const tema of ["light", "dark"]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width: largura, height: 900, deviceScaleFactor: 1, mobile: largura < 768 });
    await cdp.pedir("Page.navigate", { url: `${url}?tema=${tema}&eventos=1&paginaTentativas=1&paginaEventos=1&contexto=preservar` });
    await ate(() => avaliar<boolean>('document.body.textContent.includes("Resultado da tentativa 13 geração 1") && document.body.textContent.includes("EVENTO_PAGINA_1_GERACAO_1")'), "Acesso direto não restaurou páginas");
    assert.equal(await avaliar(`${secao("tentativas")}.open && ${secao("eventos")}.open`), true);
    assert.equal(await avaliar("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.equal(await avaliar('document.documentElement.classList.contains("dark")'), tema === "dark");
    const pastaCapturas = process.env.EXECUCAO_DETALHE_CAPTURAS;
    if (pastaCapturas && ((largura === 360 && tema === "light") || (largura === 1280 && tema === "dark"))) {
      const captura = await cdp.pedir("Page.captureScreenshot", { format: "png", captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: largura, height: largura === 360 ? 1900 : 1500, scale: 1 } });
      assert.equal(typeof captura.data, "string");
      await writeFile(path.join(pastaCapturas, `detalhe-execucao-${largura}-${tema}.png`), Buffer.from(String(captura.data), "base64"));
    }
    await avaliar('window.detalheTeste.geracao=2');
    await avaliar(`${botao("Atualizar")}.click()`);
    await ate(() => avaliar<boolean>('document.body.textContent.includes("Resultado da tentativa 13 geração 2") && document.body.textContent.includes("EVENTO_PAGINA_1_GERACAO_2")'), "Atualizar não renovou páginas visíveis");
    await avaliar(`${secao("tentativas")}.querySelector("summary").click()`);
    await ate(() => avaliar<boolean>('new URLSearchParams(location.search).get("tentativas")==="0"'), "Fechamento não foi salvo na URL");
    assert.equal(await avaliar('new URLSearchParams(location.search).get("contexto")'), "preservar");
    assert.equal(await avaliar('window.detalheTeste.navegacoes.every(n=>n.opcoes?.scroll===false)'), true);
    await avaliar('window.detalheTeste.marcadorRecarga=true');
    await cdp.pedir("Page.reload");
    await ate(() => avaliar<boolean>('Boolean(window.detalheTeste) && !window.detalheTeste.marcadorRecarga && document.body.textContent.includes("EVENTO_PAGINA_1_GERACAO_1")'), "F5 não reabriu o detalhe");
    assert.equal(await avaliar(`${secao("tentativas")}.open`), false);
    assert.equal(await avaliar(`${secao("eventos")}.open`), true);
    assert.equal(await avaliar('new URLSearchParams(location.search).get("paginaTentativas")'), "1");
    assert.equal(await avaliar('new URLSearchParams(location.search).get("paginaEventos")'), "1");
    assert.equal(await avaliar('Boolean(document.querySelector(\'a[href="/automatizacao/historico?rotinaId=22222222-2222-4222-8222-222222222222"]\'))'), true);
    assert.equal(await avaliar('Boolean(document.querySelector(\'a[href="/automatizacao/historico/33333333-3333-4333-8333-333333333333"]\'))'), true);
    assert.equal(await avaliar("document.documentElement.scrollWidth <= innerWidth"), true);
  }
  assert.deepEqual(cdp.erros, []);
});

test("falhas preservam dados anteriores e permitem nova consulta sem ações remotas", { skip: !chrome, timeout: 90_000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, fixture, [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  await cdp.pedir("Page.navigate", { url: `${url}?eventos=1` });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("EVENTO_PAGINA_0_GERACAO_1")'), "Detalhe não carregou");
  await avaliar('window.detalheTeste.falharResumo=true;window.detalheTeste.geracao=2');
  await avaliar(`${botao("Atualizar")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Execução indisponível para esta consulta.")'), "Falha de resumo não apareceu");
  assert.equal(await avaliar('document.body.textContent.includes("Resultado da tentativa 23 geração 1")'), true);
  assert.equal(await avaliar(`${secao("eventos")}.open`), true);
  await avaliar('window.detalheTeste.falharResumo=false;window.detalheTeste.falharEventos=true');
  await avaliar(`${botao("Atualizar")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Falha recuperável nos eventos.")'), "Falha de evento não apareceu");
  assert.equal(await avaliar('document.body.textContent.includes("EVENTO_PAGINA_0_GERACAO_1")'), true);
  assert.equal(await avaliar('document.body.textContent.includes("Resultado da tentativa 23 geração 2")'), true);
  await avaliar('window.detalheTeste.falharEventos=false');
  await avaliar(`${botao("Atualizar eventos")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("EVENTO_PAGINA_0_GERACAO_2")'), "Evento não recuperou");
  assert.equal(await avaliar('window.detalheTeste.chamadas.every(c=>c.metodo==="GET")'), true);
  await cdp.pedir("Page.navigate", { url: `${url}?erroResumo` });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Execução indisponível para esta consulta.")'), "Falha inicial não apareceu");
  assert.equal(await avaliar('document.querySelector("article") === null'), true);
  await avaliar('window.detalheTeste.falharResumo=false');
  await avaliar(`${botao("Atualizar")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Resultado da tentativa 23 geração 1")'), "Falha inicial não permitiu nova tentativa");
  assert.deepEqual(cdp.erros, []);
});

test("V1 preserva permissões e vínculos sem consultar eventos ou disparar ações ao recarregar", { skip: !chrome, timeout: 90_000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, fixture, [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  await cdp.pedir("Page.navigate", { url: `${url}?v1&semIntervir&status=FALHA_FINAL&eventos=1` });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Resultado da tentativa 23 geração 1")'), "V1 não carregou");
  assert.equal(await avaliar(`${secao("eventos")} === undefined`), true);
  assert.equal(await avaliar(`${chamadas("eventos")}.length`), 0);
  assert.equal(await avaliar(`${botao("Retomar execução original")} === undefined`), true);
  assert.equal(await avaliar(`${botao("Aplicar versão atual e continuar")} === undefined`), true);
  assert.equal(await avaliar('document.body.textContent.includes("Reenviar aviso")'), false);
  await cdp.pedir("Page.navigate", { url: `${url}?v1&semIntervir&status=FALHA_FINAL&sucessora&eventos=1` });
  await ate(() => avaliar<boolean>('Boolean(document.querySelector(\'a[href="/automatizacao/historico/44444444-4444-4444-8444-444444444444"]\'))'), "Vínculo da sucessora não carregou");
  assert.equal(await avaliar('Boolean(document.querySelector(\'a[href="/automatizacao/historico/44444444-4444-4444-8444-444444444444"]\'))'), true);
  await avaliar('window.detalheTeste.marcadorRecarga=true');
  await cdp.pedir("Page.reload");
  await ate(() => avaliar<boolean>('Boolean(window.detalheTeste) && !window.detalheTeste.marcadorRecarga && document.body.textContent.includes("Resultado da tentativa 23 geração 1")'), "F5 da V1 não carregou");
  assert.equal(await avaliar('window.detalheTeste.chamadas.every(c=>c.metodo==="GET")'), true);
  assert.deepEqual(cdp.erros, []);
});

test("troca de identidade limpa os detalhes anteriores mesmo com evento pendente", { skip: !chrome, timeout: 90_000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, fixture, [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  await cdp.pedir("Page.navigate", { url });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Resultado da tentativa 23 geração 1")'), "Detalhe não carregou");
  await avaliar('window.detalheTeste.atrasarEventosPagina=0');
  await avaliar(`${secao("eventos")}.querySelector("summary").click()`);
  await ate(() => avaliar<boolean>('window.detalheTeste.pendentes.length===1'), "Evento pendente não iniciou");
  await avaliar('window.detalheTeste.trocarIdentidade()');
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Execução indisponível para esta consulta.")'), "Nova identidade não consultou seu escopo");
  assert.equal(await avaliar('document.querySelector("article") === null'), true);
  assert.equal(await avaliar('document.body.textContent.includes("Resultado da tentativa")'), false);
  await avaliar('window.detalheTeste.liberar()');
  await avaliar('new Promise(resolve=>setTimeout(resolve,100))');
  assert.equal(await avaliar('document.body.textContent.includes("EVENTO_PAGINA")'), false);
  assert.equal(await avaliar(`${chamadas("execucao")}.length`), 2);
  assert.deepEqual(cdp.erros, []);
});

test("retomada ignora duploclique e a resposta antiga não atualiza outra execução", { skip: !chrome, timeout: 90_000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, fixture, [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  await cdp.pedir("Page.navigate", { url: `${url}?status=FALHA_FINAL` });
  await ate(() => avaliar<boolean>(`${botao("Retomar execução original")} !== undefined`), "Retomada não apareceu");
  await avaliar('window.detalheTeste.atrasarPost=true');
  await avaliar(`{const b=${botao("Retomar execução original")};b.click();b.click();}`);
  await ate(() => avaliar<boolean>('window.detalheTeste.pendentes.length===1'), "Retomada não iniciou");
  assert.equal(await avaliar('window.detalheTeste.chamadas.filter(c=>c.metodo==="POST").length'), 1);
  await avaliar('window.detalheTeste.trocarExecucao("55555555-5555-4555-8555-555555555555")');
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Execução: 55555555-5555-4555-8555-555555555555") && document.body.textContent.includes("Resultado da tentativa")'), "Outra execução não carregou");
  await avaliar('window.detalheTeste.liberar()');
  await avaliar('new Promise(resolve=>setTimeout(resolve,100))');
  assert.equal(await avaliar(`${chamadas("execucao")}.filter(c=>c.caminho.includes("11111111-1111-4111-8111-111111111111")).length`), 1);
  assert.equal(await avaliar('document.body.textContent.includes("Execução original reenfileirada")'), false);
  assert.equal(await avaliar('window.detalheTeste.chamadas.filter(c=>c.metodo==="POST").length'), 1);
  assert.deepEqual(cdp.erros, []);
});

test("resposta antiga de eventos não substitui a página mais recente da URL", { skip: !chrome, timeout: 90_000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, fixture, [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  await cdp.pedir("Page.navigate", { url });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Resultado da tentativa 23 geração 1")'), "Detalhe não carregou");
  await avaliar('window.detalheTeste.atrasarEventosPagina=0');
  await avaliar(`${secao("eventos")}.querySelector("summary").click()`);
  await ate(() => avaliar<boolean>('window.detalheTeste.pendentes.length===1'), "Consulta atrasada não iniciou");
  await avaliar('window.detalheTeste.geracao=2;const u=new URL(location.href);u.searchParams.set("paginaEventos","1");history.replaceState(null,"",u.href);dispatchEvent(new Event("popstate"))');
  await ate(() => avaliar<boolean>('document.body.textContent.includes("EVENTO_PAGINA_1_GERACAO_2")'), "Página nova aguardou indevidamente a antiga");
  await avaliar('window.detalheTeste.liberar()');
  await avaliar('new Promise(resolve=>setTimeout(resolve,100))');
  assert.equal(await avaliar('document.body.textContent.includes("EVENTO_PAGINA_1_GERACAO_2")'), true);
  assert.equal(await avaliar('document.body.textContent.includes("EVENTO_PAGINA_0_GERACAO_1")'), false);
  assert.equal(await avaliar('document.body.textContent.includes("Página de eventos 2")'), true);
  assert.deepEqual(cdp.erros, []);
});
