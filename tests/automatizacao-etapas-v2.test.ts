import assert from "node:assert/strict";
import test from "node:test";
import {
  alterouEstadoRemotoEtapasV2, checkpointEtapasV2Schema, checkpointInicialEtapasV2, etapaPendenteV2, faseAtualEtapasV2,
  faseMutanteEtapasV2, hashProgressoEtapasV2, intencaoEtapaV2Schema, jsonSchemaRespostaEtapasV2, reconciliarEtapasV2,
  respostaEtapasV2Schema, resumoEtapasV2, tamanhoPersistenciaEtapasV2, validarConclusaoEtapasV2,
  validarIntencaoEtapasV2, validarTransicaoEtapasV2, type CheckpointEtapasV2, type EtapaPlanoV2, type RespostaEtapasV2,
} from "../src/lib/automatizacao/etapas-v2";
import { checkpointV2Schema, LIMITES_V2 } from "../src/lib/automatizacao/protocolo-v2";
import { tamanhoCheckpointJsonbV2 } from "../src/lib/automatizacao/tamanho-checkpoint-v2";
import { checkpointTesteV2 } from "./helpers/automatizacao-v2";
import { proximaConferenciaFinal } from "../src/lib/automatizacao/etapas-v2";
import { fluxosSuportadosV2 } from "../src/lib/automatizacao/protocolo-fluxos-v2";

const agora = new Date("2026-12-08T12:00:00Z"), iso = agora.toISOString();
const antiga = new Date(agora.getTime() - 600_000).toISOString();

test("conferência final acumula um anúncio por fase e não exige reler o primeiro após cinco minutos", () => {
  const cp = boost();
  cp.fase = "VERIFICAR"; cp.impulsionamento.limite = 2;
  cp.plano = ["12345", "67890"].map((id, i) => ({ ...etapa(`mutacao-${i}`, id), estado: "CONFIRMADA", evidencia: "Cronômetro observado", confirmadoEm: iso }));
  cp.impulsionamento.candidatos = ["12345", "67890"].map((anuncioId, i) => ({ sku: `sku-${i}`, estampa: `${100+i}`, saldoERP: 10-i, ordemERP: i,
    anuncioId, estado: "CONFIRMADO", motivo: null, verificadoEm: iso, cronometroSegundos: 14_000 }));
  cp.impulsionamento.verificacaoFinal = { iniciadaEm: iso, anuncios: [] };
  const primeira = structuredClone(cp), t1 = new Date(agora.getTime()+60_000);
  primeira.impulsionamento.verificacaoFinal!.anuncios.push({ anuncioId: "12345", verificadoEm: t1.toISOString(), cronometroSegundos: 13_900 });
  primeira.ultimaVerificacaoEm = t1.toISOString();
  validarTransicaoEtapasV2(cp, primeira, t1);
  assert.notEqual(hashProgressoEtapasV2(cp), hashProgressoEtapasV2(primeira));
  assert.equal(proximaConferenciaFinal(primeira)?.anuncioId, "67890");
  assert.throws(() => validarConclusaoEtapasV2(resposta(primeira), t1));
  const ultima = structuredClone(primeira), t2 = new Date(agora.getTime()+720_000);
  ultima.impulsionamento.verificacaoFinal!.anuncios.push({ anuncioId: "67890", verificadoEm: t2.toISOString(), cronometroSegundos: 13_000 });
  ultima.ultimaVerificacaoEm = t2.toISOString();
  validarTransicaoEtapasV2(primeira, ultima, t2);
  validarConclusaoEtapasV2(resposta(ultima), t2);
  assert.deepEqual(ultima.impulsionamento.candidatos, cp.impulsionamento.candidatos);
  assert.throws(() => validarTransicaoEtapasV2(cp, ultima, t2), /um anúncio/);
  const repetida = structuredClone(ultima);
  repetida.impulsionamento.verificacaoFinal!.anuncios[0].verificadoEm = t2.toISOString();
  assert.throws(() => validarTransicaoEtapasV2(ultima, repetida, t2), /preservar leituras/);
  assert.throws(() => validarConclusaoEtapasV2(resposta(ultima), new Date(agora.getTime()+1_300_000)));
  assert.deepEqual(fluxosSuportadosV2(["impulsionamento-shopee.etapas.v2"]), []);
});
function etapa(id = "etapa-1", alvo = "12345"): EtapaPlanoV2 {
  return { id, alvo, descricao: "Executar somente a ação autorizada neste alvo", tipo: "MUTACAO", obrigatoria: true,
    estado: "PENDENTE", motivo: null, evidencia: null, confirmadoEm: null };
}
function preparado(): CheckpointEtapasV2 {
  return checkpointEtapasV2Schema.parse({ ...checkpointInicialEtapasV2("HABILIDADE_ETAPAS", agora), fase: "EXECUTAR", objetivo: "Executar a habilidade autorizada",
    criteriosConclusao: ["Ação salva e reaberta no destino"], plano: [etapa()], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: iso });
}
function boost() {
  const cp = checkpointInicialEtapasV2("SHOPEE_IMPULSIONAMENTO", agora);
  assert.equal(cp.fluxo, "SHOPEE_IMPULSIONAMENTO");
  if (cp.fluxo !== "SHOPEE_IMPULSIONAMENTO") throw new Error("Fixture incorreta");
  cp.objetivo = "Impulsionar até quatro anúncios gratuitos"; cp.criteriosConclusao = ["Cronômetro visível após reabrir Mais"];
  cp.reconciliacaoObrigatoria = false; cp.ultimaVerificacaoEm = iso; cp.fase = "EXECUTAR";
  cp.impulsionamento.fonte.calendario = { origem: "CALENDARIO_DIVULGACAO", mes: 12, ano: 2026, atualizadoEm: iso };
  cp.plano = [etapa()];
  cp.impulsionamento.candidatos = [{ sku: "6629-F", estampa: "6629", saldoERP: 30, ordemERP: 0, anuncioId: "12345",
    estado: "PENDENTE", motivo: null, cronometroSegundos: null, verificadoEm: null }];
  return cp;
}
function resposta(cp: CheckpointEtapasV2, desfecho: RespostaEtapasV2["desfecho"] = "SUCESSO"): RespostaEtapasV2 {
  return { desfecho, checkpoint: cp, resultado: "Resultado verificado no destino", resumoWhatsapp: "✅ Execução verificada", evidencia: null, formularioSalvo: true };
}
function confirmar(cp: CheckpointEtapasV2): CheckpointEtapasV2 {
  const c = structuredClone(cp); c.fase = "VERIFICAR";
  c.plano[0] = { ...c.plano[0], estado: "CONFIRMADA", confirmadoEm: iso, evidencia: "Ação reaberta e salva" };
  return checkpointEtapasV2Schema.parse(c);
}

test("checkpoint de etapas é aditivo e não altera o contrato de ofertas legado", () => {
  const cp = checkpointInicialEtapasV2("HABILIDADE_ETAPAS", agora);
  assert.equal(cp.versao, 2); assert.equal(cp.fase, "PREPARAR"); assert.equal(cp.impulsionamento, null);
  assert.deepEqual(cp.plano, []); assert.equal(cp.reconciliacaoObrigatoria, true);
  assert.equal(checkpointV2Schema.safeParse(cp).success, false);
  assert.equal(checkpointEtapasV2Schema.safeParse(checkpointTesteV2()).success, false);
  assert.equal(checkpointV2Schema.safeParse(checkpointTesteV2()).success, true);
  assert.equal(checkpointEtapasV2Schema.safeParse({ ...cp, propriedadeSemContrato: "x" }).success, false);
});

test("etapa atual depende de reconciliação e intenção permanece ancorada ao alvo", () => {
  const cp = preparado();
  assert.equal(faseAtualEtapasV2(cp), "EXECUTAR"); assert.equal(faseMutanteEtapasV2(cp), true); assert.equal(etapaPendenteV2(cp)?.id, "etapa-1");
  const recurso = { fluxo: cp.fluxo, etapaId: "etapa-1", chaveAlvo: "12345" };
  validarIntencaoEtapasV2(cp, recurso, agora);
  for (const alterado of [{ ...recurso, etapaId: "outra" }, { ...recurso, chaveAlvo: "67890" }]) assert.throws(() => validarIntencaoEtapasV2(cp, alterado, agora));
  assert.throws(() => validarIntencaoEtapasV2({ ...cp, ultimaVerificacaoEm: antiga }, recurso, agora), /atual/);
  const intencao = intencaoEtapaV2Schema.parse({ idOperacao: "11111111-1111-4111-8111-111111111111", tipo: "EXECUTAR_ETAPA", recurso });
  const reconciliado = reconciliarEtapasV2(cp, intencao);
  assert.equal(faseAtualEtapasV2(reconciliado), "PREPARAR"); assert.equal(faseMutanteEtapasV2(reconciliado), false);
  assert.deepEqual(reconciliado.plano, cp.plano); assert.deepEqual(reconciliado.ultimaOperacaoIncerta, intencao);
  assert.throws(() => validarIntencaoEtapasV2(reconciliado, recurso, agora));
});

test("execução confirma uma etapa por chamada; objetivo, alvo e histórico não podem mudar", () => {
  const cp = preparado(); cp.plano.push(etapa("etapa-2", "67890"));
  const primeira = structuredClone(cp);
  primeira.plano[0] = { ...primeira.plano[0], estado: "CONFIRMADA", confirmadoEm: iso, evidencia: "Conferido no destino" };
  validarTransicaoEtapasV2(cp, primeira, agora);
  const duas = structuredClone(primeira); duas.plano[1] = { ...duas.plano[1], estado: "CONFIRMADA", confirmadoEm: iso, evidencia: "Outra ação" };
  assert.throws(() => validarTransicaoEtapasV2(cp, duas, agora), /uma etapa/);
  for (const mudanca of [
    { ...primeira, objetivo: "Outro objetivo" },
    { ...primeira, criteriosConclusao: ["Outro critério"] },
    { ...primeira, plano: [primeira.plano[1], primeira.plano[0]] },
    { ...primeira, plano: [{ ...primeira.plano[0], alvo: "outro" }, primeira.plano[1]] },
    { ...primeira, plano: [{ ...primeira.plano[0], obrigatoria: false }, primeira.plano[1]] },
  ]) assert.throws(() => validarTransicaoEtapasV2(primeira, mudanca, agora));
  const regressao = structuredClone(primeira); regressao.plano[0] = etapa();
  assert.throws(() => validarTransicaoEtapasV2(primeira, regressao, agora), /histórica/);
});

test("planejamento é incremental em PREPARAR e progresso não avança só com timestamp", () => {
  const inicial = checkpointInicialEtapasV2("HABILIDADE_ETAPAS", agora);
  const cp = preparado(); validarTransicaoEtapasV2(inicial, cp, agora);
  const futuro = { ...cp, ultimaVerificacaoEm: new Date(agora.getTime() + 1_000).toISOString() };
  assert.equal(hashProgressoEtapasV2(cp), hashProgressoEtapasV2(futuro));
  assert.throws(() => validarTransicaoEtapasV2(cp, futuro, agora), /futuro/);
  assert.notEqual(hashProgressoEtapasV2(cp), hashProgressoEtapasV2(confirmar(cp)));
  const ampliado = structuredClone(cp); ampliado.plano.push(etapa("etapa-2", "67890"));
  assert.throws(() => validarTransicaoEtapasV2(cp, ampliado, agora), /PREPARAR/);
  validarTransicaoEtapasV2({ ...cp, fase: "PREPARAR" }, ampliado, agora);
});

test("verificação remota não pode retroceder mesmo dentro da janela de validade", () => {
  const cp = preparado();
  const aindaRecente = new Date(agora.getTime() - 1_000).toISOString();
  assert.throws(() => validarTransicaoEtapasV2(cp, { ...cp, ultimaVerificacaoEm: aindaRecente }, agora), /não pode regredir/);
});

test("sucesso genérico exige verificação final e todas etapas obrigatórias confirmadas", () => {
  const cp = preparado(); assert.equal(respostaEtapasV2Schema.safeParse(resposta(cp)).success, false);
  const final = confirmar(cp); validarConclusaoEtapasV2(resposta(final), agora);
  assert.equal(respostaEtapasV2Schema.safeParse(resposta({ ...final, reconciliacaoObrigatoria: true })).success, false);
  const incompleto = structuredClone(final); incompleto.plano.push(etapa("faltante"));
  assert.equal(respostaEtapasV2Schema.safeParse(resposta(incompleto)).success, false);
  const descartada = structuredClone(final); descartada.plano[0] = { ...descartada.plano[0], estado: "DESCARTADA", motivo: "Não foi possível" };
  assert.equal(respostaEtapasV2Schema.safeParse(resposta(descartada)).success, false);
  assert.throws(() => validarConclusaoEtapasV2(resposta({ ...final, ultimaVerificacaoEm: antiga }), agora), /atual/);
});

test("ausência de trabalho exige declaração explícita sem nova mutação confirmada", () => {
  const cp = preparado(); cp.fase = "VERIFICAR"; cp.plano = [];
  assert.equal(respostaEtapasV2Schema.safeParse(resposta(cp, "SEM_TRABALHO")).success, false);
  cp.semTrabalhoComprovado = true; cp.motivoSemTrabalho = "A lista completa não contém pendências autorizadas";
  validarConclusaoEtapasV2(resposta(cp, "SEM_TRABALHO"), agora);
  const pendente = structuredClone(cp); pendente.plano = [etapa()];
  assert.equal(respostaEtapasV2Schema.safeParse(resposta(pendente, "SEM_TRABALHO")).success, false);
  assert.equal(respostaEtapasV2Schema.safeParse(resposta(confirmar(preparado()), "SEM_TRABALHO")).success, false);
});

test("reconciliação não apaga a intenção antes de ler o alvo exato novamente", () => {
  const cp = preparado();
  const intencao = intencaoEtapaV2Schema.parse({ idOperacao: "11111111-1111-4111-8111-111111111111", tipo: "EXECUTAR_ETAPA", recurso: { fluxo: cp.fluxo, etapaId: "etapa-1", chaveAlvo: "12345" } });
  assert.throws(() => validarTransicaoEtapasV2(cp, { ...cp, ultimaOperacaoIncerta: intencao }, agora), /inventar/);
  const anterior = reconciliarEtapasV2(cp, intencao);
  assert.throws(() => validarTransicaoEtapasV2(anterior, { ...cp, ultimaVerificacaoEm: antiga }, agora), /reconciliação/i);
  validarTransicaoEtapasV2(anterior, cp, agora);
  assert.equal(checkpointEtapasV2Schema.safeParse({ ...anterior, ultimaOperacaoIncerta: { ...intencao, recurso: { ...intencao.recurso, chaveAlvo: "outro" } } }).success, false);
});

test("reconciliação de uma intenção não autoriza confirmar outra mutação", () => {
  const cp = preparado(); cp.plano.push(etapa("outra-etapa", "67890"));
  const intencao = intencaoEtapaV2Schema.parse({ idOperacao: "11111111-1111-4111-8111-111111111111", tipo: "EXECUTAR_ETAPA", recurso: { fluxo: cp.fluxo, etapaId: "etapa-1", chaveAlvo: "12345" } });
  const anterior = reconciliarEtapasV2(cp, intencao), proximo = confirmar(cp);
  validarTransicaoEtapasV2(anterior, proximo, agora);
  proximo.plano[1] = { ...proximo.plano[1], estado: "CONFIRMADA", confirmadoEm: iso, evidencia: "Outra ação observada" };
  assert.throws(() => validarTransicaoEtapasV2(anterior, proximo, agora), /intenção ancorada/);
});

test("impulsionamento usa prioridade do saldo individual ERP e deduplica anúncio", () => {
  const cp = boost();
  const recurso = { fluxo: cp.fluxo, etapaId: cp.plano[0].id, chaveAlvo: cp.plano[0].alvo };
  validarIntencaoEtapasV2(cp, recurso, agora);
  cp.impulsionamento.candidatos.push({ ...cp.impulsionamento.candidatos[0], sku: "6631-A", estampa: "6631", saldoERP: 31, ordemERP: 1, anuncioId: "67890" });
  assert.throws(() => validarIntencaoEtapasV2(cp, recurso, agora));
  cp.plano.push(etapa("maior-saldo", "67890"));
  assert.equal(etapaPendenteV2(cp)?.id, "maior-saldo");
  validarIntencaoEtapasV2(cp, { ...recurso, etapaId: "maior-saldo", chaveAlvo: "67890" }, agora);
  cp.impulsionamento.candidatos[1].saldoERP = 30;
  validarIntencaoEtapasV2(cp, recurso, agora); // empate usa ordem original do ERP
  cp.impulsionamento.candidatos[1].anuncioId = "12345";
  assert.equal(checkpointEtapasV2Schema.safeParse(cp).success, false);
});

test("reordenar candidatos sem avanço comercial não reinicia o orçamento de progresso", () => {
  const cp = boost();
  cp.impulsionamento.candidatos.push({ ...cp.impulsionamento.candidatos[0], sku: "6631-A", estampa: "6631", saldoERP: 10, ordemERP: 1, anuncioId: "67890" });
  const reordenado = structuredClone(cp); reordenado.impulsionamento.candidatos.reverse();
  validarTransicaoEtapasV2(cp, reordenado, agora);
  assert.equal(hashProgressoEtapasV2(cp), hashProgressoEtapasV2(reordenado));
  assert.equal(etapaPendenteV2(cp)?.id, etapaPendenteV2(reordenado)?.id);
});

test("cronômetro é obrigatório e até quatro anúncios podem ser atribuídos à execução", () => {
  const cp = boost(); const c = cp.impulsionamento.candidatos[0];
  c.estado = "CONFIRMADO";
  assert.equal(checkpointEtapasV2Schema.safeParse(cp).success, false);
  c.cronometroSegundos = 14_400; c.verificadoEm = iso;
  cp.plano[0] = { ...cp.plano[0], estado: "CONFIRMADA", evidencia: "Cronômetro reaberto", confirmadoEm: iso };
  assert.equal(checkpointEtapasV2Schema.safeParse(cp).success, true);
  c.cronometroSegundos = 14_401;
  assert.equal(checkpointEtapasV2Schema.safeParse(cp).success, false);
  c.cronometroSegundos = 14_400;
  cp.impulsionamento.candidatos = Array.from({ length: 5 }, (_, i) => ({ ...c, sku: `sku-${i}`, ordemERP: i, anuncioId: String(10_000 + i) }));
  cp.plano = [];
  assert.equal(checkpointEtapasV2Schema.safeParse(cp).success, false);
});

test("saldo e quantidade são atualizados somente na preparação autorizada", () => {
  const inicial = checkpointInicialEtapasV2("SHOPEE_IMPULSIONAMENTO", agora), cp = boost();
  cp.impulsionamento.limite = 1;
  validarTransicaoEtapasV2(inicial, cp, agora);
  const alterado = structuredClone(cp); alterado.impulsionamento.limite = 2;
  assert.throws(() => validarTransicaoEtapasV2(cp, alterado, agora), /Limite/);
  alterado.impulsionamento.limite = 1; alterado.impulsionamento.candidatos[0].saldoERP = 20;
  assert.throws(() => validarTransicaoEtapasV2(cp, alterado, agora), /Saldo ERP/);
  validarTransicaoEtapasV2({ ...cp, fase: "PREPARAR" }, alterado, agora);
  assert.throws(() => validarTransicaoEtapasV2({ ...cp, fase: "PREPARAR" }, { ...alterado, ultimaVerificacaoEm: antiga }, agora));
});

test("impulsionamento já ativo não pode ser atribuído à execução atual", () => {
  const anterior = boost();
  anterior.impulsionamento.candidatos[0] = { ...anterior.impulsionamento.candidatos[0], estado: "JA_ATIVO", cronometroSegundos: 10_000, verificadoEm: iso };
  const proximo = structuredClone(anterior);
  proximo.impulsionamento.candidatos[0].estado = "CONFIRMADO";
  assert.equal(checkpointEtapasV2Schema.safeParse(proximo).success, false); // falta etapa confirmada
  proximo.plano[0] = { ...proximo.plano[0], estado: "CONFIRMADA", evidencia: "Cronômetro anterior", confirmadoEm: iso };
  assert.throws(() => validarTransicaoEtapasV2(anterior, proximo, agora));
});

test("observação de candidato não pode substituir leitura confirmada por uma anterior", () => {
  const anterior = boost(); anterior.fase = "VERIFICAR";
  anterior.impulsionamento.candidatos[0] = { ...anterior.impulsionamento.candidatos[0], estado: "JA_ATIVO", verificadoEm: iso, cronometroSegundos: 5000 };
  const proximo = structuredClone(anterior);
  proximo.impulsionamento.candidatos[0].verificadoEm = new Date(agora.getTime() - 1_000).toISOString();
  assert.throws(() => validarTransicaoEtapasV2(anterior, proximo, agora), /observação do candidato não pode regredir/);
});

test("vagas esgotadas comprovadas concluem normalmente até com zero novos impulsionamentos", () => {
  const cp = boost(); cp.fase = "VERIFICAR"; cp.impulsionamento.vagasEsgotadas = true; cp.impulsionamento.vagasVerificadasEm = iso;
  validarConclusaoEtapasV2(resposta(cp), agora);
  assert.equal(resumoEtapasV2(cp, 2).habilitados, 0);
  cp.impulsionamento.vagasVerificadasEm = antiga;
  assert.throws(() => validarConclusaoEtapasV2(resposta(cp), agora), /atual/);
  cp.impulsionamento.vagasVerificadasEm = null;
  assert.equal(checkpointEtapasV2Schema.safeParse(cp).success, false);
});

test("candidatos inelegíveis não esgotam a busca antes da cobertura completa", () => {
  const cp = boost(); cp.fase = "VERIFICAR";
  cp.impulsionamento.candidatos[0] = { ...cp.impulsionamento.candidatos[0], estado: "INELEGIVEL", motivo: "Anúncio inativo", verificadoEm: iso };
  assert.equal(respostaEtapasV2Schema.safeParse(resposta(cp)).success, false);
  cp.impulsionamento.fonte = { calendario: cp.impulsionamento.fonte.calendario, pagina: 2, paginasLidas: [1, 2], esgotada: true, coberturaCompleta: true };
  validarConclusaoEtapasV2(resposta(cp), agora);
  const coberturaInvalida = structuredClone(cp); coberturaInvalida.impulsionamento.fonte.coberturaCompleta = false;
  assert.equal(checkpointEtapasV2Schema.safeParse(coberturaInvalida).success, false);
});

test("confirmação de impulsionamento fica limitada à etapa e exige observação recente", () => {
  const anterior = boost(), proximo = structuredClone(anterior);
  proximo.impulsionamento.candidatos[0] = { ...proximo.impulsionamento.candidatos[0], estado: "CONFIRMADO", cronometroSegundos: 14_000, verificadoEm: iso };
  proximo.plano[0] = { ...proximo.plano[0], estado: "CONFIRMADA", evidencia: "Mais mostra cronômetro de 3h53", confirmadoEm: iso };
  validarTransicaoEtapasV2(anterior, proximo, agora);
  assert.equal(alterouEstadoRemotoEtapasV2(anterior, proximo), true);
  assert.throws(() => validarTransicaoEtapasV2({ ...anterior, fase: "PREPARAR" }, proximo, agora), /Preparação|Somente execução/);
  const expirado = structuredClone(proximo); expirado.impulsionamento.candidatos[0].verificadoEm = antiga;
  assert.throws(() => validarTransicaoEtapasV2(anterior, expirado, agora), /atual/);
});

test("checkpoint reserva espaço JSONB de recuperação e rejeita entradas grandes ou Unicode inválido", () => {
  const cp = preparado();
  assert.ok(tamanhoPersistenciaEtapasV2(cp) >= tamanhoCheckpointJsonbV2(cp));
  assert.ok(tamanhoPersistenciaEtapasV2(cp) < LIMITES_V2.checkpointBytes);
  const maximo = { ...cp, ultimaOperacaoIncerta: { idOperacao: "11111111-1111-4111-8111-111111111111", tipo: "EXECUTAR_ETAPA", recurso: { fluxo: cp.fluxo, etapaId: "9".repeat(80), chaveAlvo: "界".repeat(300) } } };
  assert.ok(tamanhoPersistenciaEtapasV2(cp) >= tamanhoCheckpointJsonbV2(maximo));
  const excessivo = structuredClone(cp);
  excessivo.plano = Array.from({ length: 100 }, (_, i) => ({ ...etapa(`etapa-${i}`, "😀".repeat(150)), descricao: "😀".repeat(250), estado: "CONFIRMADA", confirmadoEm: iso, evidencia: "😀".repeat(400) }));
  assert.equal(checkpointEtapasV2Schema.safeParse(excessivo).success, false);
  assert.equal(checkpointEtapasV2Schema.safeParse({ ...cp, objetivo: "texto\ud800" }).success, false);
});

test("schema JSON de saída é fechado e resumo não inclui o checkpoint completo", () => {
  const schema = jsonSchemaRespostaEtapasV2();
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["desfecho", "checkpoint", "resultado", "resumoWhatsapp", "evidencia", "formularioSalvo"]);
  const serializado = JSON.stringify(schema);
  assert.match(serializado, /"anyOf"/);
  assert.doesNotMatch(serializado, /"oneOf"|"discriminator"|"default"/);
  const conferirObjetos = (valor: unknown) => {
    if (!valor || typeof valor !== "object") return;
    if (Array.isArray(valor)) { valor.forEach(conferirObjetos); return; }
    const objeto = valor as Record<string, unknown>;
    if (objeto.type === "object") {
      assert.equal(objeto.additionalProperties, false);
      assert.ok(objeto.properties && typeof objeto.properties === "object");
      assert.deepEqual(objeto.required, Object.keys(objeto.properties));
    }
    Object.values(objeto).forEach(conferirObjetos);
  };
  conferirObjetos(schema);
  const cp = preparado(), resumo = resumoEtapasV2(cp, 7);
  assert.deepEqual(resumo, { fluxo: "HABILIDADE_ETAPAS", fase: "EXECUTAR", capacidade: 1, habilitados: 0, vinculos: 0, descartes: 0, jaAtivos: 0, candidatos: 1, ultimaEvolucaoEm: iso, ofertaId: null, pendencia: null, revisao: 7 });
  assert.ok(!("plano" in resumo));
});


test("anúncio já ativo não volta a pendente para simular nova resolução", () => {
  const a = boost();
  a.impulsionamento.candidatos[0] = { ...a.impulsionamento.candidatos[0], estado: "JA_ATIVO", cronometroSegundos: 14000, verificadoEm: iso };
  const p = structuredClone(a);
  p.impulsionamento.candidatos[0] = { ...p.impulsionamento.candidatos[0], estado: "PENDENTE", cronometroSegundos: null, verificadoEm: null };
  assert.throws(() => validarTransicaoEtapasV2(a, p, agora), /já ativo/);
});
