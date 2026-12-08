import { createHash, randomUUID } from "node:crypto";
import { type EventoSeguroCodex } from "@/services/image-analysis/executarCodexCli";
import { ImageAnalysisProviderError } from "@/services/image-analysis/ImageAnalysisProviderError";
import { promptFaseV2 } from "./prompt-v2";
import {
  LIMITES_V2, faseMutanteV2, jsonSchemaRespostaFaseV2, operacaoWorkerV2Schema, processoNaoIniciadoV2Schema, respostaFaseV2Schema,
  respostaMutacaoV2Schema, trabalhoV2Schema, validarConclusaoFaseV2, validarTransicaoCheckpointV2,
  verificarPrazoEscritaV2, type OperacaoWorkerV2, type TrabalhoV2, type RespostaFaseV2, type ProvaProcessoNaoIniciadoV2,
  anunciosPendentesV2, anunciosAlteradosV2, faseExecucaoV2,
} from "./protocolo-v2";

export type ApiWorkerV2 = (corpo: OperacaoWorkerV2, timeoutMs?: number) => Promise<unknown>;
type ExecutarFase = (opcoes: {
  trabalho: TrabalhoV2; prompt: string; schema: ReturnType<typeof jsonSchemaRespostaFaseV2>;
  signal: AbortSignal; onEvento: (evento: EventoSeguroCodex) => void;
  /** Revalidar após a preparação assíncrona e usar o retorno no timeout do spawn. */
  prepararDespacho: () => number;
}) => Promise<unknown>;

class PrazoDespachoEsgotadoV2 extends Error {}

export function resolverTokenWorkerV2(source: NodeJS.ProcessEnv = process.env) {
  const proprio = source.AUTOMATIZACAO_V2_WORKER_TOKEN;
  if (proprio?.trim()) return proprio;
  const compartilhado = source.AUTOMATIZACAO_WORKER_TOKEN;
  return compartilhado?.trim() ? compartilhado : undefined;
}

export function configurarConsumidorV2(source: NodeJS.ProcessEnv = process.env) {
  const inteiro = (valor: string | undefined, padrao: number | null, max: number) => {
    if (valor === undefined) return padrao;
    if (!/^[1-9]\d*$/.test(valor) || Number(valor) > max) throw new Error("Limite do consumidor V2 inválido.");
    return Number(valor);
  };
  return { tamanhoLote: inteiro(source.AUTOMATIZACAO_V2_TAMANHO_LOTE, LIMITES_V2.lote, LIMITES_V2.lote)!,
    maxFasesPorProcesso: inteiro(source.AUTOMATIZACAO_V2_MAX_FASES_POR_PROCESSO, null, LIMITES_V2.maxFases) };
}

/** Uma fase por chamada. Renovação externa interrompe signal quando a posse for perdida. */
export async function consumirFaseWorkerV2(opcoes: {
  trabalho: TrabalhoV2; api: ApiWorkerV2; executar: ExecutarFase; signal: AbortSignal;
  agora?: () => Date; novaOperacao?: () => string; tamanhoLote?: number;
}) {
  const trabalho = trabalhoV2Schema.parse(opcoes.trabalho);
  const agora = opcoes.agora ?? (() => new Date());
  const tamanhoLote = opcoes.tamanhoLote ?? LIMITES_V2.lote;
  if (!Number.isInteger(tamanhoLote) || tamanhoLote < 1 || tamanhoLote > LIMITES_V2.lote) throw new Error("Lote V2 inválido.");
  let revisao = trabalho.revisao;
  let idOperacao: string | null = null;
  const fase = faseExecucaoV2(trabalho.checkpoint);
  const mutante = faseMutanteV2(fase);
  let timeoutMs = trabalho.timeoutMs;
  const lote = fase === "PREENCHER" ? anunciosPendentesV2(trabalho.checkpoint)
    .slice(0, tamanhoLote).map(x => x.anuncioId) : [];
  const enviar = async (corpo: OperacaoWorkerV2) => respostaMutacaoV2Schema.parse(await opcoes.api(operacaoWorkerV2Schema.parse(corpo)));
  const finalizar = async (resposta: RespostaFaseV2, encerramentoComprovado: boolean) => {
    const retorno = await enviar({ protocolo: 2, acao: "finalizar", reserva: trabalho.reserva,
      revisaoEsperada: revisao, idOperacao, encerramentoComprovado,
      desfecho: resposta.desfecho, checkpoint: resposta.checkpoint,
      resultado: resposta.resultado, resumoWhatsapp: resposta.resumoWhatsapp });
    return { desfecho: resposta.desfecho, ...retorno };
  };
  if (opcoes.signal.aborted) return null;
  if (mutante) {
    try { verificarPrazoEscritaV2(trabalho.checkpoint, agora()); }
    catch { return finalizar({ desfecho: "FALHA_FINAL", checkpoint: null, resultado: "O período ou a seleção não permite novas escritas. Estado remoto preservado.", resumoWhatsapp: "⚠️ Shopee: período ou seleção incompatível; nenhuma escrita iniciada.", evidencia: null, formularioSalvo: true }, true); }
    timeoutMs = Math.min(timeoutMs, new Date(trabalho.checkpoint.campanha.inicio!).getTime() - agora().getTime() - 5_000);
    if (timeoutMs < 10_000) return finalizar({ desfecho: "FALHA_FINAL", checkpoint: null, resultado: "Período prestes a iniciar; não há margem para uma fase mutante segura.", resumoWhatsapp: "⚠️ Shopee: período prestes a iniciar; nenhuma escrita iniciada.", evidencia: null, formularioSalvo: true }, true);
    if (fase === "PREENCHER" && !lote.length) {
      return finalizar({ desfecho: "CONTINUAR", checkpoint: { ...trabalho.checkpoint, fase: "VERIFICAR" }, resultado: "Seleção preparada processada; próxima fase fará a verificação remota final.", resumoWhatsapp: "⚠️ Shopee: aguardando conferência final.", evidencia: null, formularioSalvo: true }, true);
    }
    idOperacao = (opcoes.novaOperacao ?? randomUUID)();
    const intencao = await enviar({ protocolo: 2, acao: "intencao", reserva: trabalho.reserva, revisaoEsperada: revisao,
      idOperacao, tipo: fase === "CRIAR" ? "CRIAR_OFERTA" : "PREENCHER_LOTE",
      recurso: { ofertaId: trabalho.checkpoint.campanha.id, inicio: trabalho.checkpoint.campanha.inicio!, fim: trabalho.checkpoint.campanha.fim!, anuncioIds: lote } });
    revisao = intencao.revisao;
  }
  const emVoo = new Set<string>();
  let turnoConcluido = false, fluxoInvalido = false, erroPersistencia = false, quantidadeEventos = 0, snapshotConcluido = false;
  const eventos: EventoSeguroCodex[] = [];
  let pendente = Promise.resolve();
  const fim = new AbortController();
  const signal = AbortSignal.any([opcoes.signal, fim.signal]);
  const prepararDespacho = () => {
    signal.throwIfAborted();
    if (mutante) {
      const instante = agora();
      try { verificarPrazoEscritaV2(trabalho.checkpoint, instante); }
      catch { throw new PrazoDespachoEsgotadoV2(); }
      timeoutMs = Math.min(timeoutMs, new Date(trabalho.checkpoint.campanha.inicio!).getTime() - instante.getTime() - 5_000);
      if (timeoutMs < 10_000) throw new PrazoDespachoEsgotadoV2();
    }
    return timeoutMs;
  };
  const flush = () => {
    if (!eventos.length) return pendente;
    const loteEventos = eventos.splice(0, LIMITES_V2.eventosPorLote);
    pendente = pendente.then(async () => {
      if (erroPersistencia) return;
      const r = await opcoes.api(operacaoWorkerV2Schema.parse({ protocolo: 2, acao: "eventos", reserva: trabalho.reserva, eventos: loteEventos }));
      if (typeof r !== "object" || r === null || !("ok" in r) || r.ok !== true) throw new Error("Evento não persistido.");
    }).catch(() => { erroPersistencia = true; fim.abort(); });
    return pendente;
  };
  const onEvento = (evento: EventoSeguroCodex) => {
    // O primeiro evento da fase é o hash preparado, persistido antes do CLI.
    if (++quantidadeEventos >= LIMITES_V2.eventosPorFase) throw new Error("Limite de eventos da fase.");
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
  let resposta: RespostaFaseV2 | undefined;
  let terminou = false;
  let executorInvocado = false;
  let falhaAntesDespacho: "FALHA_RECUPERAVEL" | "FALHA_FINAL" | null = null;
  let provaProcessoNaoIniciado: ProvaProcessoNaoIniciadoV2 | null = null;
  try {
    const trabalhoFase = { ...trabalho, timeoutMs, revisao, checkpoint: { ...trabalho.checkpoint, fase } };
    const prompt = promptFaseV2(trabalhoFase, fase, lote, tamanhoLote);
    const schema = jsonSchemaRespostaFaseV2();
    await enviar({ protocolo: 2, acao: "eventos", reserva: trabalho.reserva,
      eventos: [{ tipo: "fase_preparada", fase, hashPromptFase: createHash("sha256").update(prompt).digest("hex") }] });
    trabalhoFase.timeoutMs = prepararDespacho();
    executorInvocado = true;
    const dado = await opcoes.executar({ trabalho: trabalhoFase,
      prompt, schema, signal, onEvento, prepararDespacho });
    terminou = true;
    resposta = respostaFaseV2Schema.parse(dado);
    if (resposta.checkpoint) validarTransicaoCheckpointV2(trabalho.checkpoint, resposta.checkpoint, agora());
    const alterados = resposta.checkpoint ? anunciosAlteradosV2(trabalho.checkpoint, resposta.checkpoint) : [];
    if (alterados.length && !snapshotConcluido) throw new Error("Estado remoto alterado sem snapshot nesta fase.");
    validarConclusaoFaseV2(resposta, agora());
    if (["SUCESSO", "SEM_TRABALHO"].includes(resposta.desfecho) && !snapshotConcluido) throw new Error("Conclusão sem snapshot final.");
    if (trabalho.checkpoint.ultimaOperacaoIncerta && resposta.checkpoint && !resposta.checkpoint.ultimaOperacaoIncerta && !snapshotConcluido) throw new Error("Reconciliação sem snapshot remoto.");
    if (fase === "CRIAR" && resposta.desfecho === "SUCESSO") throw new Error("Criação não conclui preenchimento.");
    if (fase === "CRIAR" && resposta.checkpoint && resposta.checkpoint.anunciosConfirmados.length !== 0) throw new Error("Criar cabeçalho não confirma produtos.");
    if (fase !== "VERIFICAR" && resposta.desfecho === "SUCESSO") throw new Error("Sucesso exige fase de verificação.");
    if (resposta.checkpoint && fase === "PREENCHER") {
      if (alterados.some(id => !lote.includes(id))) throw new Error("Confirmação ou observação fora do lote.");
    }
  } catch (error) {
    // Somente a guarda local anterior ao spawn e o wrapper de spawn comprovam
    // não despacho. Ausência de eventos, HTTP ou RATE_LIMIT não é prova.
    const detalhe = error instanceof ImageAnalysisProviderError ? error.details : undefined;
    if (error instanceof PrazoDespachoEsgotadoV2 && quantidadeEventos === 0) {
      falhaAntesDespacho = "FALHA_FINAL";
      provaProcessoNaoIniciado = { tipo: "processo_nao_iniciado", processoIniciado: false, motivo: "PRAZO_ESGOTADO_ANTES_DESPACHO" };
    } else if (error instanceof ImageAnalysisProviderError && error.provider === "codex-local" && detalhe && typeof detalhe === "object" && "processoIniciado" in detalhe && detalhe.processoIniciado === false && quantidadeEventos === 0) {
      const prova = processoNaoIniciadoV2Schema.safeParse({ tipo: "processo_nao_iniciado", processoIniciado: false, motivo: "motivo" in detalhe ? detalhe.motivo : undefined });
      if (executorInvocado && prova.success) {
        if (error.code === "PROVIDER_TEMPORARY_ERROR" && error.retriable) falhaAntesDespacho = "FALHA_RECUPERAVEL";
        if (error.code === "CONFIGURATION_ERROR") falhaAntesDespacho = "FALHA_FINAL";
        if (falhaAntesDespacho) provaProcessoNaoIniciado = prova.data;
      }
    }
    resposta = undefined;
  } finally {
    clearInterval(timer);
    while (eventos.length) await flush();
    await pendente;
  }
  if (falhaAntesDespacho && provaProcessoNaoIniciado && !erroPersistencia && !fluxoInvalido && !emVoo.size && !signal.aborted) {
    try {
      await enviar({ protocolo: 2, acao: "eventos", reserva: trabalho.reserva, eventos: [provaProcessoNaoIniciado] });
    } catch {
      return finalizar({ desfecho: "INCERTA", checkpoint: null, formularioSalvo: false, evidencia: null,
        resultado: "O encerramento pré-despacho não pôde ser registrado. Escritas suspensas até liberação e reconciliação seguras.",
        resumoWhatsapp: "⚠️ Shopee: prova de não despacho sem confirmação; escritas suspensas." }, false);
    }
    const prazoEsgotado = provaProcessoNaoIniciado.motivo === "PRAZO_ESGOTADO_ANTES_DESPACHO";
    return finalizar({ desfecho: falhaAntesDespacho, checkpoint: null, formularioSalvo: true, evidencia: null,
      resultado: prazoEsgotado ? "A margem de segurança do período esgotou antes do despacho. O CLI não iniciou; nenhuma ferramenta foi despachada e o estado remoto foi preservado." : falhaAntesDespacho === "FALHA_RECUPERAVEL" ? "Falha temporária local antes de iniciar o CLI; nenhuma ferramenta foi despachada. Retomada limitada com reconciliação." : "O CLI não iniciou. Corrija instalação ou permissões antes de retomar; nenhuma ferramenta foi despachada.",
      resumoWhatsapp: prazoEsgotado ? "⚠️ Shopee: prazo insuficiente antes do despacho; nenhuma escrita iniciada." : falhaAntesDespacho === "FALHA_RECUPERAVEL" ? "⚠️ Shopee: CLI não iniciou por falha temporária; retomada limitada." : "❌ Shopee: CLI não iniciou; confira instalação e permissões." }, true);
  }
  const encerramentoComprovado = terminou && turnoConcluido && !fluxoInvalido && !emVoo.size && !erroPersistencia && !signal.aborted;
  if (!encerramentoComprovado || !resposta) {
    // A morte do CLI não é prova de cancelamento do MCP persistente.
    const incerta = mutante || emVoo.size > 0 || fluxoInvalido || erroPersistencia || !turnoConcluido;
    return finalizar({ desfecho: incerta ? "INCERTA" : "FALHA_RECUPERAVEL", checkpoint: null,
      resultado: incerta ? "Fase interrompida ou sem prova de encerramento das ferramentas. Não repetir escritas; recurso exige reconciliação e liberação segura." : "A resposta da fase não passou na validação. Reconciliar o estado remoto antes de retomar.",
      resumoWhatsapp: incerta ? "⚠️ Shopee: estado incerto; escritas suspensas para reconciliação." : "⚠️ Shopee: falha de contrato; reconciliação pendente.", evidencia: null, formularioSalvo: false }, encerramentoComprovado);
  }
  if (!resposta.formularioSalvo) return finalizar({ ...resposta, desfecho: "INCERTA", checkpoint: null }, false);
  return finalizar(resposta, encerramentoComprovado);
}
