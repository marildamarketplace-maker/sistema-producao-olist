import assert from "node:assert/strict";
import { test } from "node:test";
import { anunciosHabilitadosV2, anunciosPendentesV2, checkpointV2Schema, faseExecucaoV2, jsonSchemaRespostaFaseV2, operacaoWorkerV2Schema, respostaConfiguracaoV2Schema, respostaFaseV2Schema, tamanhoPersistenciaCheckpointV2, validarConclusaoFaseV2, validarTransicaoCheckpointV2, verificarPrazoEscritaV2 } from "../src/lib/automatizacao/protocolo-v2";
import { agoraV2, checkpointTesteV2, confirmarTesteV2 } from "./helpers/automatizacao-v2";
import { checkpointComOrcamentoJsonbV2, checkpointGrandeV2 } from "./helpers/checkpoint-v2-grande";
import { tamanhoCheckpointJsonbV2 } from "../src/lib/automatizacao/tamanho-checkpoint-v2";
import { LIMITES_V2 } from "../src/lib/automatizacao/protocolo-v2";

test("V2 permite cinco minutos por fase dentro do teto do protocolo", () => {
  assert.equal(LIMITES_V2.timeoutFaseMs, 300_000);
  assert.ok(LIMITES_V2.timeoutFaseMs <= LIMITES_V2.timeoutMaximoFaseMs);
});

test("V2 exige protocolo, capacidade e auditoria explícitos; não interpreta wire V1", () => {
  assert.equal(operacaoWorkerV2Schema.safeParse({ acao: "reservar" }).success, false);
  assert.equal(operacaoWorkerV2Schema.safeParse({ acao: "reservar", protocolo: 2, capacidades: ["ofertas-shopee.etapas.v2"], workerBuild: "abc123", cli: "1.0.0" }).success, true);
  assert.equal(checkpointV2Schema.safeParse({ ...checkpointTesteV2(), elementoDOM: "e12" }).success, false);
});

test("preflight exige protocolo V2 e resposta mínima sem dados da execução", () => {
  const entrada = { acao: "validar", protocolo: 2 };
  assert.deepEqual(operacaoWorkerV2Schema.parse(entrada), entrada);
  for (const invalida of [{ acao: "validar" }, { ...entrada, protocolo: 1 }, { ...entrada, aplicativoId: "outro" }, { ...entrada, reserva: "arbitraria" }]) {
    assert.equal(operacaoWorkerV2Schema.safeParse(invalida).success, false);
  }
  for (const modo of ["V1", "V2"]) for (const estado of ["LIVRE", "OCUPADO", "QUARENTENA"]) {
    assert.deepEqual(respostaConfiguracaoV2Schema.parse({ protocolo: 2, ok: true, modo, estado }), { ok: true, protocolo: 2, modo, estado });
  }
  assert.equal(respostaConfiguracaoV2Schema.safeParse({ ok: true, protocolo: 2, modo: "V2", estado: "LIVRE", execucaoId: "privado" }).success, false);
  assert.equal(respostaConfiguracaoV2Schema.safeParse({ ok: true, protocolo: 2, modo: "V3", estado: "LIVRE" }).success, false);
});

test("contrato distingue capacidade, cobertura e anúncios habilitados; zero não conclui", () => {
  const resposta = { desfecho: "SUCESSO", checkpoint: checkpointTesteV2(), resultado: "Verificado", resumoWhatsapp: "Shopee: verificado", evidencia: null, formularioSalvo: true };
  assert.equal(respostaFaseV2Schema.safeParse(resposta).success, false);
  const confirmado = confirmarTesteV2(checkpointTesteV2());
  assert.equal(respostaFaseV2Schema.safeParse({ ...resposta, checkpoint: confirmado }).success, true);
  assert.equal(respostaFaseV2Schema.safeParse({ ...resposta, checkpoint: { ...confirmado, campanha: { ...confirmado.campanha, capacidade: 20 }, fonte: { ...confirmado.fonte, esgotada: false } } }).success, false);
});

test("confirmação exige variantes da seleção, 15% e estoque compatível com saldo físico", () => {
  const cp = confirmarTesteV2(checkpointTesteV2());
  const original = cp.anunciosConfirmados[0].variantes[0];
  for (const variante of [{ ...original, estoqueCampanha: 11 }, { ...original, estoqueCampanha: 1 }, { ...original, precoOfertaCentavos: 800 }, { ...original, varianteId: "999999" }]) {
    assert.equal(checkpointV2Schema.safeParse({ ...cp, anunciosConfirmados: [{ ...cp.anunciosConfirmados[0], variantes: [variante] }] }).success, false);
  }
  assert.equal(checkpointV2Schema.safeParse({ ...cp, anunciosConfirmados: [{ ...cp.anunciosConfirmados[0], variantes: [original, original] }] }).success, false);
  assert.equal(checkpointV2Schema.safeParse({ ...cp, candidatos: [{ ...cp.candidatos[0], variantes: [...cp.candidatos[0].variantes, { ...cp.candidatos[0].variantes[0], varianteId: "999999" }] }] }).success, false);
});

test("transição preserva âncora, páginas e variantes; verificação antiga não conclui", () => {
  const cp = confirmarTesteV2(checkpointTesteV2());
  assert.throws(() => validarTransicaoCheckpointV2(cp, { ...cp, campanha: { ...cp.campanha, id: "999999" } }, agoraV2), /ancorada/);
  assert.throws(() => validarTransicaoCheckpointV2(cp, { ...cp, fonte: { ...cp.fonte, paginasLidas: [] } }, agoraV2), /regrediu/);
  assert.throws(() => validarTransicaoCheckpointV2(cp, { ...cp, anunciosConfirmados: [], observacoesRemotas: [] }, agoraV2), /removido/);
  assert.throws(() => validarConclusaoFaseV2({ desfecho: "SUCESSO", checkpoint: cp, formularioSalvo: true, resultado: "Conferido", resumoWhatsapp: "Conferido", evidencia: null }, new Date(agoraV2.getTime() + 300001)), /atual/);
});

test("período iniciado impede escrita e criar exige seleção preparada", () => {
  const cp = { ...checkpointTesteV2(), fase: "CRIAR" as const };
  assert.doesNotThrow(() => verificarPrazoEscritaV2(cp, agoraV2));
  assert.throws(() => verificarPrazoEscritaV2(cp, new Date("2026-12-05T03:00:00Z")), /período/);
  assert.throws(() => verificarPrazoEscritaV2({ ...cp, candidatos: [] }, agoraV2), /seleção/);
  assert.doesNotThrow(() => validarTransicaoCheckpointV2(cp, cp, agoraV2));
});

test("ausência de trabalho só é aceita com fonte esgotada, sem candidatos e sem campanha", () => {
  const base = { desfecho: "SEM_TRABALHO", checkpoint: { ...checkpointTesteV2(), candidatos: [] }, resultado: "Nenhum candidato elegível", resumoWhatsapp: "Shopee: sem candidatos elegíveis", formularioSalvo: true, evidencia: null };
  assert.equal(respostaFaseV2Schema.safeParse(base).success, true);
  assert.equal(respostaFaseV2Schema.safeParse({ ...base, checkpoint: { ...base.checkpoint, fonte: { ...base.checkpoint.fonte, esgotada: false } } }).success, false);
  assert.equal(respostaFaseV2Schema.safeParse({ ...base, checkpoint: checkpointTesteV2() }).success, false);
});

test("schema enviado ao CLI é objeto JSON estruturado com todas as propriedades obrigatórias", () => {
  const schema = jsonSchemaRespostaFaseV2();
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["desfecho", "checkpoint", "resultado", "resumoWhatsapp", "evidencia", "formularioSalvo"]);
  assert.equal(schema.additionalProperties, false);
  assert.ok(JSON.stringify(schema).includes('"checkpoint"'));
});

test("observação pendente separa o estado remoto atual do histórico confirmado", () => {
  const cp = confirmarTesteV2(checkpointTesteV2());
  const pendente = { ...cp, fase: "PREENCHER", observacoesRemotas: [{ anuncioId: "123456", verificadoEm: agoraV2.toISOString(), estado: "PENDENTE", motivo: "DESABILITADO" }] };
  assert.equal(checkpointV2Schema.safeParse(pendente).success, true);
  const reconciliado = checkpointV2Schema.parse(pendente);
  assert.doesNotThrow(() => validarTransicaoCheckpointV2(cp, reconciliado, agoraV2));
  assert.deepEqual(reconciliado.anunciosConfirmados, cp.anunciosConfirmados);
  assert.equal(anunciosHabilitadosV2(reconciliado).length, 0);
  assert.deepEqual(anunciosPendentesV2(reconciliado).map(a => a.anuncioId), ["123456"]);
  assert.equal(faseExecucaoV2(reconciliado), "PREENCHER");
  assert.equal(respostaFaseV2Schema.safeParse({ desfecho: "SUCESSO", checkpoint: reconciliado, formularioSalvo: true, resultado: "Conferido", resumoWhatsapp: "Conferido", evidencia: null }).success, false);
});

test("estado remoto valida seleção, unicidade, motivo e vínculo com a última confirmação", () => {
  const cp = confirmarTesteV2(checkpointTesteV2());
  const observacao = cp.observacoesRemotas[0];
  for (const observacoesRemotas of [
    [observacao, observacao],
    [{ ...observacao, anuncioId: "999999" }],
    [{ ...observacao, estado: "PENDENTE", motivo: null }],
    [{ ...observacao, estado: "CONFIRMADO", motivo: "DESABILITADO" }],
    [{ ...observacao, verificadoEm: new Date(agoraV2.getTime() + 1).toISOString() }],
    [{ ...observacao, estado: "PENDENTE", motivo: "INCOMPLETO", verificadoEm: new Date(agoraV2.getTime() - 1).toISOString() }],
  ]) assert.equal(checkpointV2Schema.safeParse({ ...cp, observacoesRemotas }).success, false);
  assert.equal(checkpointV2Schema.safeParse({ ...cp, anunciosConfirmados: [] }).success, false);
});

test("invalidação preserva histórico e exige observação recente sem remover a leitura anterior", () => {
  const cp = confirmarTesteV2(checkpointTesteV2());
  const pendente = checkpointV2Schema.parse({ ...cp, fase: "PREENCHER", observacoesRemotas: [{ ...cp.observacoesRemotas[0], estado: "PENDENTE", motivo: "INCOMPLETO" }] });
  assert.throws(() => validarTransicaoCheckpointV2(pendente, { ...pendente, anunciosConfirmados: [] }, agoraV2), /removido/);
  assert.throws(() => validarTransicaoCheckpointV2(pendente, { ...pendente, observacoesRemotas: [] }, agoraV2), /removida/);
  assert.throws(() => validarTransicaoCheckpointV2(cp, pendente, new Date(agoraV2.getTime() - 1)), /atual|futuro/);
  assert.throws(() => validarTransicaoCheckpointV2(cp, pendente, new Date(agoraV2.getTime() + 300_001)), /atual/);
  assert.doesNotThrow(() => validarTransicaoCheckpointV2(cp, pendente, agoraV2));
});

test("oferta parcialmente conforme não conclui enquanto houver candidato pendente", () => {
  const cp = confirmarTesteV2(checkpointTesteV2());
  const parcial = checkpointV2Schema.parse({ ...cp, campanha: { ...cp.campanha, capacidade: 2 },
    candidatos: [...cp.candidatos, { ...cp.candidatos[0], anuncioId: "123457" }],
    anunciosConfirmados: [...cp.anunciosConfirmados, { ...cp.anunciosConfirmados[0], anuncioId: "123457" }],
    observacoesRemotas: [...cp.observacoesRemotas, { anuncioId: "123457", verificadoEm: agoraV2.toISOString(), estado: "PENDENTE", motivo: "DIVERGENTE" }],
  });
  assert.equal(anunciosHabilitadosV2(parcial).length, 1);
  assert.equal(respostaFaseV2Schema.safeParse({ desfecho: "SUCESSO", checkpoint: parcial, formularioSalvo: true, resultado: "Conferido", resumoWhatsapp: "Conferido", evidencia: null }).success, false);
});

test("confirmação legada exige reconciliação e prazo iniciado continua impedindo reparo", () => {
  const cp = { ...confirmarTesteV2(checkpointTesteV2()), fase: "PREENCHER" as const };
  const legado = checkpointV2Schema.parse({ ...cp, observacoesRemotas: undefined });
  assert.deepEqual(legado.observacoesRemotas, []);
  assert.equal(faseExecucaoV2(legado), "PREPARAR");
  assert.throws(() => verificarPrazoEscritaV2(legado, agoraV2), /reconciliação/);
  const reparo = checkpointV2Schema.parse({ ...cp, observacoesRemotas: [{ ...cp.observacoesRemotas[0], estado: "PENDENTE", motivo: "DESABILITADO" }] });
  assert.doesNotThrow(() => verificarPrazoEscritaV2(reparo, agoraV2));
  assert.throws(() => verificarPrazoEscritaV2(reparo, new Date(cp.campanha.inicio!)), /período/);
});

test("histórico pendente preserva valores antigos enquanto o reparo respeita saldo e preço atuais", () => {
  const cp = confirmarTesteV2(checkpointTesteV2());
  const pendente = checkpointV2Schema.parse({ ...cp, fase: "PREENCHER",
    candidatos: cp.candidatos.map(a => ({ ...a, variantes: a.variantes.map(v => ({ ...v, saldoFisico: 5, precoOriginalCentavos: 1200 })) })),
    observacoesRemotas: cp.observacoesRemotas.map(o => ({ ...o, estado: "PENDENTE", motivo: "DIVERGENTE" })),
  });
  assert.doesNotThrow(() => validarTransicaoCheckpointV2(cp, pendente, agoraV2));
  assert.deepEqual(pendente.anunciosConfirmados, cp.anunciosConfirmados);
  assert.equal(checkpointV2Schema.safeParse({ ...pendente, observacoesRemotas: cp.observacoesRemotas }).success, false);
  const reparado = checkpointV2Schema.parse({ ...pendente, fase: "VERIFICAR",
    anunciosConfirmados: cp.anunciosConfirmados.map(a => ({ ...a, variantes: a.variantes.map(v => ({ ...v, estoqueCampanha: 5, precoOriginalCentavos: 1200, precoOfertaCentavos: 1020 })) })),
    observacoesRemotas: cp.observacoesRemotas,
  });
  assert.doesNotThrow(() => validarTransicaoCheckpointV2(pendente, reparado, agoraV2));
  assert.equal(respostaFaseV2Schema.safeParse({ desfecho: "SUCESSO", checkpoint: reparado, formularioSalvo: true, resultado: "Conferido", resumoWhatsapp: "Conferido", evidencia: null }).success, true);
});

test("checkpoint compacto de 244971 bytes é recusado quando jsonb::text ultrapassa o teto", () => {
  const cp = checkpointGrandeV2();
  assert.equal(Buffer.byteLength(JSON.stringify(cp)), 244_971);
  assert.equal(tamanhoCheckpointJsonbV2(cp), 267_376);
  const validado = checkpointV2Schema.safeParse(cp);
  assert.equal(validado.success, false);
  if (!validado.success) assert.match(validado.error.message, /Checkpoint.*limite/);
});

test("limite do contrato aceita orçamento JSONB de 256000 bytes e recusa 256001", () => {
  for (const bytes of [256_000, 256_001]) {
    const cp = checkpointComOrcamentoJsonbV2(bytes);
    assert.equal(tamanhoPersistenciaCheckpointV2(cp), bytes);
    assert.ok(tamanhoCheckpointJsonbV2(cp) < bytes);
    assert.ok(Buffer.byteLength(JSON.stringify(cp)) < 256_000);
    assert.equal(checkpointV2Schema.safeParse(cp).success, bytes === 256_000);
  }
});

test("orçamento preserva espaço para normalizar o cabeçalho e arquivar a intenção real", () => {
  const base = checkpointGrandeV2();
  const cp = checkpointComOrcamentoJsonbV2(256_000, { ...base, fase: "CRIAR", anunciosConfirmados: [], observacoesRemotas: [], campanha: { ...base.campanha, id: null } });
  const recuperacao = { ...cp, fase: "PREPARAR" as const, reconciliacaoObrigatoria: true };
  const arquivado = { ...recuperacao, ultimaOperacaoIncerta: { idOperacao: "44444444-4444-4444-8444-444444444444", tipo: "CRIAR_OFERTA" as const,
    recurso: { ofertaId: null, inicio: cp.campanha.inicio!, fim: cp.campanha.fim!, anuncioIds: [] } } };
  assert.equal(tamanhoCheckpointJsonbV2(recuperacao), tamanhoCheckpointJsonbV2(cp) + 2);
  assert.equal(tamanhoPersistenciaCheckpointV2(cp), 256_000);
  assert.doesNotThrow(() => checkpointV2Schema.parse(cp));
  assert.doesNotThrow(() => checkpointV2Schema.parse(recuperacao));
  assert.doesNotThrow(() => checkpointV2Schema.parse(arquivado));
  assert.doesNotThrow(() => checkpointV2Schema.parse({ ...arquivado, reconciliacaoObrigatoria: false }));
});

test("limpar operação incerta não aumenta o orçamento nem impede a reconciliação no teto", () => {
  const base = checkpointGrandeV2(45);
  const cp = checkpointComOrcamentoJsonbV2(256_000, { ...base, fase: "PREPARAR", reconciliacaoObrigatoria: true,
    ultimaOperacaoIncerta: { idOperacao: "44444444-4444-4444-8444-444444444444", tipo: "CRIAR_OFERTA",
      recurso: { ofertaId: null, inicio: base.campanha.inicio!, fim: base.campanha.fim!, anuncioIds: [] } },
  });
  const reconciliado = { ...cp, ultimaOperacaoIncerta: null, reconciliacaoObrigatoria: false };
  assert.equal(tamanhoPersistenciaCheckpointV2(cp), 256_000);
  assert.equal(tamanhoPersistenciaCheckpointV2(reconciliado), 256_000);
  assert.ok(tamanhoCheckpointJsonbV2(reconciliado) < tamanhoCheckpointJsonbV2(cp));
  assert.doesNotThrow(() => checkpointV2Schema.parse(cp));
  assert.doesNotThrow(() => validarTransicaoCheckpointV2(cp, reconciliado, agoraV2));
});

test("contrato recusa SKU com surrogate inválido que PostgreSQL não armazena", () => {
  for (const sku of ["SKU-\ud800", "SKU-\udc00"]) {
    const cp = checkpointTesteV2(); cp.candidatos[0].sku = sku;
    assert.doesNotThrow(() => checkpointV2Schema.safeParse(cp));
    assert.equal(checkpointV2Schema.safeParse(cp).success, false);
  }
});
