import assert from "node:assert/strict";
import test from "node:test";
import { ZodError } from "zod";
import { diagnosticarCheckpoint } from "../src/lib/automatizacao/diagnostico-checkpoint";
import { diagnosticoFaseV2Schema } from "../src/lib/automatizacao/protocolo-v2";

test("diagnóstico preserva caminho aninhado e restrição sem valores ou mensagens privados", () => {
  const erro = new ZodError([{ code: "too_big", origin: "string", maximum: 800, inclusive: true,
    path: ["checkpoint", "plano", 2, "evidencia"], message: "SECRET_TOKEN" },
  { code: "custom", path: ["checkpoint", "SECRET_KEY"], message: "SECRET_PASSWORD" }]);
  const validacoes = diagnosticarCheckpoint(erro);
  assert.deepEqual(validacoes, [{ caminho: "checkpoint.plano.[2].evidencia", codigo: "too_big" }, { caminho: "checkpoint.*", codigo: "custom" }]);
  assert.doesNotMatch(JSON.stringify(validacoes), /SECRET|800/);
  assert.ok(diagnosticoFaseV2Schema.safeParse({ tipo: "diagnostico_fase", etapa: "RESPOSTA", motivo: "CONTRATO_INVALIDO", campos: ["checkpoint"], validacoes }).success);
});

test("diagnóstico percorre erros de união com limite e preserva resposta antiga", () => {
  const erro = new ZodError([{ code: "invalid_union", path: ["checkpoint"], message: "SECRET",
    errors: [[{ code: "custom", path: ["impulsionamento", "candidatos", 1, "saldoERP"], message: "SECRET" }]] }]);
  assert.deepEqual(diagnosticarCheckpoint(erro), [{ caminho: "checkpoint.impulsionamento.candidatos.[1].saldoERP", codigo: "custom" }]);
  const muitos = new ZodError(Array.from({ length: 100 }, (_, i) => ({ code: "custom", path: ["checkpoint", "plano", i, "id"], message: "SECRET" })));
  assert.equal(diagnosticarCheckpoint(muitos).length, 10);
  assert.ok(diagnosticoFaseV2Schema.safeParse({ tipo: "diagnostico_fase", etapa: "RESPOSTA", motivo: "CONTRATO_INVALIDO", campos: ["checkpoint"] }).success);
});
