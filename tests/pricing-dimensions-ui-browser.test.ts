import test from "node:test";
import assert from "node:assert/strict";
import { abrirChromeLocal, ate, chrome } from "./helpers/chrome-local";

test("lista de kits simula todos os canais em desktop e mobile", { skip: !chrome }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/pricing-calculator-browser.tsx");
  for (const width of [390, 1440]) for (const tema of ["light", "dark"]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
    await cdp.pedir("Page.navigate", { url: `${url}?tema=${tema}` });
    await ate(() => cdp.avaliar<boolean>('Boolean(document.querySelector("#kit-quantity-help"))'), "Campo de kits ausente");
    const preencher = async (value: string) => cdp.avaliar(`(() => {
      const field = document.querySelector('[aria-describedby*="kit-quantity-help"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await preencher("2, 4,6,4");
    await ate(() => cdp.avaliar<boolean>('[...document.querySelectorAll("article")].every(card => [...card.querySelectorAll("summary")].some(s => s.textContent.includes("Kit de 6 —")))'), "Simulação da lista ausente");
    assert.deepEqual(await cdp.avaliar('[...document.querySelectorAll("article")].map(card => card.querySelectorAll("details details").length)'), [3, 3, 3, 3]);
    await cdp.avaliar('[...document.querySelectorAll("summary")].filter(s => s.textContent.includes("Preço recomendado para kits")).forEach(s => s.click())');
    assert.equal(await cdp.avaliar('document.documentElement.scrollWidth <= innerWidth'), true);
    assert.equal(await cdp.avaliar('[...document.querySelectorAll("article summary")].some(s => /Kit de (3|5) —/.test(s.textContent))'), false);
    await preencher("2,1");
    await ate(() => cdp.avaliar<boolean>('Boolean(document.querySelector("#kit-quantity-error"))'), "Erro de quantidade ausente");
    await preencher("");
    await ate(() => cdp.avaliar<boolean>('!document.querySelector("#kit-quantity-error") && document.querySelector("article").querySelectorAll("details details").length === 3'), "Exemplos não restaurados");
  }
});

test("medidas preenchem metragem e atualizam custos em desktop e mobile", { skip: !chrome }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/pricing-calculator-browser.tsx");
  for (const width of [390, 1440]) for (const tema of ["light", "dark"]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
    await cdp.pedir("Page.navigate", { url: `${url}?tema=${tema}` });
    await ate(() => cdp.avaliar<boolean>('Boolean(document.querySelector("button"))'), "Calculadora ausente");
    await cdp.avaliar('[...document.querySelectorAll("summary")].find(s => s.textContent.includes("Calcular metragem")).click()');
    assert.equal(await cdp.avaliar('document.body.innerText.includes("3 peças por fileira")'), true);
    await cdp.avaliar('document.querySelector("button").click()');
    await ate(() => cdp.avaliar<boolean>('document.querySelectorAll("input")[1].value === "0,12"'), "Metragem não foi aplicada");
    assert.equal(await cdp.avaliar('document.documentElement.scrollWidth <= innerWidth'), true);
    await cdp.avaliar(`(() => {
      const field = [...document.querySelectorAll("label")].find(l => l.textContent.includes("Largura útil")).querySelector("input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "20");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await ate(() => cdp.avaliar<boolean>('Boolean(document.querySelector("p[role=alert]"))'), "Erro de corte ausente");
    assert.equal(await cdp.avaliar('document.querySelector("button") === null'), true);
    assert.equal(await cdp.avaliar('document.querySelectorAll("input")[1].value'), "0,12");
  }
});

test("falha de um canal preserva os demais e permite recuperação", { skip: !chrome }, async t => {
  const { cdp, url } = await abrirChromeLocal(t, "tests/fixtures/pricing-calculator-browser.tsx");
  for (const width of [390, 1440]) for (const tema of ["light", "dark"]) {
    await cdp.pedir("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
    await cdp.pedir("Page.navigate", { url: `${url}?tema=${tema}` });
    await ate(() => cdp.avaliar<boolean>('document.querySelectorAll("article").length === 4'), "Resultados iniciais ausentes");
    await cdp.avaliar('[...document.querySelectorAll("summary")].find(s => s.textContent.includes("Percentuais do cálculo")).click()');
    const preencher = async (value: string) => cdp.avaliar(`(() => {
      const field = [...document.querySelectorAll("fieldset")].find(f => f.querySelector("legend").textContent === "Shopee").querySelectorAll("input")[1];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await preencher("99");
    await ate(() => cdp.avaliar<boolean>('document.querySelectorAll("article").length === 2 && [...document.querySelectorAll("[role=alert]")].some(e => e.textContent.includes("Shopee"))'), "Falha parcial não preservou canais válidos");
    assert.deepEqual(await cdp.avaliar('[...document.querySelectorAll("article h2")].map(e => e.textContent)'), ["Mercado Livre Premium", "TikTok Shop"]);
    assert.equal(await cdp.avaliar('document.querySelector("tbody").rows.length'), 2);
    assert.equal(await cdp.avaliar('document.body.innerText.includes("O preço do site está indisponível")'), true);
    assert.equal(await cdp.avaliar('document.documentElement.scrollWidth <= innerWidth'), true);
    await preencher("0");
    await ate(() => cdp.avaliar<boolean>('document.querySelectorAll("article").length === 4 && !document.querySelector("[role=alert]")'), "Canal não se recuperou após correção");
  }
});
