import assert from "node:assert/strict";
import test from "node:test";
import { enderecoDetalhesExecucao, lerVisualizacaoExecucao, serializarVisualizacaoExecucao } from "../src/lib/automatizacao/historico-navegacao";

test("visualização da execução restaura seções e páginas sem depender da listagem", () => {
  assert.deepEqual(lerVisualizacaoExecucao(new URLSearchParams()), {
    tentativasAbertas: true, eventosAbertos: false, paginaTentativas: 0, paginaEventos: 0,
  });
  const visualizacao = { tentativasAbertas: false, eventosAbertos: true, paginaTentativas: 2, paginaEventos: 1 };
  const query = serializarVisualizacaoExecucao("rotinaId=rotina&tema=dark", visualizacao);
  assert.equal(new URLSearchParams(query).get("rotinaId"), "rotina");
  assert.equal(new URLSearchParams(query).get("tema"), "dark");
  assert.deepEqual(lerVisualizacaoExecucao(new URLSearchParams(query)), visualizacao);
});

test("paginação na URL respeita os limites dos endpoints e não aceita coerções ambíguas", () => {
  for (const valor of ["-1", "1.5", "1e2", "Infinity", "1001", "0x10", "", "abc"]) {
    const v = lerVisualizacaoExecucao(new URLSearchParams({ paginaTentativas: valor, paginaEventos: valor }));
    assert.equal(v.paginaTentativas, 0);
    assert.equal(v.paginaEventos, 0);
  }
  assert.equal(lerVisualizacaoExecucao(new URLSearchParams("paginaTentativas=1000")).paginaTentativas, 1000);
  const query = serializarVisualizacaoExecucao("paginaTentativas=2&paginaEventos=1", {
    tentativasAbertas: true, eventosAbertos: false, paginaTentativas: -1, paginaEventos: Infinity,
  });
  assert.equal(new URLSearchParams(query).has("paginaTentativas"), false);
  assert.equal(new URLSearchParams(query).has("paginaEventos"), false);
  assert.equal(enderecoDetalhesExecucao("execucao/inesperada?x=1"), "/automatizacao/historico/execucao%2Finesperada%3Fx%3D1");
});
