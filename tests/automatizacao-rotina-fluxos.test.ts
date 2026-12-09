import assert from "node:assert/strict";
import { test } from "node:test";
import { fluxosRotinaV2, rotinaSchema } from "../src/lib/automatizacao/contrato";

const rotina = { nome: "Rotina", habilidadeId: "11111111-1111-4111-8111-111111111111", horarios: [{ dia: 1, hora: "08:00" }] };

test("V1 continua padrão e não recebe fluxo de etapas", () => {
  const r = rotinaSchema.parse(rotina);
  assert.equal(r.motor, "V1"); assert.equal(r.fluxo, null); assert.equal(r.ativa, false);
  assert.equal(rotinaSchema.safeParse({ ...rotina, motor: "V1", fluxo: "HABILIDADE_ETAPAS" }).success, false);
});

test("V2 sem fluxo usa habilidade em etapas independentemente do nome da rotina", () => {
  for (const nome of ["Impulsionar Produtos Gratuitamente | Shopee", "Criar ofertas relâmpago", "Responder avaliações"]) {
    const r = rotinaSchema.parse({ ...rotina, nome, motor: "V2" });
    assert.equal(r.fluxo, "HABILIDADE_ETAPAS");
  }
});

test("V2 preserva os três fluxos explícitos e rejeita fluxo nulo ou desconhecido", () => {
  for (const fluxo of fluxosRotinaV2) assert.equal(rotinaSchema.parse({ ...rotina, motor: "V2", fluxo }).fluxo, fluxo);
  assert.equal(rotinaSchema.safeParse({ ...rotina, motor: "V2", fluxo: null }).success, false);
  assert.equal(rotinaSchema.safeParse({ ...rotina, motor: "V2", fluxo: "SHOPEE_ADS" }).success, false);
});
