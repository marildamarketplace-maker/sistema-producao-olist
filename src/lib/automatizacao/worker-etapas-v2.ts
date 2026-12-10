import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { aplicarResultadoImpulsionamento, resultadoImpulsionamentoSchema, schemaResultadoImpulsionamento } from "./resultado-impulsionamento";
import { ZodError } from "zod";
import { diagnosticarCheckpoint } from "./diagnostico-checkpoint";
import { ImageAnalysisProviderError } from "@/services/image-analysis/ImageAnalysisProviderError";
import type { EventoSeguroCodex } from "@/services/image-analysis/executarCodexCli";
import {
  alterouEstadoRemotoEtapasV2, etapaPendenteV2, faseAtualEtapasV2, faseMutanteEtapasV2,
  jsonSchemaRespostaEtapasV2, respostaEtapasV2Schema, validarConclusaoEtapasV2,
  validarIntencaoEtapasV2, validarTransicaoEtapasV2, type RespostaEtapasV2,
} from "./etapas-v2";
import { promptEtapasV2 } from "./prompt-etapas-v2";
import {
  operacaoConsumidorV2Schema, trabalhoEtapasV2Schema,
  type OperacaoConsumidorV2, type TrabalhoEtapasV2,
} from "./protocolo-fluxos-v2";
import { LIMITES_V2, diagnosticoFaseV2Schema, processoNaoIniciadoV2Schema, respostaMutacaoV2Schema, type ProvaProcessoNaoIniciadoV2 } from "./protocolo-v2";

export type ApiEtapasV2 = (corpo: OperacaoConsumidorV2, timeoutMs?: number) => Promise<unknown>;
export type ExecutarEtapaV2 = (opcoes: {
  trabalho: TrabalhoEtapasV2; prompt: string; schema: object;
  signal: AbortSignal; onEvento: (evento: EventoSeguroCodex) => void;
  prepararDespacho: () => number;
  registrarResultado?: (resultado: unknown) => Promise<{ ok: true }>;
}) => Promise<unknown>;

class PrazoDespachoEtapasEsgotado extends Error {}
class EstadoDesatualizadoAntesDespacho extends Error {}

/** Executa uma fase da habilidade; o chamador mantém a lease e a fila mantém o orçamento. */
export async function consumirFaseEtapasV2(opcoes: {
  trabalho: TrabalhoEtapasV2; api: ApiEtapasV2; executar: ExecutarEtapaV2;
  signal: AbortSignal; agora?: () => Date; novaOperacao?: () => string;
}) {
  const trabalho = trabalhoEtapasV2Schema.parse(opcoes.trabalho);
  const agora = opcoes.agora ?? (() => new Date());
  const prazo = agora().getTime() + trabalho.timeoutMs;
  const fase = faseAtualEtapasV2(trabalho.checkpoint);
  const etapa = fase === "EXECUTAR" ? etapaPendenteV2(trabalho.checkpoint) : undefined;
  const mutante = trabalho.alvoImpulsionamento ? trabalho.alvoImpulsionamento.tipo === "IMPULSIONAR" : faseMutanteEtapasV2(trabalho.checkpoint);
  const canal = trabalho.fluxo === "SHOPEE_IMPULSIONAMENTO" ? "Shopee" : "Rotina";
  let revisao = trabalho.revisao;
  let idOperacao: string | null = null;
  const enviar = async (corpo: OperacaoConsumidorV2) => respostaMutacaoV2Schema.parse(await opcoes.api(operacaoConsumidorV2Schema.parse(corpo)));
  const finalizar = (resposta: RespostaEtapasV2, encerramentoComprovado: boolean) => enviar({
    protocolo: 2, acao: "finalizar", reserva: trabalho.reserva, revisaoEsperada: revisao,
    idOperacao, encerramentoComprovado, desfecho: resposta.desfecho,
    checkpoint: trabalho.alvoImpulsionamento ? null : resposta.checkpoint, resultado: resposta.resultado, resumoWhatsapp: resposta.resumoWhatsapp,
  }).then(retorno => ({ desfecho: resposta.desfecho, ...retorno }));
  if (opcoes.signal.aborted) return null;
  const recurso = etapa ? { fluxo: trabalho.fluxo, etapaId: etapa.id, chaveAlvo: etapa.alvo } : undefined;
  let estadoInicialDesatualizado = false;
  if (mutante && recurso) {
    // Falha nesta guarda é local: ainda não existe intenção nem processo despachado.
    // Registra-se a fase e a prova abaixo, sem perder a lease por uma exceção solta.
    try { validarIntencaoEtapasV2(trabalho.checkpoint, recurso, agora()); }
    catch { estadoInicialDesatualizado = true; }
    if (!estadoInicialDesatualizado) {
      idOperacao = (opcoes.novaOperacao ?? randomUUID)();
      const ack = await enviar({ protocolo: 2, acao: "intencao", reserva: trabalho.reserva,
        revisaoEsperada: revisao, idOperacao, tipo: "EXECUTAR_ETAPA", recurso });
      revisao = ack.revisao;
    }
  }

  const emVoo = new Set<string>();
  let turnoConcluido = false, fluxoInvalido = false, erroPersistencia = false;
  let quantidadeEventos = 0, snapshotConcluido = false;
  const eventos: EventoSeguroCodex[] = [];
  let pendente = Promise.resolve();
  const fim = new AbortController();
  const signal = AbortSignal.any([opcoes.signal, fim.signal]);
  const prepararDespacho = () => {
    signal.throwIfAborted();
    if (estadoInicialDesatualizado) throw new EstadoDesatualizadoAntesDespacho();
    if (mutante && recurso) {
      try { validarIntencaoEtapasV2(trabalho.checkpoint, recurso, agora()); }
      catch { throw new EstadoDesatualizadoAntesDespacho(); }
    }
    const restante = Math.min(trabalho.timeoutMs, prazo - agora().getTime());
    if (restante < 10_000) throw new PrazoDespachoEtapasEsgotado();
    return restante;
  };
  const flush = () => {
    if (!eventos.length) return pendente;
    const lote = eventos.splice(0, LIMITES_V2.eventosPorLote);
    pendente = pendente.then(async () => {
      if (erroPersistencia) return;
      await enviar({ protocolo: 2, acao: "eventos", reserva: trabalho.reserva, eventos: lote });
    }).catch(() => { erroPersistencia = true; fim.abort(); });
    return pendente;
  };
  const onEvento = (evento: EventoSeguroCodex) => {
    if (++quantidadeEventos >= LIMITES_V2.eventosPorFase) throw new Error("Limite de eventos da fase.");
    evento = { ...evento, sequencia: quantidadeEventos };
    if (evento.tipo === "fluxo_invalido") { fluxoInvalido = true; fim.abort(); }
    if (evento.tipo === "turno_concluido") turnoConcluido = true;
    if (evento.tipo === "ferramenta_iniciada") {
      if (evento.itemId) emVoo.add(evento.itemId); else fluxoInvalido = true;
    }
    if (["ferramenta_concluida", "ferramenta_falhou"].includes(evento.tipo)) {
      if (evento.itemId) emVoo.delete(evento.itemId); else fluxoInvalido = true;
    }
    if (evento.tipo === "ferramenta_concluida" && evento.ferramenta === "browser_snapshot") snapshotConcluido = true;
    eventos.push(evento);
    if (quantidadeEventos === 1 || eventos.length >= LIMITES_V2.eventosPorLote) void flush();
  };
  const timer = setInterval(() => { void flush(); }, 15_000);
  timer.unref();
  let resposta: RespostaEtapasV2 | undefined;
  let terminou = false, executorInvocado = false;
  let falhaAntesDespacho: "FALHA_RECUPERAVEL" | "FALHA_FINAL" | null = null;
  let provaNaoIniciado: ProvaProcessoNaoIniciadoV2 | null = null;
  let etapaDiagnostico: "EXECUTOR" | "RESPOSTA" | "TRANSICAO" | "CONCLUSAO" = "EXECUTOR";
  let diagnostico: ReturnType<typeof diagnosticoFaseV2Schema.parse> | undefined;
  let parcial: ReturnType<typeof aplicarResultadoImpulsionamento> | undefined;
  let salvando = Promise.resolve();
  const registrarResultado = async (entrada: unknown) => {
    const r = resultadoImpulsionamentoSchema.parse(entrada);
    const salvar = async () => {
      if (!trabalho.alvoImpulsionamento) throw new Error("Resultado compacto fora do piloto.");
      if (parcial) {
        if (!isDeepStrictEqual(parcial.observacao, r)) throw new Error("Outro resultado já foi salvo.");
        return;
      }
      const aplicado = aplicarResultadoImpulsionamento(trabalho.checkpoint, trabalho.alvoImpulsionamento, r, agora());
      while (eventos.length) await flush();
      await pendente;
      if (erroPersistencia) throw new Error("Eventos sem confirmação.");
      const ack = await enviar({ protocolo: 2, acao: "resultado_etapa", reserva: trabalho.reserva, revisaoEsperada: revisao, idOperacao, observacao: r });
      revisao = ack.revisao;
      parcial = aplicado;
    };
    const operacao = salvando.then(salvar);
    salvando = operacao.catch(() => {});
    await operacao;
    return { ok: true as const };
  };
  const respostaParcial = (): RespostaEtapasV2 => {
    if (!parcial) throw new Error("Resultado ausente.");
    return { desfecho: parcial.desfecho, checkpoint: parcial.checkpoint, resultado: parcial.resultado,
      resumoWhatsapp: parcial.resultado, formularioSalvo: true, evidencia: null };
  };
  try {
    const trabalhoFase = { ...trabalho, revisao, checkpoint: { ...trabalho.checkpoint, fase } };
    const prompt = promptEtapasV2(trabalhoFase);
    await enviar({ protocolo: 2, acao: "eventos", reserva: trabalho.reserva,
      eventos: [{ tipo: "fase_preparada", fase, hashPromptFase: createHash("sha256").update(prompt).digest("hex") }] });
    trabalhoFase.timeoutMs = prepararDespacho();
    executorInvocado = true;
    const dado = await opcoes.executar({ trabalho: trabalhoFase, prompt,
      schema: trabalho.alvoImpulsionamento ? schemaResultadoImpulsionamento() : jsonSchemaRespostaEtapasV2(), signal, onEvento, prepararDespacho,
      ...(trabalho.alvoImpulsionamento ? { registrarResultado } : {}) });
    terminou = true;
    etapaDiagnostico = "RESPOSTA";
    if (trabalho.alvoImpulsionamento) {
      await registrarResultado(dado);
      resposta = respostaParcial();
    } else resposta = respostaEtapasV2Schema.parse(dado);
    etapaDiagnostico = "TRANSICAO";
    if (resposta.checkpoint) {
      validarTransicaoEtapasV2(trabalho.checkpoint, resposta.checkpoint, agora());
      if (trabalho.checkpoint.reconciliacaoObrigatoria && !resposta.checkpoint.reconciliacaoObrigatoria && !snapshotConcluido) throw new Error("Reconciliação sem snapshot nesta fase.");
      if (alterouEstadoRemotoEtapasV2(trabalho.checkpoint, resposta.checkpoint) && !snapshotConcluido) throw new Error("Estado remoto sem snapshot nesta fase.");
      if (fase === "EXECUTAR") {
        for (const anterior of trabalho.checkpoint.plano) {
          if (anterior.id !== etapa?.id && JSON.stringify(anterior) !== JSON.stringify(resposta.checkpoint.plano.find(p => p.id === anterior.id))) throw new Error("Alteração fora da etapa autorizada.");
        }
      }
      if (trabalho.checkpoint.ultimaOperacaoIncerta && !resposta.checkpoint.ultimaOperacaoIncerta && !snapshotConcluido) throw new Error("Reconciliação sem snapshot remoto.");
    }
    etapaDiagnostico = "CONCLUSAO";
    validarConclusaoEtapasV2(resposta, agora());
    if (["SUCESSO", "SEM_TRABALHO"].includes(resposta.desfecho) && (fase !== "VERIFICAR" || !snapshotConcluido)) throw new Error("Conclusão exige fase final e snapshot real.");
  } catch (erro) {
    const camposPermitidos = ["checkpoint", "desfecho", "resultado", "resumoWhatsapp", "formularioSalvo", "evidencia", "resposta"] as const;
    const campos = erro instanceof ZodError
      ? camposPermitidos.filter(c => erro.issues.some(i => (i.path[0] ?? "resposta") === c)) : [];
    diagnostico = diagnosticoFaseV2Schema.parse({ tipo: "diagnostico_fase", etapa: etapaDiagnostico,
      motivo: signal.aborted ? "INTERROMPIDA" : erro instanceof ImageAnalysisProviderError && erro.code === "TIMEOUT" ? "TIMEOUT"
        : erro instanceof ZodError ? "CONTRATO_INVALIDO" : etapaDiagnostico === "EXECUTOR" ? "FALHA_EXECUTOR" : "REGRA_INVALIDA", campos,
      ...(erro instanceof ZodError ? { validacoes: diagnosticarCheckpoint(erro) } : {}) });
    if ((erro instanceof PrazoDespachoEtapasEsgotado || erro instanceof EstadoDesatualizadoAntesDespacho) && quantidadeEventos === 0) {
      falhaAntesDespacho = "FALHA_RECUPERAVEL";
      provaNaoIniciado = { tipo: "processo_nao_iniciado", processoIniciado: false,
        motivo: erro instanceof EstadoDesatualizadoAntesDespacho ? "ESTADO_DESATUALIZADO_ANTES_DESPACHO" : "PRAZO_ESGOTADO_ANTES_DESPACHO" };
    } else if (erro instanceof ImageAnalysisProviderError && erro.provider === "codex-local" && executorInvocado && quantidadeEventos === 0) {
      const detalhes = erro.details;
      const prova = processoNaoIniciadoV2Schema.safeParse({ tipo: "processo_nao_iniciado", processoIniciado: false,
        motivo: detalhes && typeof detalhes === "object" && "motivo" in detalhes ? detalhes.motivo : undefined });
      if (detalhes && typeof detalhes === "object" && "processoIniciado" in detalhes && detalhes.processoIniciado === false && prova.success) {
        if (erro.code === "PROVIDER_TEMPORARY_ERROR" && erro.retriable) falhaAntesDespacho = "FALHA_RECUPERAVEL";
        if (erro.code === "CONFIGURATION_ERROR") falhaAntesDespacho = "FALHA_FINAL";
        if (falhaAntesDespacho) provaNaoIniciado = prova.data;
      }
    }
    resposta = undefined;
  } finally {
    clearInterval(timer);
    while (eventos.length) await flush();
    await pendente;
    await salvando;
  }
  if (diagnostico && !falhaAntesDespacho && !erroPersistencia) {
    try { await enviar({ protocolo: 2, acao: "eventos", reserva: trabalho.reserva, eventos: [diagnostico] }); }
    catch { erroPersistencia = true; }
  }
  if (falhaAntesDespacho && provaNaoIniciado && !erroPersistencia && !fluxoInvalido && !emVoo.size && !signal.aborted) {
    try { await enviar({ protocolo: 2, acao: "eventos", reserva: trabalho.reserva, eventos: [provaNaoIniciado] }); }
    catch { return finalizar({ desfecho: "INCERTA", checkpoint: null, formularioSalvo: false, evidencia: null,
      resultado: "A prova de não despacho não foi registrada. Preserve o progresso e reconcilie antes de novas ações.",
      resumoWhatsapp: `⚠️ ${canal}: prova de não despacho sem confirmação; escritas suspensas.` }, false); }
    const estadoDesatualizado = provaNaoIniciado.motivo === "ESTADO_DESATUALIZADO_ANTES_DESPACHO";
    return finalizar({ desfecho: falhaAntesDespacho, checkpoint: null, formularioSalvo: true, evidencia: null,
      resultado: estadoDesatualizado ? "A preparação local da etapa deixou de permitir uma escrita segura antes do despacho. Nenhum processo ou ferramenta iniciou. Preserve o checkpoint e reconcilie em PREPARAR antes de retomar." : "O CLI não iniciou e nenhuma ferramenta foi despachada. Corrija o impedimento local; retomada preserva o progresso e exige reconciliação.",
      resumoWhatsapp: estadoDesatualizado ? `⚠️ ${canal}: leitura desatualizada antes do despacho; reconciliação pendente.` : falhaAntesDespacho === "FALHA_RECUPERAVEL" ? `⚠️ ${canal}: falha local antes do despacho; retomada limitada.` : `❌ ${canal}: CLI não iniciou; confira instalação e permissões.` }, true);
  }
  const encerramentoComprovado = terminou && turnoConcluido && !fluxoInvalido && !emVoo.size && !erroPersistencia && !signal.aborted;
  if (!resposta && parcial && encerramentoComprovado) resposta = respostaParcial();
  if (!encerramentoComprovado || !resposta) {
    const incerta = mutante || emVoo.size > 0 || fluxoInvalido || erroPersistencia || !turnoConcluido;
    return finalizar({ desfecho: incerta ? "INCERTA" : "FALHA_RECUPERAVEL", checkpoint: null,
      resultado: (incerta ? "Fase interrompida ou sem prova de encerramento das ferramentas. Não repita ações; preserve o alvo e reconcilie o estado remoto." : "A resposta da fase não passou no contrato; reconcilie o estado remoto antes de retomar.") +
        (diagnostico ? ` Diagnóstico: ${diagnostico.motivo}; etapa ${diagnostico.etapa}${diagnostico.campos.length ? `; campos ${diagnostico.campos.join(", ")}` : ""}${diagnostico.validacoes?.length ? `; validações ${diagnostico.validacoes.slice(0, 3).map(v => `${v.caminho}: ${v.codigo}`).join(", ")}` : ""}.` : ""),
      resumoWhatsapp: incerta ? `⚠️ ${canal}: resultado incerto; escritas suspensas para reconciliação.` : `⚠️ ${canal}: falha de contrato; reconciliação pendente.`,
      evidencia: null, formularioSalvo: false }, encerramentoComprovado);
  }
  if (!resposta.formularioSalvo) return finalizar({ ...resposta, desfecho: "INCERTA", checkpoint: null }, false);
  return finalizar(resposta, encerramentoComprovado);
}
