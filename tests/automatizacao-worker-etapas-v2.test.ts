import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkpointEtapasV2Schema, checkpointInicialEtapasV2, type CheckpointEtapasV2, type FluxoEtapasV2, type RespostaEtapasV2 } from "../src/lib/automatizacao/etapas-v2";
import { promptEtapasV2 } from "../src/lib/automatizacao/prompt-etapas-v2";
import { type OperacaoConsumidorV2, type TrabalhoEtapasV2 } from "../src/lib/automatizacao/protocolo-fluxos-v2";
import { consumirFaseEtapasV2, type ApiEtapasV2 } from "../src/lib/automatizacao/worker-etapas-v2";
import { ImageAnalysisProviderError } from "../src/services/image-analysis/ImageAnalysisProviderError";
import type { EventoSeguroCodex } from "../src/services/image-analysis/executarCodexCli";
import { aplicarResultadoImpulsionamento } from "../src/lib/automatizacao/resultado-impulsionamento";

const agora = new Date("2030-05-15T12:00:00.000Z"), data = agora.toISOString();
const id = "11111111-1111-4111-8111-111111111111";
const eventoId = "a".repeat(64);

function checkpoint(fluxo: FluxoEtapasV2 = "HABILIDADE_ETAPAS", mutante = true): CheckpointEtapasV2 {
  const base = checkpointInicialEtapasV2(fluxo, agora);
  return checkpointEtapasV2Schema.parse({ ...base, fase: "EXECUTAR", objetivo: "Executar o objetivo da habilidade",
    criteriosConclusao: ["Conferir o resultado salvo na interface"], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: data,
    plano: [{ id: "etapa-1", alvo: fluxo === "SHOPEE_IMPULSIONAMENTO" ? "12345" : "alvo-remoto-1", descricao: "Executar uma ação autorizada",
      tipo: mutante ? "MUTACAO" : "LEITURA", obrigatoria: true, estado: "PENDENTE", motivo: null, evidencia: null, confirmadoEm: null }],
    impulsionamento: fluxo === "SHOPEE_IMPULSIONAMENTO" ? {
      limite: 4, fonte: { calendario: { origem: "CALENDARIO_DIVULGACAO", mes: 5, ano: 2030, atualizadoEm: data }, pagina: 1, paginasLidas: [1], coberturaCompleta: false, esgotada: false }, vagasEsgotadas: false, vagasVerificadasEm: null,
      candidatos: [{ sku: "6629-F", estampa: "6629", saldoERP: 20, ordemERP: 0, anuncioId: "12345", estado: "PENDENTE", motivo: null, cronometroSegundos: null, verificadoEm: null }],
    } : null,
  });
}

function trabalho(cp = checkpoint()): TrabalhoEtapasV2 {
  return { execucaoId: id, reserva: id, revisao: 0, fluxo: cp.fluxo, checkpoint: cp,
    markdown: "# Habilidade real\nConferir as pendências do canal autorizado e executar apenas o necessário.", timeoutMs: 180_000,
    versoes: { tarefaId: id, tarefaNumero: 1, compartilhadaId: null, hashPrompt: "f".repeat(64), workerBuild: "build-teste", cli: "0.123.0" } };
}
function fila(opcoes: { recusarIntencao?: boolean; recusarEventos?: boolean; recusarProva?: boolean } = {}) {
  const chamadas: OperacaoConsumidorV2[] = [];
  let revisao = 0, eventos = 0;
  const api: ApiEtapasV2 = async corpo => {
    chamadas.push(corpo);
    if (corpo.acao === "intencao") {
      if (opcoes.recusarIntencao) return null;
      assert.equal(corpo.revisaoEsperada, revisao); revisao++;
    }
    if (corpo.acao === "eventos") {
      if (opcoes.recusarEventos && ++eventos > 1) return null;
      if (opcoes.recusarProva && corpo.eventos.some(e => e.tipo === "processo_nao_iniciado")) return null;
    }
    if (corpo.acao === "finalizar") { assert.equal(corpo.revisaoEsperada, revisao); revisao++; }
    return { ok: true, revisao };
  };
  return { api, chamadas };
}
function resposta(cp: CheckpointEtapasV2, desfecho: RespostaEtapasV2["desfecho"] = "CONTINUAR"): RespostaEtapasV2 {
  return { desfecho, checkpoint: cp, resultado: "Etapa conferida", resumoWhatsapp: "Rotina: etapa conferida", formularioSalvo: true, evidencia: null };
}
function conferir(onEvento: (evento: EventoSeguroCodex) => void) {
  onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: eventoId });
  onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: eventoId, duracaoMs: 10 });
}
function confirmar(cp: CheckpointEtapasV2): CheckpointEtapasV2 {
  return checkpointEtapasV2Schema.parse({ ...cp, fase: "VERIFICAR", ultimaVerificacaoEm: data,
    plano: cp.plano.map((e, i) => i === 0 ? { ...e, estado: "CONFIRMADA", evidencia: "Resultado reaberto e conferido", confirmadoEm: data } : e),
    impulsionamento: cp.impulsionamento ? { ...cp.impulsionamento, candidatos: cp.impulsionamento.candidatos.map((c, i) => i === 0 ? { ...c, estado: "CONFIRMADO", cronometroSegundos: 14_390, verificadoEm: data } : c) } : null,
  });
}
function fim(chamadas: OperacaoConsumidorV2[]) {
  const ultima = chamadas.at(-1);
  assert.ok(ultima?.acao === "finalizar");
  return ultima;
}
const signal = () => new AbortController().signal;

test("piloto salva a observação durante a fase, antes da resposta final, sem intenção de leitura", async () => {
  const f = fila(), cp = checkpoint("SHOPEE_IMPULSIONAMENTO");
  const observacao = { etapaId: "etapa-1", anuncioId: "12345", situacao: "DISPONIVEL", observadoEm: data, cronometroSegundos: null, motivo: "NENHUM" };
  await consumirFaseEtapasV2({ trabalho: { ...trabalho(cp), alvoImpulsionamento: { tipo: "CONFERIR", etapaId: "etapa-1", anuncioId: "12345" } },
    api: f.api, signal: signal(), agora: () => agora, executar: async ({ onEvento, registrarResultado, prompt }) => {
      assert.match(prompt, /progresso.registrar_resultado/);
      assert.ok(registrarResultado);
      conferir(onEvento);
      await registrarResultado(observacao);
      assert.ok(f.chamadas.some(c => c.acao === "resultado_etapa"));
      await registrarResultado(observacao);
      assert.equal(f.chamadas.filter(c => c.acao === "resultado_etapa").length, 1);
      onEvento({ tipo: "turno_concluido" });
      return observacao;
    } });
  assert.equal(f.chamadas.some(c => c.acao === "intencao"), false);
  assert.equal(fim(f.chamadas).desfecho, "CONTINUAR");
  assert.equal(fim(f.chamadas).checkpoint, null);
});

test("piloto preserva resultado parcial quando o executor é interrompido e não libera chamadas incertas", async () => {
  const f = fila(), cp = checkpoint("SHOPEE_IMPULSIONAMENTO");
  await consumirFaseEtapasV2({ trabalho: { ...trabalho(cp), alvoImpulsionamento: { tipo: "CONFERIR", etapaId: "etapa-1", anuncioId: "12345" } },
    api: f.api, signal: signal(), agora: () => agora, executar: async ({ onEvento, registrarResultado }) => {
      conferir(onEvento);
      await registrarResultado!({ etapaId: "etapa-1", anuncioId: "12345", situacao: "DISPONIVEL", observadoEm: data, cronometroSegundos: null, motivo: "NENHUM" });
      throw new Error("Interrupção depois do ACK");
    } });
  assert.equal(f.chamadas.filter(c => c.acao === "resultado_etapa").length, 1);
  assert.equal(fim(f.chamadas).desfecho, "INCERTA");
  assert.equal(fim(f.chamadas).encerramentoComprovado, false);
});

test("redutor do piloto recusa alvo, situação e tempo fora da autorização", () => {
  const cp = checkpoint("SHOPEE_IMPULSIONAMENTO"), alvo = { tipo: "CONFERIR" as const, etapaId: "etapa-1", anuncioId: "12345" };
  const r = { etapaId: alvo.etapaId, anuncioId: alvo.anuncioId, situacao: "DISPONIVEL", observadoEm: data, cronometroSegundos: null, motivo: "NENHUM" };
  assert.throws(() => aplicarResultadoImpulsionamento(cp, alvo, { ...r, anuncioId: "99999" }, agora));
  assert.throws(() => aplicarResultadoImpulsionamento(cp, alvo, { ...r, situacao: "IMPULSIONADO", cronometroSegundos: 14000 }, agora));
  assert.throws(() => aplicarResultadoImpulsionamento(cp, alvo, { ...r, observadoEm: new Date(agora.getTime()+1).toISOString() }, agora));
  assert.throws(() => aplicarResultadoImpulsionamento(cp, alvo, { ...r, checkpoint: cp }, agora));
  const ativo = aplicarResultadoImpulsionamento(cp, alvo, { ...r, situacao: "JA_ATIVO", cronometroSegundos: 14000 }, agora);
  assert.equal(ativo.checkpoint.fase, "PREPARAR");
  assert.equal(ativo.checkpoint.impulsionamento?.candidatos[0].estado, "JA_ATIVO");
  assert.equal(cp.impulsionamento?.candidatos[0].estado, "PENDENTE");
});

test("preparação genérica usa a habilidade real e persiste o plano sem regras fixas de oferta", async () => {
  const base = checkpointInicialEtapasV2("HABILIDADE_ETAPAS", agora), f = fila();
  const preparado = checkpoint();
  await consumirFaseEtapasV2({ trabalho: trabalho(base), api: f.api, signal: signal(), agora: () => agora,
    executar: async ({ prompt, onEvento, prepararDespacho }) => {
      assert.match(prompt, /Habilidade real/);
      assert.match(prompt, /Fase autorizada: PREPARAR/);
      assert.doesNotMatch(prompt, /Não use dashboard|período permanece FUTURO|Aplique exatamente 15%|Somente Shopee, loja/);
      assert.equal(prepararDespacho(), 180_000);
      conferir(onEvento); onEvento({ tipo: "turno_concluido" }); return resposta(preparado);
    } });
  assert.ok(!f.chamadas.some(c => c.acao === "intencao"));
  assert.equal(fim(f.chamadas).desfecho, "CONTINUAR");
});

test("preparação não remove a reconciliação obrigatória sem snapshot remoto", async () => {
  const f = fila();
  await consumirFaseEtapasV2({ trabalho: trabalho(checkpointInicialEtapasV2("HABILIDADE_ETAPAS", agora)), api: f.api,
    signal: signal(), agora: () => agora, executar: async ({ onEvento }) => {
      onEvento({ tipo: "turno_concluido" }); return resposta(checkpoint());
    } });
  assert.equal(fim(f.chamadas).desfecho, "FALHA_RECUPERAVEL");
  assert.equal(fim(f.chamadas).checkpoint, null);
});

test("rejeição da resposta registra campo permitido sem persistir valores privados", async () => {
  const f = fila();
  await consumirFaseEtapasV2({ trabalho: trabalho(), api: f.api, signal: signal(), agora: () => agora,
    executar: async ({ onEvento }) => {
      conferir(onEvento); onEvento({ tipo: "turno_concluido" });
      return { ...resposta(checkpoint()), resumoWhatsapp: "SECRET_TOKEN".repeat(40) };
    } });
  const eventos = f.chamadas.flatMap(c => c.acao === "eventos" ? c.eventos : []);
  assert.ok(eventos.some(e => e.tipo === "diagnostico_fase" && e.etapa === "RESPOSTA" && e.motivo === "CONTRATO_INVALIDO" && e.campos.includes("resumoWhatsapp")));
  assert.match(fim(f.chamadas).resultado, /CONTRATO_INVALIDO.*RESPOSTA.*resumoWhatsapp/);
  assert.doesNotMatch(JSON.stringify(f.chamadas), /SECRET_TOKEN/);
});

test("rejeição do checkpoint informa propriedade interna sem salvar evidência inválida", async () => {
  const f = fila(), cp = confirmar(checkpoint());
  await consumirFaseEtapasV2({ trabalho: trabalho(), api: f.api, signal: signal(), agora: () => agora,
    executar: async ({ onEvento }) => {
      conferir(onEvento); onEvento({ tipo: "turno_concluido" });
      return { ...resposta(cp), checkpoint: { ...cp, plano: cp.plano.map(p => ({ ...p, evidencia: "SECRET".repeat(200) })) } };
    } });
  assert.match(fim(f.chamadas).resultado, /checkpoint\.plano\.\[0\]\.evidencia: too_big/);
  assert.doesNotMatch(JSON.stringify(f.chamadas), /SECRET/);
  assert.equal(fim(f.chamadas).checkpoint, null);
});

test("timeout do executor tem diagnóstico específico e mantém quarentena", async () => {
  const f = fila();
  await consumirFaseEtapasV2({ trabalho: trabalho(), api: f.api, signal: signal(), agora: () => agora,
    executar: async () => { throw new ImageAnalysisProviderError("SECRET_ERRO", { code: "TIMEOUT", provider: "codex-local", retriable: true }); } });
  assert.match(fim(f.chamadas).resultado, /Diagnóstico: TIMEOUT; etapa EXECUTOR/);
  assert.equal(fim(f.chamadas).encerramentoComprovado, false);
  assert.doesNotMatch(JSON.stringify(f.chamadas), /SECRET_ERRO/);
});

test("impulsionamento registra intenção e hash antes de executar uma ação e confirmar cronômetro", async () => {
  const cp = checkpoint("SHOPEE_IMPULSIONAMENTO"), f = fila();
  let executadas = 0;
  await consumirFaseEtapasV2({ trabalho: trabalho(cp), api: f.api, signal: signal(), agora: () => agora,
    executar: async ({ prompt, trabalho: recebido, onEvento }) => {
      executadas++;
      assert.deepEqual(f.chamadas.map(c => c.acao), ["intencao", "eventos"]);
      assert.equal(recebido.revisao, 1);
      assert.ok(f.chamadas[0].acao === "intencao" && f.chamadas[0].tipo === "EXECUTAR_ETAPA");
      assert.deepEqual(f.chamadas[0].recurso, { fluxo: "SHOPEE_IMPULSIONAMENTO", etapaId: "etapa-1", chaveAlvo: "12345" });
      assert.ok(f.chamadas[1].acao === "eventos");
      assert.equal(f.chamadas[1].eventos[0].tipo === "fase_preparada" && f.chamadas[1].eventos[0].hashPromptFase, createHash("sha256").update(prompt).digest("hex"));
      assert.match(prompt, /Mais → Impulsionar Agora/); assert.match(prompt, /saldo individual/); assert.match(prompt, /código exato da estampa/);
      assert.doesNotMatch(prompt, /período permanece FUTURO|Aplique exatamente 15%/);
      conferir(onEvento); onEvento({ tipo: "turno_concluido" }); return resposta(confirmar(cp));
    } });
  assert.equal(executadas, 1);
  const final = fim(f.chamadas);
  assert.equal(final.desfecho, "CONTINUAR"); assert.equal(final.encerramentoComprovado, true);
  assert.equal(final.idOperacao, f.chamadas[0].acao === "intencao" && f.chamadas[0].idOperacao);
});

test("etapa de leitura executa sem intenção comercial e não exige janela de campanha", async () => {
  const cp = checkpoint("HABILIDADE_ETAPAS", false), f = fila();
  await consumirFaseEtapasV2({ trabalho: trabalho(cp), api: f.api, signal: signal(), agora: () => agora,
    executar: async ({ onEvento }) => { conferir(onEvento); onEvento({ tipo: "turno_concluido" }); return resposta(confirmar(cp)); } });
  assert.ok(!f.chamadas.some(c => c.acao === "intencao"));
  assert.equal(fim(f.chamadas).desfecho, "CONTINUAR");
});

test("intenção recusada impede o executor e não inventa prova de operação encerrada", async () => {
  const f = fila({ recusarIntencao: true }); let chamadasExecutor = 0;
  await assert.rejects(consumirFaseEtapasV2({ trabalho: trabalho(), api: f.api, signal: signal(), agora: () => agora,
    executar: async () => { chamadasExecutor++; return resposta(checkpoint()); } }));
  assert.equal(chamadasExecutor, 0); assert.deepEqual(f.chamadas.map(c => c.acao), ["intencao"]);
});

test("desconto/estoque de oferta não são impostos pelo prompt de impulsionamento", () => {
  const prompt = promptEtapasV2(trabalho(checkpoint("SHOPEE_IMPULSIONAMENTO")));
  assert.match(prompt, /calendario\/divulgacao\?mes=\{MES_ATUAL\}&etapa=divulgar&ordem=estoque_desc/); assert.match(prompt, /até QUATRO/); assert.match(prompt, /ZERO/);
  assert.match(prompt, /não some variantes/); assert.match(prompt, /não de candidatos examinados/);
  assert.match(prompt, /America\/Sao_Paulo/); assert.match(prompt, /mesmo se a aba já estiver aberta/);
  assert.match(prompt, /Use Atualizar/); assert.match(prompt, /Não use dashboard/);
  assert.match(prompt, /não é obrigatório clicar em Atualizar/);
  assert.match(prompt, /Se o clique retornar timeout, não o repita/);
  assert.match(prompt, /Estoque e ordem consultados em/);
  assert.match(prompt, /Se o mês mudou durante a retomada/);
  assert.match(prompt, /preserve confirmações, intenções e o limite/);
  assert.match(prompt, /NUNCA use Anunciar/); assert.match(prompt, /cronômetro/);
  assert.doesNotMatch(prompt, /preço original ×0,85|estoque de campanha min|Use somente o calendário/);
});

test("fonte vencida é renovada preservando vínculo pendente e impulsionamento confirmado", async () => {
  const base = confirmar(checkpoint("SHOPEE_IMPULSIONAMENTO"));
  assert.ok(base.impulsionamento);
  const instante = new Date(agora.getTime() + 420_000), atual = instante.toISOString();
  const cp = checkpointEtapasV2Schema.parse({ ...base, fase: "PREPARAR", reconciliacaoObrigatoria: true,
    plano: [...base.plano, { ...base.plano[0], id: "etapa-2", alvo: "67890", estado: "PENDENTE", evidencia: null, confirmadoEm: null }],
    impulsionamento: { ...base.impulsionamento, candidatos: [...base.impulsionamento.candidatos,
      { ...base.impulsionamento.candidatos[0], sku: "6630-F", estampa: "6630", anuncioId: "67890", ordemERP: 1, estado: "PENDENTE", cronometroSegundos: null, verificadoEm: null }] },
  });
  assert.ok(cp.impulsionamento?.fonte.calendario);
  const renovado = checkpointEtapasV2Schema.parse({ ...cp, fase: "EXECUTAR", reconciliacaoObrigatoria: false,
    ultimaVerificacaoEm: atual,
    plano: [...cp.plano, { id: "calendario:revalidacao:0", alvo: "calendario-de-maio", tipo: "LEITURA", estado: "CONFIRMADA", obrigatoria: true,
      descricao: "Revalidar fonte", evidencia: "Tabela atualizada; prioridade preservada", motivo: null, confirmadoEm: atual }],
    impulsionamento: { ...cp.impulsionamento, fonte: { ...cp.impulsionamento.fonte,
      calendario: { ...cp.impulsionamento.fonte.calendario, atualizadoEm: atual } } },
  });
  const f = fila();
  await consumirFaseEtapasV2({ trabalho: trabalho(cp), api: f.api, signal: signal(), agora: () => instante,
    executar: async ({ prompt, onEvento }) => {
      assert.match(prompt, /RETOMADA COM VÍNCULOS SALVOS/);
      assert.match(prompt, /Não repita as buscas na Shopee/);
      assert.match(prompt, /calendario:revalidacao:0/);
      conferir(onEvento); onEvento({ tipo: "turno_concluido" }); return resposta(renovado);
    } });
  const salvo = fim(f.chamadas);
  assert.equal(salvo.desfecho, "CONTINUAR");
  const persistido = checkpointEtapasV2Schema.parse(salvo.checkpoint);
  assert.deepEqual(persistido.impulsionamento?.candidatos, cp.impulsionamento.candidatos);
  assert.deepEqual(persistido.plano.slice(0, 2), cp.plano);
  assert.ok(!f.chamadas.some(c => c.acao === "intencao"));
  assert.doesNotMatch(promptEtapasV2(trabalho(renovado)), /RETOMADA COM VÍNCULOS SALVOS/);
});

test("confirmação de impulsionamento sem cronômetro ou sem snapshot fica incerta", async () => {
  for (const semCronometro of [false, true]) {
    const cp = checkpoint("SHOPEE_IMPULSIONAMENTO"), f = fila();
    const proximo = confirmar(cp);
    if (semCronometro && proximo.fluxo === "SHOPEE_IMPULSIONAMENTO") proximo.impulsionamento.candidatos[0].cronometroSegundos = null;
    await consumirFaseEtapasV2({ trabalho: trabalho(cp), api: f.api, signal: signal(), agora: () => agora,
      executar: async ({ onEvento }) => { if (semCronometro) conferir(onEvento); onEvento({ tipo: "turno_concluido" }); return resposta(proximo); } });
    assert.equal(fim(f.chamadas).desfecho, "INCERTA");
  }
});

test("uma fase não pode confirmar duas etapas nem finalizar antes da verificação", async () => {
  for (const finalizarCedo of [false, true]) {
    const cp = checkpoint(), f = fila();
    cp.plano.push({ ...cp.plano[0], id: "etapa-2", alvo: "alvo-remoto-2" });
    const proximo = confirmar(cp);
    if (finalizarCedo) proximo.plano[1] = { ...proximo.plano[1], obrigatoria: false, estado: "DESCARTADA", motivo: "Sem necessidade", evidencia: "Conferido", confirmadoEm: data };
    else proximo.plano[1] = { ...proximo.plano[1], estado: "CONFIRMADA", evidencia: "Conferido", confirmadoEm: data };
    await consumirFaseEtapasV2({ trabalho: trabalho(cp), api: f.api, signal: signal(), agora: () => agora,
      executar: async ({ onEvento }) => { conferir(onEvento); onEvento({ tipo: "turno_concluido" }); return resposta(proximo, finalizarCedo ? "SUCESSO" : "CONTINUAR"); } });
    assert.equal(fim(f.chamadas).desfecho, "INCERTA");
  }
});

test("vagas esgotadas verificadas encerram impulsionamento normalmente com zero novas ações", async () => {
  const cp = checkpoint("SHOPEE_IMPULSIONAMENTO"), f = fila();
  assert.ok(cp.fluxo === "SHOPEE_IMPULSIONAMENTO");
  cp.fase = "VERIFICAR"; cp.impulsionamento.vagasEsgotadas = true; cp.impulsionamento.vagasVerificadasEm = data;
  await consumirFaseEtapasV2({ trabalho: trabalho(cp), api: f.api, signal: signal(), agora: () => agora,
    executar: async ({ onEvento }) => { conferir(onEvento); onEvento({ tipo: "turno_concluido" }); return resposta(cp, "SUCESSO"); } });
  assert.ok(!f.chamadas.some(c => c.acao === "intencao"));
  assert.equal(fim(f.chamadas).desfecho, "SUCESSO");
  assert.equal(fim(f.chamadas).encerramentoComprovado, true);
});

test("sucesso exige snapshot nesta fase de verificação", async () => {
  const cp = confirmar(checkpoint()), f = fila();
  await consumirFaseEtapasV2({ trabalho: trabalho(cp), api: f.api, signal: signal(), agora: () => agora,
    executar: async ({ onEvento }) => { onEvento({ tipo: "turno_concluido" }); return resposta(cp, "SUCESSO"); } });
  assert.equal(fim(f.chamadas).desfecho, "FALHA_RECUPERAVEL");
});

test("ACKs consomem o orçamento e o guard revalida imediatamente antes do despacho", async () => {
  const f = fila(); let instante = agora.getTime(), invocacoes = 0;
  await consumirFaseEtapasV2({ trabalho: { ...trabalho(), timeoutMs: 30_000 }, signal: signal(), agora: () => new Date(instante),
    api: async corpo => { if (corpo.acao === "intencao" || corpo.acao === "eventos") instante += 12_000; return f.api(corpo); },
    executar: async () => { invocacoes++; return resposta(checkpoint()); } });
  assert.equal(invocacoes, 0);
  assert.ok(f.chamadas.some(c => c.acao === "eventos" && c.eventos.some(e => e.tipo === "processo_nao_iniciado")));
  assert.equal(fim(f.chamadas).desfecho, "FALHA_RECUPERAVEL");
  assert.equal(fim(f.chamadas).encerramentoComprovado, true);
});

test("preparação assíncrona deve consultar o guard e não despacha após esgotar o orçamento", async () => {
  const f = fila(); let instante = agora.getTime(), processosIniciados = 0;
  await consumirFaseEtapasV2({ trabalho: { ...trabalho(), timeoutMs: 30_000 }, api: f.api, signal: signal(), agora: () => new Date(instante),
    executar: async ({ prepararDespacho }) => { await Promise.resolve(); instante += 25_000; prepararDespacho(); processosIniciados++; return resposta(checkpoint()); } });
  assert.equal(processosIniciados, 0); assert.equal(fim(f.chamadas).desfecho, "FALHA_RECUPERAVEL");
});

function verificarProvaEstadoDesatualizado(chamadas: OperacaoConsumidorV2[]) {
  const eventos = chamadas.flatMap(c => c.acao === "eventos" ? c.eventos : []);
  assert.equal(eventos.filter(e => e.tipo === "fase_preparada").length, 1);
  assert.ok(eventos.some(e => e.tipo === "fase_preparada" && e.fase === "EXECUTAR"));
  assert.deepEqual(eventos.filter(e => e.tipo === "processo_nao_iniciado"), [{ tipo: "processo_nao_iniciado", processoIniciado: false, motivo: "ESTADO_DESATUALIZADO_ANTES_DESPACHO" }]);
  assert.ok(!eventos.some(e => e.tipo === "ferramenta_iniciada" || e.tipo === "ferramenta_concluida" || e.tipo === "turno_concluido"));
  const final = fim(chamadas);
  assert.equal(final.desfecho, "FALHA_RECUPERAVEL"); assert.equal(final.encerramentoComprovado, true); assert.equal(final.checkpoint, null);
  assert.match(final.resultado, /reconcilie em PREPARAR/);
}

test("preparação já expirada registra fase e não despacho sem intenção, executor ou quarentena", async () => {
  for (const fluxo of ["HABILIDADE_ETAPAS", "SHOPEE_IMPULSIONAMENTO"] as const) {
    const cp = checkpoint(fluxo), f = fila();
    cp.ultimaVerificacaoEm = new Date(agora.getTime() - 300_001).toISOString();
    const original = structuredClone(cp); let invocacoes = 0;
    await consumirFaseEtapasV2({ trabalho: trabalho(cp), api: f.api, signal: signal(), agora: () => agora,
      executar: async () => { invocacoes++; throw new Error("Não deve despachar"); } });
    assert.equal(invocacoes, 0); assert.ok(!f.chamadas.some(c => c.acao === "intencao"));
    assert.deepEqual(f.chamadas.map(c => c.acao), ["eventos", "eventos", "finalizar"]);
    verificarProvaEstadoDesatualizado(f.chamadas); assert.equal(fim(f.chamadas).idOperacao, null); assert.deepEqual(cp, original);
  }
});

test("leitura que expira após ACK da intenção interrompe antes de invocar o executor", async () => {
  const cp = checkpoint(), f = fila(); let instante = agora.getTime(), invocacoes = 0;
  cp.ultimaVerificacaoEm = new Date(instante - 299_000).toISOString();
  await consumirFaseEtapasV2({ trabalho: trabalho(cp), signal: signal(), agora: () => new Date(instante),
    api: async corpo => { const ack = await f.api(corpo); if (corpo.acao === "intencao") instante += 2_000; return ack; },
    executar: async () => { invocacoes++; throw new Error("Não deve despachar"); } });
  assert.equal(invocacoes, 0); verificarProvaEstadoDesatualizado(f.chamadas);
  const intencao = f.chamadas.find(c => c.acao === "intencao"); assert.ok(intencao?.acao === "intencao");
  assert.equal(fim(f.chamadas).idOperacao, intencao.idOperacao);
});

test("leitura que expira durante I/O local impede o spawn com prova tipada de não despacho", async () => {
  const cp = checkpoint("SHOPEE_IMPULSIONAMENTO"), f = fila(); let instante = agora.getTime(), invocacoes = 0, processos = 0;
  cp.ultimaVerificacaoEm = new Date(instante - 299_000).toISOString();
  await consumirFaseEtapasV2({ trabalho: trabalho(cp), api: f.api, signal: signal(), agora: () => new Date(instante),
    executar: async ({ prepararDespacho }) => {
      invocacoes++; await Promise.resolve(); instante += 2_000;
      prepararDespacho(); processos++; throw new Error("Não deve iniciar processo");
    } });
  assert.equal(invocacoes, 1); assert.equal(processos, 0); verificarProvaEstadoDesatualizado(f.chamadas);
});

test("não despacho comprovado é recuperável; falha de persistência dessa prova exige quarentena", async () => {
  for (const recusarProva of [false, true]) {
    const f = fila({ recusarProva });
    await consumirFaseEtapasV2({ trabalho: trabalho(), api: f.api, signal: signal(), agora: () => agora,
      executar: async () => { throw new ImageAnalysisProviderError("privado", { provider: "codex-local", code: "PROVIDER_TEMPORARY_ERROR", retriable: true,
        details: { processoIniciado: false, motivo: "INICIALIZACAO_FALHOU" } }); } });
    assert.equal(fim(f.chamadas).desfecho, recusarProva ? "INCERTA" : "FALHA_RECUPERAVEL");
    assert.equal(fim(f.chamadas).encerramentoComprovado, !recusarProva);
    assert.doesNotMatch(fim(f.chamadas).resultado, /privado/);
  }
});

test("timeout do CLI sem prova de não despacho e ferramenta em voo preservam estado incerto", async () => {
  for (const ferramentaEmVoo of [false, true]) {
    const f = fila();
    await consumirFaseEtapasV2({ trabalho: trabalho(), api: f.api, signal: signal(), agora: () => agora,
      executar: async ({ onEvento }) => {
        if (ferramentaEmVoo) {
          onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_click", itemId: eventoId });
          onEvento({ tipo: "turno_concluido" }); return resposta(checkpoint());
        }
        throw new ImageAnalysisProviderError("privado", { provider: "codex-local", code: "TIMEOUT", retriable: true });
      } });
    assert.equal(fim(f.chamadas).desfecho, "INCERTA");
    assert.equal(fim(f.chamadas).encerramentoComprovado, false);
  }
});

test("sem etapa pendente executa somente leitura com prova de turno antes da conferência final", async () => {
  const cp = confirmar(checkpoint()), f = fila(); cp.fase = "EXECUTAR";
  let despachos = 0;
  await consumirFaseEtapasV2({ trabalho: trabalho(cp), api: f.api, signal: signal(), agora: () => agora,
    executar: async ({ prompt, onEvento }) => {
      despachos++;
      assert.match(prompt, /ETAPA AUTORIZADA NESTA CHAMADA: null/);
      assert.match(prompt, /NENHUMA ETAPA ESTÁ AUTORIZADA PARA AÇÃO/);
      conferir(onEvento); onEvento({ tipo: "turno_concluido" });
      return resposta({ ...cp, fase: "VERIFICAR" });
    } });
  assert.equal(despachos, 1);
  assert.ok(!f.chamadas.some(c => c.acao === "intencao"));
  assert.ok(f.chamadas[0].acao === "eventos" && f.chamadas[0].eventos[0].tipo === "fase_preparada" && f.chamadas[0].eventos[0].fase === "EXECUTAR");
  assert.ok(f.chamadas.some(c => c.acao === "eventos" && c.eventos.some(e => e.tipo === "turno_concluido")));
  const final = fim(f.chamadas); assert.equal(final.desfecho, "CONTINUAR"); assert.equal(final.checkpoint?.fase, "VERIFICAR");
});

test("sinal já cancelado e fluxo divergente não despacham nem escrevem", async () => {
  const f = fila(), fim = new AbortController(); fim.abort();
  assert.equal(await consumirFaseEtapasV2({ trabalho: trabalho(), api: f.api, signal: fim.signal, executar: async () => null }), null);
  const invalido = { ...trabalho(), fluxo: "SHOPEE_IMPULSIONAMENTO" as const };
  await assert.rejects(consumirFaseEtapasV2({ trabalho: invalido, api: f.api, signal: signal(), executar: async () => null }));
  assert.deepEqual(f.chamadas, []);
});
