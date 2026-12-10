import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "esbuild";
import { abrirChromeLocal, ate, chrome } from "./helpers/chrome-local";

const dependencias: Plugin = { name: "automatizacao-simulada", setup(builder) {
  builder.onResolve({ filter: /^@\/components\/auth-provider$/ }, () => ({ path: path.resolve("tests/fixtures/automatizacao-v2-browser.tsx") }));
  builder.onResolve({ filter: /^@\/components\/access-guard$|^next\/(link|navigation)$/ }, (args) => ({ path: args.path, namespace: "automatizacao-teste" }));
  builder.onLoad({ filter: /.*/, namespace: "automatizacao-teste" }, (args) => ({ loader: "jsx", resolveDir: process.cwd(), contents: args.path === "next/link"
    ? 'export default function Link(props){return <a {...props}/>;}'
    : args.path.includes("access-guard") ? 'export function AccessGuard({children}){return <>{children}</>;}'
    : 'import {useSyncExternalStore} from "react"; const subscribe=(fn)=>{window.addEventListener("popstate",fn);return ()=>window.removeEventListener("popstate",fn)}; const router={replace(path){history.replaceState(null,"",path);window.dispatchEvent(new Event("popstate"))}}; export const useRouter=()=>router; export function useSearchParams(){const q=useSyncExternalStore(subscribe,()=>location.search);return new URLSearchParams(q)};' }));
} };
const botao = (texto: string) => `[...document.querySelectorAll("button")].find(b => b.textContent.trim() === ${JSON.stringify(texto)})`;
const select = (texto: string) => `[...document.querySelectorAll("label")].find(l => l.textContent.startsWith(${JSON.stringify(texto)})).querySelector("select")`;

test("rotinas V2 exigem escolha e modo do navegador exige confirmação humana", { skip: !chrome, timeout: 90000 }, async (t) => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-v2-browser.tsx", [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  async function abrir(query = "") {
    await cdp.pedir("Page.navigate", { url: `${url}?${query}` });
    await ate(() => avaliar<boolean>('Boolean(window.automatizacaoTeste && document.body.textContent.includes("Modo atual:"))'), "Rotinas não carregaram");
  }
  for (const largura of [360, 1280]) for (const tema of ["light", "dark"]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width: largura, height: 900, deviceScaleFactor: 1, mobile: largura < 768 });
    await abrir(`tema=${tema}`);
    assert.equal(await avaliar("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.equal(await avaliar("document.documentElement.classList.contains('dark')"), tema === "dark");
    assert.equal(await avaliar(`${select("Motor da rotina")}.value`), "V1");
    assert.equal(await avaliar(`${botao("Confirmar modo e liberar navegador")}.disabled`), true);
  }
  await abrir();
  await avaliar(`${select("Motor autorizado no navegador")}.value = "V2"; ${select("Motor autorizado no navegador")}.dispatchEvent(new Event("change", {bubbles:true}));`);
  assert.equal(await avaliar(`${botao("Confirmar modo e liberar navegador")}.disabled`), true);
  const checkbox = '[...document.querySelectorAll("label")].find(l=>l.textContent.includes("Conferi na VM")).querySelector("input")';
  await avaliar(`${checkbox}.focus()`);
  await cdp.pedir("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
  await cdp.pedir("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
  await ate(() => avaliar<boolean>(`!${botao("Confirmar modo e liberar navegador")}.disabled`), "Confirmação não habilitou a ação");
  await avaliar(`${botao("Confirmar modo e liberar navegador")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Disponível")'), "Modo não foi atualizado");
  assert.deepEqual(await avaliar('window.automatizacaoTeste.chamadas.find(c=>c.caminho==="recurso-browser"&&c.metodo==="PATCH").dados'), { modo: "V2", revisao: 3, confirmarSemChamadaAtiva: true });
  assert.equal(await avaliar(`${checkbox}.checked`), false);

  async function preencherNome(nome: string) {
    await avaliar(`{const i=document.querySelector('input[maxlength="120"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,${JSON.stringify(nome)});i.dispatchEvent(new Event("input",{bubbles:true}));const s=${select("Habilidade")};s.value="habilidade";s.dispatchEvent(new Event("change",{bubbles:true}));}`);
  }
  await preencherNome("Rotina preservada V1");
  await avaliar(`${botao("Salvar rotina")}.click()`);
  await ate(() => avaliar<boolean>('window.automatizacaoTeste.chamadas.some(c=>c.caminho==="rotinas"&&c.metodo==="POST")'), "Rotina V1 não foi enviada");
  assert.equal(await avaliar('window.automatizacaoTeste.chamadas.find(c=>c.caminho==="rotinas"&&c.metodo==="POST").dados.motor'), "V1");
  assert.equal(await avaliar('window.automatizacaoTeste.chamadas.find(c=>c.caminho==="rotinas"&&c.metodo==="POST").dados.fluxo'), null);
  await ate(() => avaliar<boolean>(`${botao("Salvar rotina")} && !${botao("Salvar rotina")}.disabled`), "Salvamento não terminou");
  await avaliar(`${select("Motor da rotina")}.value="V2";${select("Motor da rotina")}.dispatchEvent(new Event("change",{bubbles:true}));`);
  await preencherNome("Rotina V2 explícita");
  await avaliar(`${botao("Salvar rotina")}.click()`);
  await ate(() => avaliar<boolean>('window.automatizacaoTeste.chamadas.filter(c=>c.caminho==="rotinas"&&c.metodo==="POST").length===2'), "Rotina V2 não foi enviada");
  const v2 = await avaliar<{ motor: string; fluxo: string }>('window.automatizacaoTeste.chamadas.filter(c=>c.caminho==="rotinas"&&c.metodo==="POST")[1].dados');
  assert.equal(v2.motor, "V2"); assert.equal(v2.fluxo, "HABILIDADE_ETAPAS");
  for (const fluxo of ["SHOPEE_IMPULSIONAMENTO", "SHOPEE_OFERTA_RELAMPAGO"]) {
    await ate(() => avaliar<boolean>(`!${botao("Salvar rotina")}.disabled`), "Salvamento não terminou");
    await avaliar(`${select("Motor da rotina")}.value="V2";${select("Motor da rotina")}.dispatchEvent(new Event("change",{bubbles:true}));`);
    await avaliar(`${select("Fluxo V2")}.value=${JSON.stringify(fluxo)};${select("Fluxo V2")}.dispatchEvent(new Event("change",{bubbles:true}));`);
    await preencherNome(`Rotina ${fluxo}`);
    await avaliar(`${botao("Salvar rotina")}.click()`);
    await ate(() => avaliar<boolean>(`window.automatizacaoTeste.chamadas.some(c=>c.caminho==="rotinas"&&c.metodo==="POST"&&c.dados.fluxo===${JSON.stringify(fluxo)})`), "Fluxo explícito não foi enviado");
  }
  await abrir("ocupado");
  assert.equal(await avaliar(`${select("Motor autorizado no navegador")}.matches(":disabled")`), true);
  assert.equal(await avaliar('window.automatizacaoTeste.chamadas.some(c=>c.metodo==="PATCH")'), false);
  await abrir("semPermissao");
  assert.equal(await avaliar(`${botao("Salvar rotina")} === undefined`), true);
  assert.equal(await avaliar(`${botao("Confirmar modo e liberar navegador")} === undefined`), true);
  assert.deepEqual(cdp.erros, []);
});

test("disparo manual mostra motor e erro junto à rotina e preserva o fluxo ao editar", { skip: !chrome, timeout: 90000 }, async (t) => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-v2-browser.tsx", [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  const artigo = '[...document.querySelectorAll("article")].find(a=>a.textContent.includes("Ofertas da Shopee"))';
  for (const largura of [360, 1280]) for (const tema of ["light", "dark"]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width: largura, height: 900, deviceScaleFactor: 1, mobile: largura < 768 });
    await cdp.pedir("Page.navigate", { url: `${url}?fluxo=SHOPEE_IMPULSIONAMENTO&tema=${tema}` });
    await ate(() => avaliar<boolean>(`${botao("Testar rotina")} !== undefined`), "Rotina não carregou");
    await avaliar(`${botao("Editar")}.click()`);
    assert.equal(await avaliar(`${select("Fluxo V2")}.value`), "SHOPEE_IMPULSIONAMENTO");
    assert.equal(await avaliar(`${select("Motor da rotina")}.selectedOptions[0].text`), "V2 · Execução por etapas com retomada");
    assert.ok(await avaliar(`${select("Fluxo V2")}.getBoundingClientRect().height >= 44`));
    await avaliar(`${botao("Testar rotina")}.focus()`);
    await cdp.pedir("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await cdp.pedir("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await ate(() => avaliar<boolean>(`${artigo}.textContent.includes("Motor da execução: V2")`), "Motor não apareceu junto à rotina");
    assert.equal(await avaliar(`${artigo}.textContent.includes("execucao-manual-confirmada")`), true);
    assert.equal(await avaliar(`[...${artigo}.querySelectorAll('a[href="/automatizacao/historico?rotinaId=rotina-v2"]')].some(a=>a.textContent==="Ver execução no Histórico")`), true);
    assert.equal(await avaliar("document.documentElement.scrollWidth <= innerWidth"), true);
    await avaliar('window.automatizacaoTeste.falharTeste=true');
    await avaliar(`${botao("Testar rotina")}.click()`);
    await ate(() => avaliar<boolean>(`${artigo}.querySelector('[role="alert"]') !== null`), "Erro não apareceu junto ao botão");
    assert.equal(await avaliar(`${artigo}.querySelector('[role="alert"]').textContent.includes("execução antiga usa V1")`), true);
    assert.equal(await avaliar('window.automatizacaoTeste.chamadas.filter(c=>c.caminho.startsWith("testar-rotina")).length'), 2);
  }
  assert.deepEqual(cdp.erros, []);
});

test("troca de configuração exige duas confirmações e envia uma única nova execução", { skip: !chrome, timeout: 90000 }, async (t) => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-v2-browser.tsx", [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  const iniciar = botao("Iniciar nova execução com a configuração atual");
  const encerradas = '[...document.querySelectorAll("label")].find(l=>l.textContent.includes("chamadas da execução anterior estão encerradas")).querySelector("input")';
  const conferido = '[...document.querySelectorAll("label")].find(l=>l.textContent.includes("resultado anterior no marketplace")).querySelector("input")';
  for (const largura of [360, 1280]) for (const tema of ["light", "dark"]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width: largura, height: 900, deviceScaleFactor: 1, mobile: largura < 768 });
    await cdp.pedir("Page.navigate", { url: `${url}?fluxo=SHOPEE_IMPULSIONAMENTO&erroTeste&tema=${tema}` });
    await ate(() => avaliar<boolean>(`${botao("Testar rotina")} !== undefined`), "Rotina não carregou");
    await avaliar(`${botao("Testar rotina")}.click()`);
    await ate(() => avaliar<boolean>(`${iniciar} !== undefined`), "Ação da configuração atual não apareceu");
    assert.equal(await avaliar(`${iniciar}.disabled`), true);
    assert.equal(await avaliar(`${encerradas}.checked || ${conferido}.checked`), false);
    assert.equal(await avaliar('document.body.textContent.includes("Execução anterior: motor V1")'), true);
    assert.equal(await avaliar('document.body.textContent.includes("Configuração atual: motor V2 · Impulsionamento gratuito Shopee")'), true);
    assert.ok(await avaliar(`${iniciar}.getBoundingClientRect().height >= 44`));
    await avaliar(`${encerradas}.focus()`);
    await cdp.pedir("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
    await cdp.pedir("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
    assert.equal(await avaliar(`${encerradas}.checked`), true);
    assert.equal(await avaliar(`${iniciar}.disabled`), true);
    await avaliar(`${iniciar}.click()`);
    assert.equal(await avaliar('window.automatizacaoTeste.chamadas.filter(c=>c.caminho.includes("acao=usar_atual")).length'), 0);
    await avaliar(`${conferido}.click()`);
    assert.equal(await avaliar(`${iniciar}.disabled`), false);
    await avaliar(`${encerradas}.click()`);
    assert.equal(await avaliar(`${iniciar}.disabled`), true);
    await avaliar(`${encerradas}.click(); ${iniciar}.click()`);
    await ate(() => avaliar<boolean>('document.body.textContent.includes("execucao-nova-confirmada")'), "Nova execução não foi identificada");
    assert.deepEqual(await avaliar('window.automatizacaoTeste.chamadas.find(c=>c.caminho.includes("acao=usar_atual")).dados'), {
      execucaoAnteriorId: "11111111-1111-4111-8111-111111111111", revisaoRotina: "a".repeat(64), confirmarEncerramento: true, confirmarEstadoRemoto: true,
    });
    assert.equal(await avaliar('window.automatizacaoTeste.chamadas.filter(c=>c.caminho.startsWith("testar-rotina")).length'), 2);
    assert.equal(await avaliar('window.automatizacaoTeste.chamadas.filter(c=>c.caminho==="rotinas"&&c.metodo==="GET").length'), 1);
    assert.equal(await avaliar(`${iniciar} === undefined`), true);
    assert.equal(await avaliar('document.documentElement.scrollWidth <= innerWidth'), true);
    assert.equal(await avaliar('document.documentElement.classList.contains("dark")'), tema === "dark");
  }
  assert.deepEqual(cdp.erros, []);
});

test("nova configuração respeita revisão, permissões e recusa metadados inválidos", { skip: !chrome, timeout: 90000 }, async (t) => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-v2-browser.tsx", [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  const iniciar = botao("Iniciar nova execução com a configuração atual");
  const encerradas = '[...document.querySelectorAll("label")].find(l=>l.textContent.includes("chamadas da execução anterior estão encerradas")).querySelector("input")';
  const conferido = '[...document.querySelectorAll("label")].find(l=>l.textContent.includes("resultado anterior no marketplace")).querySelector("input")';
  async function abrir(query: string) {
    await cdp.pedir("Page.navigate", { url: `${url}?fluxo=SHOPEE_OFERTA_RELAMPAGO&erroTeste&${query}` });
    await ate(() => avaliar<boolean>(`${botao("Testar rotina")} !== undefined`), "Rotina não carregou");
    await avaliar(`${botao("Testar rotina")}.click()`);
    await ate(() => avaliar<boolean>('document.querySelector("article [role=alert]") !== null'), "Conflito não apareceu");
  }
  await abrir("");
  await avaliar(`${encerradas}.click();${conferido}.click();${botao("Editar configuração")}.click()`);
  assert.equal(await avaliar("document.activeElement === document.querySelector('input[maxlength=\"120\"]')"), true);
  assert.equal(await avaliar(`${select("Fluxo V2")}.value`), "SHOPEE_OFERTA_RELAMPAGO");
  await avaliar(`${select("Fluxo V2")}.value="SHOPEE_IMPULSIONAMENTO";${select("Fluxo V2")}.dispatchEvent(new Event("change",{bubbles:true}));${botao("Salvar rotina")}.click()`);
  await ate(() => avaliar<boolean>('document.querySelector("article").textContent.includes("Fluxo: Impulsionamento gratuito Shopee")'), "Fluxo não foi salvo");
  assert.equal(await avaliar(`${iniciar} === undefined`), true);
  await avaliar(`${botao("Testar rotina")}.click()`);
  await ate(() => avaliar<boolean>(`${iniciar} !== undefined`), "Conflito atualizado não apareceu");
  assert.equal(await avaliar(`${encerradas}.checked || ${conferido}.checked`), false);
  await avaliar(`${encerradas}.click();${conferido}.click();${iniciar}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("execucao-nova-confirmada")'), "Nova execução não foi identificada");
  assert.equal(await avaliar('window.automatizacaoTeste.chamadas.find(c=>c.caminho.includes("acao=usar_atual")).dados.revisaoRotina'), "b".repeat(64));

  await abrir("erroInicio");
  await avaliar(`${encerradas}.click();${conferido}.click();${iniciar}.click()`);
  await ate(() => avaliar<boolean>('document.querySelector("article [role=alert]")?.textContent.includes("configuração mudou") ?? false'), "Conflito de revisão não apareceu");
  assert.equal(await avaliar(`${iniciar} === undefined`), true);
  await avaliar(`${botao("Testar rotina")}.click()`);
  await ate(() => avaliar<boolean>(`${iniciar} !== undefined`), "Novo teste não recuperou o conflito");
  assert.equal(await avaliar(`${encerradas}.checked || ${conferido}.checked`), false);
  assert.equal(await avaliar(`${iniciar}.disabled`), true);

  await abrir("conflitoInvalido");
  assert.equal(await avaliar(`${iniciar} === undefined`), true);
  await abrir("configuracaoDivergente");
  assert.equal(await avaliar('document.querySelector("article").textContent.includes("Fluxo: Ofertas relâmpago Shopee")'), true);
  assert.equal(await avaliar('document.body.textContent.includes("Configuração atual: motor V2 · Impulsionamento gratuito Shopee")'), true);
  assert.equal(await avaliar('document.body.textContent.includes("Habilidade da nova execução: Impulsionar Produtos Gratuitamente | Shopee")'), true);
  await abrir("execucaoAtiva");
  assert.equal(await avaliar(`${iniciar} === undefined`), true);
  await abrir("semGerenciar");
  assert.equal(await avaliar(`${botao("Editar configuração")} === undefined`), true);
  assert.equal(await avaliar(`${iniciar} !== undefined`), true);
  await cdp.pedir("Page.navigate", { url: `${url}?semPermissao&erroTeste&fluxo=SHOPEE_IMPULSIONAMENTO` });
  await ate(() => avaliar<boolean>('document.querySelector("article") !== null'), "Rotina não carregou sem permissão");
  assert.equal(await avaliar(`${botao("Testar rotina")} === undefined`), true);
  assert.equal(await avaliar(`${iniciar} === undefined`), true);
  assert.deepEqual(cdp.erros, []);
});

test("histórico V2 preserva ações distintas e carrega eventos somente ao abrir", { skip: !chrome, timeout: 90000 }, async (t) => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-v2-browser.tsx", [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  async function abrir(query = "") {
    await cdp.pedir("Page.navigate", { url: `${url}?tela=historico&rotinaId=rotina-v2&${query}` });
    await ate(() => avaliar<boolean>('document.body.textContent.includes("8 de 20")'), "Histórico V2 não carregou");
  }
  for (const largura of [360, 1280]) for (const tema of ["light", "dark"]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width: largura, height: 900, deviceScaleFactor: 1, mobile: largura < 768 });
    await abrir(`tema=${tema}`);
    assert.equal(await avaliar("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.equal(await avaliar("document.documentElement.classList.contains('dark')"), tema === "dark");
    assert.equal(await avaliar('window.automatizacaoTeste.chamadas.some(c=>c.caminho.startsWith("eventos"))'), false);
    assert.ok(await avaliar(`${botao("Aplicar versão atual e continuar")}.getBoundingClientRect().height >= 44`));
  }
  const eventos = '[...document.querySelectorAll("summary")].find(s=>s.textContent.includes("Ver eventos"))';
  await avaliar(`${eventos}.focus()`);
  await cdp.pedir("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await cdp.pedir("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("FERRAMENTA_CONCLUIDA")'), "Eventos não carregaram ao abrir por teclado");
  assert.equal(await avaliar('document.body.textContent.includes("SECRET_TEST")'), false);
  await avaliar(`${botao("Próximos eventos")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("CHECKPOINT_SALVO")'), "Página seguinte dos eventos não carregou");
  assert.equal(await avaliar('window.automatizacaoTeste.chamadas.filter(c=>c.caminho.startsWith("eventos")).length'), 2);
  await avaliar(`${botao("Retomar execução original")}.click()`);
  await ate(() => avaliar<boolean>('window.automatizacaoTeste.chamadas.some(c=>c.metodo==="POST")'), "Retomada não foi enviada");
  assert.match(await avaliar<string>('window.automatizacaoTeste.chamadas.find(c=>c.metodo==="POST").caminho'), /acao=retomar/);
  assert.equal(await avaliar('document.body.textContent.includes("Execução original reenfileirada")'), true);
  await abrir();
  await avaliar(`${botao("Aplicar versão atual e continuar")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Continuação com a versão atual enfileirada")'), "Continuação não foi enfileirada");
  assert.match(await avaliar<string>('window.automatizacaoTeste.chamadas.find(c=>c.metodo==="POST").caminho'), /acao=aplicar_atual/);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("A origem não pode ser retomada") || document.body.textContent.includes("a origem não pode ser retomada")'), "Execução substituída não foi identificada");
  assert.equal(await avaliar(`${botao("Retomar execução original")} === undefined`), true);
  await abrir("erroEventos");
  await avaliar(`${eventos}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Falha recuperável ao consultar eventos")'), "Erro de eventos não apareceu");
  await avaliar(`window.automatizacaoTeste.falharEventos=false;${botao("Atualizar eventos")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("FERRAMENTA_CONCLUIDA")'), "Nova leitura dos eventos não recuperou");
  await abrir("semPermissao");
  assert.equal(await avaliar(`${botao("Retomar execução original")} === undefined`), true);
  assert.equal(await avaliar(`${botao("Aplicar versão atual e continuar")} === undefined`), true);
  await abrir("quarentena");
  assert.equal(await avaliar('document.body.textContent.includes("O tempo limite não comprova")'), true);
  assert.equal(await avaliar(`${botao("Retomar execução original")} === undefined`), true);
  assert.equal(await avaliar('document.querySelector(\'a[href="/automatizacao/rotinas"]\') !== null'), true);
  assert.deepEqual(cdp.erros, []);
});

test("histórico V1 consulta tentativas anteriores em páginas limitadas e recupera falhas", { skip: !chrome, timeout: 90000 }, async (t) => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-v2-browser.tsx", [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  const resumo = '[...document.querySelectorAll("summary")].find(s=>s.textContent.includes("Ver tentativas"))';
  for (const largura of [1280, 360]) for (const tema of ["light", "dark"]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width: largura, height: 900, deviceScaleFactor: 1, mobile: largura < 768 });
    await cdp.pedir("Page.navigate", { url: `${url}?tela=historico&v1&muitasTentativas&erroTentativas&tema=${tema}` });
    await ate(() => avaliar<boolean>('document.body.textContent.includes("WhatsApp (23)")'), "Total de tentativas não carregou");
    assert.equal(await avaliar('window.automatizacaoTeste.chamadas.some(c=>c.caminho.startsWith("tentativas"))'), false);
    await avaliar(`${resumo}.click()`);
    assert.equal(await avaliar('document.documentElement.scrollWidth <= innerWidth'), true);
    assert.equal(await avaliar('document.documentElement.classList.contains("dark")'), tema === "dark");
    assert.ok(await avaliar(`${botao("Tentativas anteriores")}.getBoundingClientRect().height >= 44`));
  }
  assert.equal(await avaliar('document.querySelectorAll(\'ol[aria-label="Tentativas, mais recentes primeiro"] > li\').length'), 10);
  assert.equal(await avaliar('window.automatizacaoTeste.chamadas.some(c=>c.caminho.startsWith("tentativas"))'), false);
  await avaliar(`${botao("Tentativas anteriores")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Falha recuperável ao consultar tentativas")'), "Erro de tentativas não apareceu");
  assert.equal(await avaliar('document.body.textContent.includes("Resultado histórico 23")'), true);
  await avaliar(`window.automatizacaoTeste.falharTentativas=false;${botao("Tentativas anteriores")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Página de tentativas 2")'), "Segunda página de tentativas não carregou");
  assert.equal(await avaliar('document.body.textContent.includes("Resultado histórico 13")'), true);
  assert.equal(await avaliar('document.body.textContent.includes("Resultado histórico 23")'), false);
  assert.equal(await avaliar('document.querySelectorAll(\'ol[aria-label="Tentativas, mais recentes primeiro"] > li\').length'), 10);
  await avaliar(`${botao("Tentativas anteriores")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Página de tentativas 3")'), "Terceira página de tentativas não carregou");
  assert.equal(await avaliar('document.body.textContent.includes("Resultado histórico 1")'), true);
  assert.equal(await avaliar('document.querySelectorAll(\'ol[aria-label="Tentativas, mais recentes primeiro"] > li\').length'), 3);
  assert.equal(await avaliar(`${botao("Tentativas anteriores")}.disabled`), true);
  await avaliar(`${botao("Tentativas mais recentes")}.click()`);
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Página de tentativas 2")'), "Retorno de página não carregou");
  assert.equal(await avaliar('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.equal(await avaliar('window.automatizacaoTeste.chamadas.filter(c=>c.caminho.startsWith("tentativas")).map(c=>new URL(c.caminho,"http://teste").searchParams.get("pagina")).join(",")'), "1,1,2,1");
  assert.deepEqual(cdp.erros, []);
});


test("cancelamento V2 por teclado funciona em desktop/mobile e mantém pedido sem afirmar encerramento", { skip: !chrome, timeout: 60_000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-v2-browser.tsx", [dependencias]);
  const avaliar = <T,>(codigo: string) => cdp.avaliar<T>(codigo);
  const botaoCancelar = '[...document.querySelectorAll("button")].find(b=>b.textContent==="Cancelar execução")';
  for (const width of [375, 1366]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
    await cdp.pedir("Page.navigate", { url: `${url}?tela=historico&emExecucao` });
    await ate(() => avaliar<boolean>(`!!(${botaoCancelar})`), "Cancelar não apareceu");
    await avaliar(`document.documentElement.classList.toggle("dark",${width < 768});${botaoCancelar}.focus()`);
    assert.equal(await avaliar('document.activeElement.textContent'), "Cancelar execução");
    await cdp.pedir("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await cdp.pedir("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await ate(() => avaliar<boolean>('document.body.textContent.includes("Cancelamento registrado.")'), "Pedido não foi exibido");
    assert.equal(await avaliar('[...document.querySelectorAll("button")].some(b=>b.textContent==="Cancelamento solicitado"&&b.disabled)'), true);
    assert.equal(await avaliar('window.automatizacaoTeste.chamadas.filter(c=>c.metodo==="POST"&&c.caminho.includes("acao=cancelar")).length'), 1);
    assert.equal(await avaliar('document.body.textContent.includes("Execução cancelada.")'), false);
    assert.equal(await avaliar('document.documentElement.scrollWidth<=innerWidth'), true);
  }
  await cdp.pedir("Page.navigate", { url: `${url}?tela=historico&emExecucao&semPermissao` });
  await ate(() => avaliar<boolean>('document.body.textContent.includes("Motor")'), "Histórico não carregou");
  assert.equal(await avaliar(`!!(${botaoCancelar})`), false);
});


test("ofertas por anúncio mostra períodos e resultado parcial em desktop e mobile nos dois temas", { skip: !chrome, timeout: 90000 }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/automatizacao-v2-browser.tsx", [dependencias]);
  for (const largura of [360, 1280]) for (const tema of ["light", "dark"]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width: largura, height: 900, deviceScaleFactor: 1, mobile: largura < 768 });
    await cdp.pedir("Page.navigate", { url: `${url}?tela=historico&fluxo=SHOPEE_OFERTA_ANUNCIO&tema=${tema}` });
    await ate(() => cdp.avaliar<boolean>('document.body.textContent.includes("Períodos resolvidos: 1 de 2")'), "Resumo de períodos ausente");
    assert.equal(await cdp.avaliar('document.documentElement.scrollWidth <= innerWidth'), true);
    assert.equal(await cdp.avaliar('document.body.textContent.includes("Anúncios confirmados na ocorrência: 21")'), true);
    assert.equal(await cdp.avaliar('document.body.textContent.includes("Duas leituras sem avanço")'), true);
  }
});
