import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { configurarConsumidorV2, consumirFaseWorkerV2, type ApiWorkerV2 } from "../src/lib/automatizacao/worker-v2";
import { type OperacaoWorkerV2, type RespostaFaseV2 } from "../src/lib/automatizacao/protocolo-v2";
import { promptFaseV2 } from "../src/lib/automatizacao/prompt-v2";
import { ImageAnalysisProviderError } from "../src/services/image-analysis/ImageAnalysisProviderError";
import { agoraV2, checkpointTesteV2, confirmarTesteV2, trabalhoTesteV2 } from "./helpers/automatizacao-v2";
import { checkpointComOrcamentoJsonbV2, checkpointGrandeV2 } from "./helpers/checkpoint-v2-grande";

function fila(eventosInvalidos = false) {
  const chamadas: OperacaoWorkerV2[] = [];
  let revisao = 0;
  let lotesEventos = 0;
  const api: ApiWorkerV2 = async corpo => {
    chamadas.push(corpo);
    if (corpo.acao === "eventos") return eventosInvalidos && ++lotesEventos > 1 ? null : { ok: true, revisao };
    if (corpo.acao === "intencao") { assert.equal(corpo.revisaoEsperada, revisao); revisao++; }
    if (corpo.acao === "finalizar") { assert.equal(corpo.revisaoEsperada, revisao); revisao++; }
    return { ok: true, revisao };
  };
  return { chamadas, api };
}
function continuar(checkpoint = checkpointTesteV2()): RespostaFaseV2 {
  return { desfecho: "CONTINUAR", checkpoint, resultado: "Etapa conferida", resumoWhatsapp: "Shopee: etapa conferida", formularioSalvo: true, evidencia: null };
}
function checkpointComPrazo(fase: "CRIAR" | "PREENCHER", iniciarEmMs: number) {
  const base = checkpointTesteV2();
  return { ...base, fase, campanha: { ...base.campanha, id: fase === "PREENCHER" ? "345678" : null,
    inicio: new Date(agoraV2.getTime() + iniciarEmMs).toISOString() } };
}

test("ACKs atrasados não despacham criação nem preenchimento após acabar a margem", async () => {
  for (const fase of ["CRIAR", "PREENCHER"] as const) {
    const { chamadas, api } = fila();
    let instante = agoraV2.getTime(), invocacoes = 0;
    await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(checkpointComPrazo(fase, 16_000)),
      api: async corpo => { if (corpo.acao === "intencao" || corpo.acao === "eventos") instante += 9_000; return api(corpo); },
      signal: new AbortController().signal, agora: () => new Date(instante),
      executar: async () => { invocacoes++; return continuar(); } });
    assert.equal(invocacoes, 0);
    assert.deepEqual(chamadas.map(x => x.acao), ["intencao", "eventos", "eventos", "finalizar"]);
    const prova = chamadas[2];
    assert.ok(prova.acao === "eventos");
    assert.deepEqual(prova.eventos, [{ tipo: "processo_nao_iniciado", processoIniciado: false, motivo: "PRAZO_ESGOTADO_ANTES_DESPACHO" }]);
    const fim = chamadas.at(-1);
    assert.ok(fim?.acao === "finalizar");
    assert.equal(fim.idOperacao, chamadas[0].acao === "intencao" && chamadas[0].idOperacao);
    assert.equal(fim.desfecho, "FALHA_FINAL");
    assert.equal(fim.encerramentoComprovado, true);
    assert.match(fim.resultado, /prazo|margem/i);
  }
});

test("timeout mutante desconta o tempo dos dois ACKs e mantém margem de cinco segundos", async () => {
  for (const fase of ["CRIAR", "PREENCHER"] as const) {
    const { chamadas, api } = fila();
    const cp = checkpointComPrazo(fase, 60_000);
    let instante = agoraV2.getTime(), invocacoes = 0;
    await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp),
      api: async corpo => { if (corpo.acao === "intencao" || corpo.acao === "eventos") instante += 9_000; return api(corpo); },
      signal: new AbortController().signal, agora: () => new Date(instante),
      executar: async ({ trabalho, prepararDespacho, onEvento }) => {
        invocacoes++;
        assert.equal(trabalho.timeoutMs, 37_000);
        assert.equal(prepararDespacho(), 37_000);
        onEvento({ tipo: "turno_concluido" }); return continuar(cp);
      } });
    assert.equal(invocacoes, 1);
    const fim = chamadas.at(-1);
    assert.equal(fim?.acao === "finalizar" && fim.desfecho, "CONTINUAR");
  }
});

test("preparação assíncrona do adaptador exige novo prazo imediatamente antes do spawn", async () => {
  for (const atrasoPreparoMs of [4_000, 31_000]) {
    const { chamadas, api } = fila();
    const cp = checkpointComPrazo("CRIAR", 30_000);
    let instante = agoraV2.getTime(), invocacoes = 0, processosIniciados = 0;
    let timeoutUsado: number | null = null;
    await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api,
      signal: new AbortController().signal, agora: () => new Date(instante),
      executar: async ({ prepararDespacho, onEvento }) => {
        invocacoes++;
        await Promise.resolve();
        instante += atrasoPreparoMs;
        timeoutUsado = prepararDespacho();
        processosIniciados++;
        onEvento({ tipo: "turno_concluido" }); return continuar(cp);
      } });
    assert.equal(invocacoes, 1);
    assert.equal(processosIniciados, atrasoPreparoMs === 4_000 ? 1 : 0);
    assert.equal(timeoutUsado, atrasoPreparoMs === 4_000 ? 21_000 : null);
    const fim = chamadas.at(-1);
    assert.equal(fim?.acao === "finalizar" && fim.desfecho, atrasoPreparoMs === 4_000 ? "CONTINUAR" : "FALHA_FINAL");
    assert.equal(fim?.acao === "finalizar" && fim.encerramentoComprovado, true);
  }
});

test("despacho permite exatamente dez segundos úteis e recusa um milissegundo a menos", async () => {
  for (const iniciarEmMs of [33_000, 32_999]) {
    const { chamadas, api } = fila();
    const cp = checkpointComPrazo("CRIAR", iniciarEmMs);
    let instante = agoraV2.getTime(), invocacoes = 0;
    await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp),
      api: async corpo => { if (corpo.acao === "intencao" || corpo.acao === "eventos") instante += 9_000; return api(corpo); },
      signal: new AbortController().signal, agora: () => new Date(instante),
      executar: async ({ trabalho, onEvento }) => { invocacoes++; assert.equal(trabalho.timeoutMs, 10_000); onEvento({ tipo: "turno_concluido" }); return continuar(cp); } });
    assert.equal(invocacoes, iniciarEmMs === 33_000 ? 1 : 0);
    const fim = chamadas.at(-1);
    assert.equal(fim?.acao === "finalizar" && fim.desfecho, iniciarEmMs === 33_000 ? "CONTINUAR" : "FALHA_FINAL");
  }
});

test("fases de leitura conservam o timeout e podem reconciliar após o início", async () => {
  const { chamadas, api } = fila();
  const cp = { ...checkpointComPrazo("CRIAR", -1_000), fase: "PREPARAR" as const };
  let invocacoes = 0;
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ trabalho, prepararDespacho, onEvento }) => {
      invocacoes++; assert.equal(trabalho.timeoutMs, 180_000); assert.equal(prepararDespacho(), 180_000);
      onEvento({ tipo: "turno_concluido" }); return continuar(cp);
    } });
  assert.equal(invocacoes, 1);
  assert.ok(!chamadas.some(x => x.acao === "intencao"));
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao === "finalizar" && fim.desfecho, "CONTINUAR");
});

test("prazo esgotado sem ACK da prova de não despacho mantém a intenção em estado incerto", async () => {
  const { chamadas, api } = fila();
  let instante = agoraV2.getTime(), invocacoes = 0;
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(checkpointComPrazo("CRIAR", 16_000)),
    api: async corpo => {
      if (corpo.acao === "intencao" || corpo.acao === "eventos") instante += 9_000;
      const resposta = await api(corpo);
      return corpo.acao === "eventos" && corpo.eventos.some(x => x.tipo === "processo_nao_iniciado") ? null : resposta;
    }, signal: new AbortController().signal, agora: () => new Date(instante), executar: async () => { invocacoes++; return continuar(); } });
  assert.equal(invocacoes, 0);
  assert.ok(chamadas.some(x => x.acao === "eventos" && x.eventos.some(e => e.tipo === "processo_nao_iniciado")));
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao === "finalizar" && fim.desfecho, "INCERTA");
  assert.equal(fim?.acao === "finalizar" && fim.encerramentoComprovado, false);
});

test("perda de posse durante os ACKs ou preparação impede o spawn sem alegar prazo esgotado", async () => {
  for (const durantePreparo of [false, true]) {
    const { chamadas, api } = fila();
    const parar = new AbortController();
    let invocacoes = 0, processosIniciados = 0;
    await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(checkpointComPrazo("CRIAR", 60_000)),
      api: async corpo => {
        const resposta = await api(corpo);
        if (!durantePreparo && corpo.acao === "eventos") parar.abort();
        return resposta;
      }, signal: parar.signal, agora: () => agoraV2,
      executar: async ({ prepararDespacho }) => {
        invocacoes++; parar.abort(); prepararDespacho(); processosIniciados++; return continuar();
      } });
    assert.equal(invocacoes, durantePreparo ? 1 : 0);
    assert.equal(processosIniciados, 0);
    assert.ok(!chamadas.some(x => x.acao === "eventos" && x.eventos.some(e => e.tipo === "processo_nao_iniciado")));
    const fim = chamadas.at(-1);
    assert.equal(fim?.acao === "finalizar" && fim.desfecho, "INCERTA");
    assert.equal(fim?.acao === "finalizar" && fim.encerramentoComprovado, false);
  }
});

test("fase de criação registra intenção antes do CLI e continua sem concluir oferta vazia", async () => {
  const { chamadas, api } = fila();
  const cp = { ...checkpointTesteV2(), fase: "CRIAR" as const };
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ onEvento, schema, prompt }) => {
      assert.equal(chamadas[0].acao, "intencao");
      const preparada = chamadas.at(-1);
      assert.ok(preparada?.acao === "eventos");
      const e = preparada.eventos[0];
      assert.ok(e.tipo === "fase_preparada");
      assert.equal(e.hashPromptFase, createHash("sha256").update(prompt).digest("hex"));
      assert.equal(schema.type, "object");
      onEvento({ tipo: "turno_concluido" });
      return continuar({ ...cp, fase: "PREENCHER", campanha: { ...cp.campanha, id: "345678" } });
    } });
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao, "finalizar");
  assert.equal(fim.acao === "finalizar" && fim.desfecho, "CONTINUAR");
  assert.equal(fim.acao === "finalizar" && fim.encerramentoComprovado, true);
});

test("timeout de fase mutante não comprova cancelamento do MCP e exige quarentena", async () => {
  const { chamadas, api } = fila();
  const cp = { ...checkpointTesteV2(), fase: "CRIAR" as const };
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ onEvento }) => { onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_click", itemId: "a".repeat(64) }); throw new Error("SECRET_TEST privado"); } });
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao === "finalizar" && fim.desfecho, "INCERTA");
  assert.equal(fim?.acao === "finalizar" && fim.encerramentoComprovado, false);
  assert.doesNotMatch(JSON.stringify(chamadas), /SECRET_TEST|privado/);
});

test("evento rejeitado com null/409 impede sucesso, mesmo com JSON final válido", async () => {
  const { chamadas, api } = fila(true);
  const cp = confirmarTesteV2(checkpointTesteV2());
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ onEvento }) => { onEvento({ tipo: "turno_concluido" }); return { ...continuar(cp), desfecho: "SUCESSO" }; } });
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao === "finalizar" && fim.desfecho, "INCERTA");
  assert.equal(fim?.acao === "finalizar" && fim.encerramentoComprovado, false);
});

test("resposta inválida após turno encerrado e sem mutação é falha recuperável", async () => {
  const { chamadas, api } = fila();
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ onEvento }) => { onEvento({ tipo: "turno_concluido" }); return { resultado: "inválido" }; } });
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao === "finalizar" && fim.desfecho, "FALHA_RECUPERAVEL");
  assert.ok(!chamadas.some(x => x.acao === "intencao"));
});

test("retomada começa por PREPARAR e não escreve antes da reconciliação", async () => {
  const { chamadas, api } = fila();
  const cp = { ...checkpointTesteV2(), fase: "CRIAR" as const, reconciliacaoObrigatoria: true };
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ trabalho, prompt, onEvento }) => {
      assert.equal(trabalho.checkpoint.fase, "PREPARAR");
      assert.match(prompt, /Fase autorizada: PREPARAR/);
      onEvento({ tipo: "turno_concluido" });
      return continuar({ ...cp, fase: "PREPARAR", reconciliacaoObrigatoria: false });
    } });
  assert.ok(!chamadas.some(x => x.acao === "intencao"));
});

test("prompt limita uma fase, uma loja, calendário ancorado e cinco anúncios", () => {
  const prompt = promptFaseV2(trabalhoTesteV2(), "PREENCHER", ["123456"]);
  assert.match(prompt, /Não opere TikTok/);
  assert.match(prompt, /Não encadeie outra fase/);
  assert.match(prompt, /15% de desconto/);
  assert.match(prompt, /min\(100, saldo permitido, piso do saldo físico\)/);
  assert.match(prompt, /Não use dashboard/);
  assert.match(prompt, /LOTE AUTORIZADO: \["123456"\]/);
  assert.match(prompt, /formulário\/seleção não salva/);
});

test("fluxo inválido interrompe o sinal imediatamente e registra estado incerto", async () => {
  const { chamadas, api } = fila();
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ onEvento, signal }) => {
      onEvento({ tipo: "fluxo_invalido" });
      assert.equal(signal.aborted, true);
      return continuar();
    } });
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao === "finalizar" && fim.desfecho, "INCERTA");
});

test("conclusão exige snapshot observado, além do JSON e turno concluído", async () => {
  for (const comSnapshot of [false, true]) {
    const { chamadas, api } = fila();
    const cp = confirmarTesteV2(checkpointTesteV2());
    await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
      executar: async ({ onEvento }) => {
        if (comSnapshot) {
          onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "b".repeat(64) });
          onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "b".repeat(64) });
        }
        onEvento({ tipo: "turno_concluido" });
        return { ...continuar(cp), desfecho: "SUCESSO" };
      } });
    const fim = chamadas.at(-1);
    assert.equal(fim?.acao === "finalizar" && fim.desfecho, comSnapshot ? "SUCESSO" : "FALHA_RECUPERAVEL");
  }
});

test("preenchimento limita a intenção e o prompt aos cinco anúncios do lote", async () => {
  const { chamadas, api } = fila();
  const base = checkpointTesteV2();
  const cp = { ...base, fase: "PREENCHER" as const, campanha: { ...base.campanha, id: "345678", capacidade: 20 },
    candidatos: Array.from({ length: 6 }, (_, i) => ({ ...base.candidatos[0], anuncioId: String(123456 + i), variantes: [{ ...base.candidatos[0].variantes[0], varianteId: String(234567 + i) }] })) };
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ prompt, onEvento }) => {
      const intencao = chamadas[0];
      assert.ok(intencao.acao === "intencao");
      assert.equal(intencao.recurso.anuncioIds.length, 5);
      assert.ok(!intencao.recurso.anuncioIds.includes("123461"));
      assert.match(prompt, /LOTE AUTORIZADO: \["123456","123457","123458","123459","123460"\]/);
      onEvento({ tipo: "turno_concluido" }); return continuar(cp);
    } });
});

test("opções explícitas de piloto limitam lote/processo sem mudar capacidade", () => {
  assert.deepEqual(configurarConsumidorV2({ NODE_ENV: "test" }), { tamanhoLote: 5, maxFasesPorProcesso: null });
  assert.deepEqual(configurarConsumidorV2({ NODE_ENV: "test", AUTOMATIZACAO_V2_TAMANHO_LOTE: "1", AUTOMATIZACAO_V2_MAX_FASES_POR_PROCESSO: "1" }), { tamanhoLote: 1, maxFasesPorProcesso: 1 });
  for (const valor of ["0", "-1", "6", "1.5", "texto"]) assert.throws(() => configurarConsumidorV2({ NODE_ENV: "test", AUTOMATIZACAO_V2_TAMANHO_LOTE: valor }));
  assert.throws(() => configurarConsumidorV2({ NODE_ENV: "test", AUTOMATIZACAO_V2_MAX_FASES_POR_PROCESSO: "101" }));
});

test("falha no ACK do hash preparado impede iniciar o CLI", async () => {
  const { chamadas, api } = fila();
  const apiSemAck: ApiWorkerV2 = async corpo => corpo.acao === "eventos" ? null : api(corpo);
  let iniciou = false;
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(), api: apiSemAck, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async () => { iniciou = true; return continuar(); } });
  assert.equal(iniciou, false);
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao === "finalizar" && fim.desfecho, "INCERTA");
  assert.equal(fim?.acao === "finalizar" && fim.encerramentoComprovado, false);
});

test("bloqueio identificado após criação iniciada não exige inventar checkpoint", async () => {
  const { chamadas, api } = fila();
  const cp = { ...checkpointTesteV2(), fase: "CRIAR" as const };
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ onEvento }) => { onEvento({ tipo: "turno_concluido" }); return { ...continuar(), desfecho: "BLOQUEADA", checkpoint: null }; } });
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao === "finalizar" && fim.desfecho, "BLOQUEADA");
});

test("operação incerta preservada força reconciliação e não registra intenção nova", async () => {
  const { chamadas, api } = fila();
  const base = checkpointTesteV2();
  const cp = { ...base, fase: "PREPARAR" as const, reconciliacaoObrigatoria: true,
    ultimaOperacaoIncerta: { idOperacao: "44444444-4444-4444-8444-444444444444", tipo: "CRIAR_OFERTA" as const, recurso: { ofertaId: null, inicio: base.campanha.inicio!, fim: base.campanha.fim!, anuncioIds: [] } } };
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ prompt, onEvento }) => { assert.match(prompt, /NÃO o efeito da operação/); onEvento({ tipo: "turno_concluido" }); return continuar(cp); } });
  assert.ok(!chamadas.some(x => x.acao === "intencao"));
});

test("falha de spawn comprovadamente pré-despacho distingue retry temporário de configuração terminal", async () => {
  for (const temporaria of [false, true]) {
    const { chamadas, api } = fila();
    const cp = { ...checkpointTesteV2(), fase: "CRIAR" as const };
    await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
      executar: async () => { throw new ImageAnalysisProviderError("SECRET_TEST", { provider: "codex-local", code: temporaria ? "PROVIDER_TEMPORARY_ERROR" : "CONFIGURATION_ERROR", retriable: temporaria,
        details: { motivo: temporaria ? "INICIALIZACAO_FALHOU" : "EXECUTAVEL_AUSENTE", processoIniciado: false } }); } });
    const fim = chamadas.at(-1);
    assert.equal(fim?.acao === "finalizar" && fim.desfecho, temporaria ? "FALHA_RECUPERAVEL" : "FALHA_FINAL");
    assert.equal(fim?.acao === "finalizar" && fim.encerramentoComprovado, true);
    const prova = chamadas.findIndex(x => x.acao === "eventos" && x.eventos.some(e => e.tipo === "processo_nao_iniciado"));
    assert.ok(prova > 0 && prova < chamadas.length - 1);
    assert.doesNotMatch(JSON.stringify(chamadas), /SECRET_TEST/);
  }
});

test("prova local de não despacho sem ACK não libera intenção mutante", async () => {
  const { chamadas, api } = fila();
  const apiSemAck: ApiWorkerV2 = async corpo => {
    const resposta = await api(corpo);
    return corpo.acao === "eventos" && corpo.eventos.some(x => x.tipo === "processo_nao_iniciado") ? null : resposta;
  };
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2({ ...checkpointTesteV2(), fase: "CRIAR" }), api: apiSemAck,
    signal: new AbortController().signal, agora: () => agoraV2,
    executar: async () => { throw new ImageAnalysisProviderError("SECRET_TEST", { provider: "codex-local", code: "PROVIDER_TEMPORARY_ERROR", retriable: true,
      details: { motivo: "INICIALIZACAO_FALHOU", processoIniciado: false } }); } });
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao === "finalizar" && fim.desfecho, "INCERTA");
  assert.equal(fim?.acao === "finalizar" && fim.encerramentoComprovado, false);
});

test("rate limit sem prova local de pré-despacho não libera intenção mutante", async () => {
  const { chamadas, api } = fila();
  const cp = { ...checkpointTesteV2(), fase: "CRIAR" as const };
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async () => { throw new ImageAnalysisProviderError("429", { provider: "codex-local", code: "RATE_LIMIT", retriable: true }); } });
  const fim = chamadas.at(-1);
  assert.equal(fim?.acao === "finalizar" && fim.desfecho, "INCERTA");
  assert.equal(fim?.acao === "finalizar" && fim.encerramentoComprovado, false);
});

test("checkpoint legado confirmado executa reconciliação antes de decidir se precisa reparar", async () => {
  const { chamadas, api } = fila();
  const cp = { ...confirmarTesteV2(checkpointTesteV2()), fase: "PREENCHER" as const };
  Reflect.deleteProperty(cp, "observacoesRemotas");
  let invocacoes = 0, faseExecutada: string | null = null;
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ trabalho, onEvento }) => {
      invocacoes++; faseExecutada = trabalho.checkpoint.fase;
      onEvento({ tipo: "turno_concluido" }); return continuar({ ...trabalho.checkpoint, fase: "PREPARAR" });
    } });
  assert.equal(invocacoes, 1);
  assert.equal(faseExecutada, "PREPARAR");
  assert.ok(!chamadas.some(x => x.acao === "intencao"));
});

test("anúncio do histórico com variante desabilitada ou incompleta volta ao lote para reparo", async () => {
  for (const motivo of ["DESABILITADO", "INCOMPLETO"] as const) {
    const { chamadas, api } = fila();
    const confirmado = confirmarTesteV2(checkpointTesteV2());
    const cp = { ...confirmado, fase: "PREENCHER" as const,
      observacoesRemotas: [{ ...confirmado.observacoesRemotas[0], estado: "PENDENTE" as const, motivo }] };
    let invocacoes = 0;
    await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
      executar: async ({ onEvento, prompt }) => {
        invocacoes++;
        assert.match(prompt, /LOTE AUTORIZADO: \["123456"\]/);
        onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "e".repeat(64) });
        onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "e".repeat(64) });
        onEvento({ tipo: "turno_concluido" }); return continuar(confirmado);
      } });
    assert.equal(invocacoes, 1);
    const intencao = chamadas[0]; assert.ok(intencao.acao === "intencao");
    assert.equal(intencao.tipo, "PREENCHER_LOTE"); assert.deepEqual(intencao.recurso.anuncioIds, ["123456"]);
    assert.equal(intencao.recurso.ofertaId, cp.campanha.id);
    const fim = chamadas.at(-1); assert.ok(fim?.acao === "finalizar");
    assert.equal(fim.desfecho, "CONTINUAR");
    assert.deepEqual(fim.checkpoint?.anunciosConfirmados, cp.anunciosConfirmados);
    assert.equal(fim.checkpoint?.observacoesRemotas[0].estado, "CONFIRMADO");
  }
});

test("alterar observação sem snapshot não persiste a invalidação nem a reconfirmação", async () => {
  for (const mutante of [false, true]) {
    const { chamadas, api } = fila();
    const confirmado = confirmarTesteV2(checkpointTesteV2());
    const pendente = { ...confirmado, fase: "PREENCHER" as const,
      observacoesRemotas: [{ ...confirmado.observacoesRemotas[0], estado: "PENDENTE" as const, motivo: "DESABILITADO" as const }] };
    const cp = mutante ? pendente : confirmado;
    await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
      executar: async ({ onEvento }) => { onEvento({ tipo: "turno_concluido" }); return continuar(mutante ? confirmado : pendente); } });
    const fim = chamadas.at(-1); assert.ok(fim?.acao === "finalizar");
    assert.equal(fim.desfecho, mutante ? "INCERTA" : "FALHA_RECUPERAVEL");
    assert.equal(fim.checkpoint, null);
  }
});

test("reconfirmação de anúncio já conhecido fora do lote é rejeitada pelo consumidor", async () => {
  const { chamadas, api } = fila();
  const base = confirmarTesteV2(checkpointTesteV2());
  const cp = { ...base, fase: "PREENCHER" as const, campanha: { ...base.campanha, capacidade: 2 },
    candidatos: [...base.candidatos, { ...base.candidatos[0], anuncioId: "123457" }],
    anunciosConfirmados: [...base.anunciosConfirmados, { ...base.anunciosConfirmados[0], anuncioId: "123457" }],
    observacoesRemotas: ["123456", "123457"].map(anuncioId => ({ anuncioId, verificadoEm: agoraV2.toISOString(), estado: "PENDENTE" as const, motivo: "DESABILITADO" as const })),
  };
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, tamanhoLote: 1, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ onEvento }) => {
      onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "e".repeat(64) });
      onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "e".repeat(64) });
      onEvento({ tipo: "turno_concluido" });
      return continuar({ ...cp, observacoesRemotas: cp.observacoesRemotas.map(o => o.anuncioId === "123457" ? { ...o, estado: "CONFIRMADO", motivo: null } : o) });
    } });
  const intencao = chamadas[0]; assert.ok(intencao.acao === "intencao"); assert.deepEqual(intencao.recurso.anuncioIds, ["123456"]);
  const fim = chamadas.at(-1); assert.ok(fim?.acao === "finalizar"); assert.equal(fim.desfecho, "INCERTA"); assert.equal(fim.checkpoint, null);
});

test("vinte anúncios pendentes conhecidos são reparados em lotes sem refresh global do histórico", async () => {
  const { chamadas, api } = fila();
  const base = confirmarTesteV2(checkpointTesteV2());
  const antiga = new Date(agoraV2.getTime() - 600_000).toISOString();
  const cp = { ...base, fase: "PREENCHER" as const, campanha: { ...base.campanha, capacidade: 20 },
    candidatos: Array.from({ length: 20 }, (_, i) => ({ ...base.candidatos[0], anuncioId: String(123456 + i) })),
    anunciosConfirmados: Array.from({ length: 20 }, (_, i) => ({ ...base.anunciosConfirmados[0], anuncioId: String(123456 + i), verificadoEm: antiga })),
    observacoesRemotas: Array.from({ length: 20 }, (_, i) => ({ anuncioId: String(123456 + i), verificadoEm: antiga, estado: "PENDENTE" as const, motivo: "INCOMPLETO" as const })),
  };
  let invocacoes = 0;
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ trabalho, onEvento }) => {
      invocacoes++; assert.equal(trabalho.checkpoint.fase, "PREENCHER");
      const lote = cp.candidatos.slice(0, 5).map(a => a.anuncioId);
      onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "e".repeat(64) });
      onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "e".repeat(64) });
      onEvento({ tipo: "turno_concluido" });
      return continuar({ ...cp,
        anunciosConfirmados: cp.anunciosConfirmados.map(a => lote.includes(a.anuncioId) ? { ...a, verificadoEm: agoraV2.toISOString() } : a),
        observacoesRemotas: cp.observacoesRemotas.map(o => lote.includes(o.anuncioId) ? { ...o, verificadoEm: agoraV2.toISOString(), estado: "CONFIRMADO", motivo: null } : o),
      });
    } });
  assert.equal(invocacoes, 1);
  const intencao = chamadas[0]; assert.ok(intencao.acao === "intencao"); assert.equal(intencao.recurso.anuncioIds.length, 5);
  const fim = chamadas.at(-1); assert.ok(fim?.acao === "finalizar"); assert.equal(fim.desfecho, "CONTINUAR");
  assert.equal(fim.checkpoint?.anunciosConfirmados.length, 20);
  assert.equal(fim.checkpoint?.observacoesRemotas.filter(o => o.estado === "CONFIRMADO").length, 5);
  assert.equal(fim.checkpoint?.observacoesRemotas.filter(o => o.estado === "PENDENTE").length, 15);
});

test("checkpoint acima do teto JSONB é recusado antes de reservar intenção ou despachar executor", async () => {
  let chamadasApi = 0, invocacoes = 0;
  await assert.rejects(consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(checkpointGrandeV2()),
    api: async () => { chamadasApi++; return null; }, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async () => { invocacoes++; return continuar(); } }), /Checkpoint.*limite/);
  assert.equal(chamadasApi, 0); assert.equal(invocacoes, 0);
});

test("saída mutante acima do teto JSONB preserva checkpoint anterior e exige reconciliação", async () => {
  const { chamadas, api } = fila();
  const base = checkpointComOrcamentoJsonbV2(256_000);
  const cp = { ...base, fase: "PREENCHER" as const };
  cp.anunciosConfirmados[0].verificadoEm = "2026-12-04T09:59:00Z";
  cp.observacoesRemotas[0] = { anuncioId: cp.candidatos[0].anuncioId, verificadoEm: "2026-12-04T09:59:00Z", estado: "PENDENTE", motivo: "DESABILITADO" };
  let invocacoes = 0;
  await consumirFaseWorkerV2({ trabalho: trabalhoTesteV2(cp), api, signal: new AbortController().signal, agora: () => agoraV2,
    executar: async ({ onEvento }) => {
      invocacoes++;
      onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "e".repeat(64) });
      onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "e".repeat(64) });
      onEvento({ tipo: "turno_concluido" });
      return continuar(checkpointComOrcamentoJsonbV2(256_001));
    } });
  assert.equal(invocacoes, 1);
  const fim = chamadas.at(-1); assert.ok(fim?.acao === "finalizar");
  assert.equal(fim.desfecho, "INCERTA"); assert.equal(fim.checkpoint, null);
});
