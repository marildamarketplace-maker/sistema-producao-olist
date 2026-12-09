import assert from "node:assert/strict";
import test from "node:test";
import { checkpointEtapasV2Schema, checkpointInicialEtapasV2, validarIntencaoEtapasV2 } from "../src/lib/automatizacao/etapas-v2";
import { fonteAtual, periodoCalendario, resolveuCandidato, restantePreparacao } from "../src/lib/automatizacao/preparacao-impulsionamento";

const agora = new Date("2027-01-01T01:00:00Z"); // Ainda dezembro em Brasília.
test("mês e ano são locais; prazo inclui esperas e nunca fica negativo", () => {
  assert.deepEqual(periodoCalendario(agora), { mes: 12, ano: 2026 });
  assert.equal(restantePreparacao({ preparacaoInicioEm: new Date(agora.getTime()-300_000), preparacaoFases: 0 }, agora), 0);
  assert.equal(restantePreparacao({ preparacaoInicioEm: null, preparacaoFases: 3 }, agora), 0);
  assert.equal(restantePreparacao({ preparacaoInicioEm: new Date(agora.getTime()-290_000), preparacaoFases: 1 }, agora), 10_000);
});
test("coleta e descarte repetido não são nova resolução; fonte antiga não autoriza ação", () => {
  const cp = checkpointInicialEtapasV2("SHOPEE_IMPULSIONAMENTO", agora);
  if (!cp.impulsionamento) throw Error("fixture");
  const candidato = { sku: "sku", estampa: "123", saldoERP: 10, ordemERP: 0, anuncioId: null, estado: "PENDENTE", motivo: null, cronometroSegundos: null, verificadoEm: null };
  const coletado = checkpointEtapasV2Schema.parse({ ...cp, impulsionamento: { ...cp.impulsionamento, candidatos: [candidato] } });
  assert.equal(resolveuCandidato(cp, coletado), false);
  const resolvido = checkpointEtapasV2Schema.parse({ ...cp, impulsionamento: { ...cp.impulsionamento, candidatos: [{ ...candidato, estado: "INELEGIVEL", motivo: "Anúncio ausente", verificadoEm: agora.toISOString() }] } });
  assert.equal(resolveuCandidato(coletado, resolvido), true);
  assert.equal(resolveuCandidato(resolvido, resolvido), false);
  assert.equal(fonteAtual(cp, agora), false);
  cp.impulsionamento.fonte.calendario = { origem: "CALENDARIO_DIVULGACAO", mes: 12, ano: 2026, atualizadoEm: agora.toISOString() };
  assert.equal(fonteAtual(cp, agora), true);
  assert.equal(fonteAtual(cp, new Date("2027-01-01T03:00:00Z")), false);
  assert.throws(() => validarIntencaoEtapasV2(cp, { fluxo: "SHOPEE_IMPULSIONAMENTO", etapaId: "x", chaveAlvo: "1" }, agora));
});
