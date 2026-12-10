import { z } from "zod";
import { tamanhoCheckpointJsonbV2 } from "./tamanho-checkpoint-v2";

export const PROTOCOLO_AUTOMATIZACAO_V2 = 2 as const;
export const TIPO_OFERTAS_SHOPEE_V2 = "OFERTAS_SHOPEE_V2";
export const CAPACIDADE_WORKER_V2 = "ofertas-shopee.etapas.v2" as const;
export const LIMITES_V2 = {
  anuncios: 20, lote: 5, variantes: 50, paginas: 200, checkpointBytes: 256_000,
  timeoutFaseMs: 300_000, timeoutMaximoFaseMs: 300_000,
  minimoPreparacaoFaseMs: 60_000,
  falhasEtapa: 3, repeticoesSemAvanco: 2, backoffInicialMs: 30_000,
  eventosPorLote: 30, eventosPorFase: 300,
  execucaoMs: 7_200_000, maxFases: 100, validadeVerificacaoMs: 300_000,
} as const;

const texto = (max: number) => z.string().trim().min(1).max(max).refine(v => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v));
const idRemoto = z.string().regex(/^\d{1,30}$/);
const instante = z.iso.datetime({ offset: true });
const versaoSegura = z.string().regex(/^[a-zA-Z0-9._+-]{1,80}$/);
export const faseV2Schema = z.enum(["PREPARAR", "CRIAR", "PREENCHER", "VERIFICAR"]);
export type FaseV2 = z.infer<typeof faseV2Schema>;
export const recursoOperacaoV2Schema = z.object({ ofertaId: idRemoto.nullable(), inicio: instante, fim: instante, anuncioIds: z.array(idRemoto).max(5) }).strict();
export const operacaoIncertaV2Schema = z.object({ idOperacao: z.uuid(), tipo: z.enum(["CRIAR_OFERTA", "PREENCHER_LOTE"]), recurso: recursoOperacaoV2Schema }).strict();

export const candidatoV2Schema = z.object({
  anuncioId: idRemoto, sku: texto(160),
  variantes: z.array(z.object({
    varianteId: idRemoto, sku: texto(160), saldoFisico: z.number().finite().positive(),
    saldoPermitido: z.number().int().positive().max(999_999_999),
    precoOriginalCentavos: z.number().int().positive().max(999_999_999),
  }).strict()).min(1).max(LIMITES_V2.variantes),
}).strict().refine(v => new Set(v.variantes.map(x => x.varianteId)).size === v.variantes.length, "Variantes duplicadas.");

export const anuncioConfirmadoV2Schema = z.object({
  anuncioId: idRemoto, verificadoEm: instante,
  variantes: z.array(z.object({
    varianteId: idRemoto, precoOriginalCentavos: z.number().int().positive().max(999_999_999),
    precoOfertaCentavos: z.number().int().positive().max(999_999_999),
    estoqueCampanha: z.number().int().min(1).max(100), habilitada: z.literal(true), compraSemLimite: z.literal(true),
  }).strict()).min(1).max(LIMITES_V2.variantes),
}).strict().superRefine((v, ctx) => {
  if (new Set(v.variantes.map(x => x.varianteId)).size !== v.variantes.length) ctx.addIssue({ code: "custom", message: "Variantes duplicadas." });
  if (v.variantes.some(x => x.precoOfertaCentavos !== Math.round(x.precoOriginalCentavos * 0.85))) ctx.addIssue({ code: "custom", message: "O desconto deve ser 15%, arredondado a centavos." });
});

const observacaoRemotaV2Schema = z.object({
  anuncioId: idRemoto, verificadoEm: instante, estado: z.enum(["CONFIRMADO", "PENDENTE"]),
  motivo: z.enum(["DESABILITADO", "INCOMPLETO", "DIVERGENTE", "AUSENTE"]).nullable(),
}).strict().refine(v => (v.estado === "CONFIRMADO") === (v.motivo === null), "Pendência exige motivo; confirmação não possui pendência.");

export const checkpointV2Schema = z.object({
  versao: z.literal(1), loja: z.literal("meuryshop"), fase: faseV2Schema,
  contexto: z.object({
    timezone: z.literal("America/Sao_Paulo"), dataBase: z.iso.date(),
    mesFonte: z.number().int().min(1).max(12), anoFonte: z.number().int().min(2020).max(2200),
    limiteInicio: instante, limiteFim: instante,
  }).strict(),
  campanha: z.object({ id: idRemoto.nullable(), inicio: instante.nullable(), fim: instante.nullable(), capacidade: z.number().int().min(1).max(20) }).strict(),
  fonte: z.object({ pagina: z.number().int().min(1).max(LIMITES_V2.paginas), paginasLidas: z.array(z.number().int().min(1).max(LIMITES_V2.paginas)).max(LIMITES_V2.paginas), coberturaCompleta: z.boolean(), esgotada: z.boolean() }).strict(),
  candidatos: z.array(candidatoV2Schema).max(20), anunciosConfirmados: z.array(anuncioConfirmadoV2Schema).max(20),
  observacoesRemotas: z.array(observacaoRemotaV2Schema).max(LIMITES_V2.anuncios).default([]),
  reconciliacaoObrigatoria: z.boolean(), ultimaVerificacaoEm: instante.nullable(),
  ultimaOperacaoIncerta: operacaoIncertaV2Schema.nullable().default(null),
}).strict().superRefine((v, ctx) => {
  const falhar = (message: string) => ctx.addIssue({ code: "custom", message });
  const bytes = tamanhoPersistenciaCheckpointV2(v);
  if (!Number.isFinite(bytes)) falhar("Checkpoint contém dados incompatíveis com JSONB.");
  else if (bytes > LIMITES_V2.checkpointBytes) falhar("Checkpoint acima do limite em bytes de JSONB.");
  if (new Set(v.candidatos.map(x => x.anuncioId)).size !== v.candidatos.length || new Set(v.anunciosConfirmados.map(x => x.anuncioId)).size !== v.anunciosConfirmados.length) falhar("Anúncios duplicados.");
  if (v.anunciosConfirmados.length > v.campanha.capacidade || v.candidatos.length > v.campanha.capacidade) falhar("Capacidade excedida.");
  if (v.contexto.dataBase.slice(0, 4) !== String(v.contexto.anoFonte) || Number(v.contexto.dataBase.slice(5, 7)) !== v.contexto.mesFonte) falhar("Mês-fonte divergente da execução.");
  if (new Date(v.contexto.limiteFim) <= new Date(v.contexto.limiteInicio)) falhar("Janela inválida.");
  if ((v.campanha.inicio === null) !== (v.campanha.fim === null)) falhar("Período incompleto.");
  if (v.campanha.id && !v.campanha.inicio) falhar("Campanha sem período.");
  if (v.campanha.inicio && v.campanha.fim && (new Date(v.campanha.inicio) < new Date(v.contexto.limiteInicio) || new Date(v.campanha.fim) > new Date(v.contexto.limiteFim) || new Date(v.campanha.fim) <= new Date(v.campanha.inicio))) falhar("Oferta fora da janela autorizada.");
  if (v.fonte.esgotada && !v.fonte.coberturaCompleta) falhar("Esgotamento exige cobertura completa.");
  if (new Set(v.fonte.paginasLidas).size !== v.fonte.paginasLidas.length) falhar("Páginas duplicadas.");
  if (v.anunciosConfirmados.length && !v.campanha.id) falhar("Produtos sem campanha identificada.");
  if (v.observacoesRemotas.length && !v.campanha.id) falhar("Observação remota sem campanha identificada.");
  if (new Set(v.observacoesRemotas.map(x => x.anuncioId)).size !== v.observacoesRemotas.length) falhar("Observações duplicadas.");
  for (const observacao of v.observacoesRemotas) {
    if (!v.candidatos.some(x => x.anuncioId === observacao.anuncioId)) falhar("Observação fora da seleção autorizada.");
    const confirmado = v.anunciosConfirmados.find(x => x.anuncioId === observacao.anuncioId);
    if (observacao.estado === "CONFIRMADO" && (!confirmado || new Date(confirmado.verificadoEm).getTime() !== new Date(observacao.verificadoEm).getTime())) falhar("Estado confirmado exige confirmação válida da mesma leitura.");
    if (confirmado && new Date(observacao.verificadoEm) < new Date(confirmado.verificadoEm)) falhar("A observação remota não pode anteceder a última confirmação.");
  }
  for (const confirmado of v.anunciosConfirmados) {
    const candidato = v.candidatos.find(x => x.anuncioId === confirmado.anuncioId);
    if (!candidato) { falhar("Anúncio confirmado fora da seleção autorizada."); continue; }
    const pendente = v.observacoesRemotas.some(o => o.anuncioId === confirmado.anuncioId && o.estado === "PENDENTE");
    for (const variante of confirmado.variantes) {
      const origem = candidato.variantes.find(x => x.varianteId === variante.varianteId);
      if (!origem || !pendente && (variante.precoOriginalCentavos !== origem.precoOriginalCentavos || variante.estoqueCampanha !== Math.min(100, origem.saldoPermitido, Math.floor(origem.saldoFisico)))) falhar("Variante confirmada fora dos limites autorizados.");
    }
    if (confirmado.variantes.length !== candidato.variantes.length) falhar("Anúncio confirmado exige todas as variantes elegíveis da seleção.");
  }
});
export type CheckpointV2 = z.infer<typeof checkpointV2Schema>;

/** Reserva o crescimento interno da reconciliação sem remover progresso salvo. */
export function tamanhoPersistenciaCheckpointV2(cp: CheckpointV2): number {
  const recuperacao: CheckpointV2 = { ...cp, fase: "PREPARAR", reconciliacaoObrigatoria: false };
  let bytes = Math.max(tamanhoCheckpointJsonbV2(cp), tamanhoCheckpointJsonbV2(recuperacao));
  if (cp.campanha.inicio && cp.campanha.fim) {
    // Envelope máximo do protocolo; somente para medir, nunca é persistido.
    recuperacao.ultimaOperacaoIncerta = {
      idOperacao: "00000000-0000-4000-8000-000000000000", tipo: "PREENCHER_LOTE",
      recurso: { ofertaId: "9".repeat(30), inicio: cp.campanha.inicio, fim: cp.campanha.fim,
        anuncioIds: Array.from({ length: LIMITES_V2.lote }, (_, i) => "9".repeat(29) + i) },
    };
    bytes = Math.max(bytes, tamanhoCheckpointJsonbV2(recuperacao));
  }
  return bytes;
}

/** Histórico preservado não comprova o estado remoto atual. */
export function anunciosHabilitadosV2(cp: CheckpointV2) {
  return cp.anunciosConfirmados.filter(a => cp.observacoesRemotas.some(o => o.anuncioId === a.anuncioId && o.estado === "CONFIRMADO"));
}
export function anunciosPendentesV2(cp: CheckpointV2) {
  const habilitados = new Set(anunciosHabilitadosV2(cp).map(a => a.anuncioId));
  return cp.candidatos.filter(a => !habilitados.has(a.anuncioId));
}
export function faseExecucaoV2(cp: CheckpointV2): FaseV2 {
  const semLeitura = cp.anunciosConfirmados.some(a => !cp.observacoesRemotas.some(o => o.anuncioId === a.anuncioId));
  return cp.reconciliacaoObrigatoria || cp.ultimaOperacaoIncerta || semLeitura ? "PREPARAR" : cp.fase;
}
export function anunciosAlteradosV2(anterior: CheckpointV2, proximo: CheckpointV2) {
  return [...new Set([
    ...proximo.anunciosConfirmados.filter(a => JSON.stringify(a) !== JSON.stringify(anterior.anunciosConfirmados.find(p => p.anuncioId === a.anuncioId))).map(a => a.anuncioId),
    ...proximo.observacoesRemotas.filter(o => JSON.stringify(o) !== JSON.stringify(anterior.observacoesRemotas.find(p => p.anuncioId === o.anuncioId))).map(o => o.anuncioId),
    ...proximo.candidatos.filter(a => anterior.anunciosConfirmados.some(p => p.anuncioId === a.anuncioId) && JSON.stringify(a) !== JSON.stringify(anterior.candidatos.find(p => p.anuncioId === a.anuncioId))).map(a => a.anuncioId),
  ])];
}

export const resumoV2Schema = z.object({
  fase: faseV2Schema, capacidade: z.number().int().min(1).max(20), habilitados: z.number().int().min(0).max(20),
  candidatos: z.number().int().min(0).max(20), ultimaEvolucaoEm: instante.nullable(), ofertaId: idRemoto.nullable(),
  pendencia: texto(360).nullable(), revisao: z.number().int().nonnegative(),
}).strict();
export type ResumoV2 = z.infer<typeof resumoV2Schema>;

export const desfechoV2Schema = z.enum(["CONTINUAR", "SUCESSO", "SEM_TRABALHO", "FALHA_RECUPERAVEL", "FALHA_FINAL", "BLOQUEADA", "INCERTA"]);
export const respostaFaseV2Schema = z.object({
  desfecho: desfechoV2Schema, checkpoint: checkpointV2Schema.nullable(),
  resultado: texto(2_000), resumoWhatsapp: texto(360), evidencia: z.string().max(4096).nullable(),
  formularioSalvo: z.boolean(),
}).strict().superRefine((v, ctx) => {
  if (["CONTINUAR", "SUCESSO", "SEM_TRABALHO"].includes(v.desfecho) && (!v.checkpoint || !v.formularioSalvo)) ctx.addIssue({ code: "custom", message: "Avanço exige checkpoint e formulário salvo." });
  if (v.desfecho === "SUCESSO" && (!v.checkpoint?.campanha.id || !v.checkpoint.ultimaVerificacaoEm || v.checkpoint.reconciliacaoObrigatoria || !anunciosHabilitadosV2(v.checkpoint).length || anunciosPendentesV2(v.checkpoint).length || (anunciosHabilitadosV2(v.checkpoint).length < v.checkpoint.campanha.capacidade && !(v.checkpoint.fonte.esgotada && v.checkpoint.fonte.coberturaCompleta)))) ctx.addIssue({ code: "custom", message: "Sucesso exige produtos habilitados e verificados, sem pendências atuais." });
  if (v.desfecho === "SEM_TRABALHO" && (!v.checkpoint || v.checkpoint.campanha.id || v.checkpoint.candidatos.length || !v.checkpoint.fonte.esgotada || !v.checkpoint.fonte.coberturaCompleta)) ctx.addIssue({ code: "custom", message: "Ausência de trabalho exige fonte integralmente verificada e nenhum candidato ou campanha." });
});
export type RespostaFaseV2 = z.infer<typeof respostaFaseV2Schema>;

export const versoesTrabalhoV2Schema = z.object({
  tarefaId: z.uuid(), tarefaNumero: z.number().int().positive(), compartilhadaId: z.uuid().nullable(),
  hashPrompt: z.string().regex(/^[a-f0-9]{64}$/), workerBuild: versaoSegura, cli: versaoSegura,
}).strict();
export const trabalhoV2Schema = z.object({
  execucaoId: z.uuid(), reserva: z.uuid(), revisao: z.number().int().nonnegative(), checkpoint: checkpointV2Schema,
  markdown: texto(64_000), timeoutMs: z.number().int().min(10_000).max(LIMITES_V2.timeoutMaximoFaseMs), versoes: versoesTrabalhoV2Schema,
}).strict();
export type TrabalhoV2 = z.infer<typeof trabalhoV2Schema>;
export const respostaReservaV2Schema = z.object({ trabalho: trabalhoV2Schema.nullable(), aguardarMs: z.number().int().min(0).max(60_000) }).strict();
export const respostaConfiguracaoV2Schema = z.object({
  ok: z.literal(true), protocolo: z.literal(2), modo: z.enum(["V1", "V2"]), estado: z.enum(["LIVRE", "OCUPADO", "QUARENTENA"]),
}).strict();
export type RespostaConfiguracaoV2 = z.infer<typeof respostaConfiguracaoV2Schema>;

const posse = { protocolo: z.literal(2), reserva: z.uuid() };
const cas = { ...posse, revisaoEsperada: z.number().int().nonnegative() };
const eventoFerramentaV2Schema = z.object({
  tipo: z.enum(["ferramenta_iniciada", "ferramenta_concluida", "ferramenta_falhou", "turno_concluido", "fluxo_invalido"]),
  ferramenta: z.enum(["browser_navigate", "browser_navigate_back", "browser_snapshot", "browser_click", "browser_type", "browser_fill_form", "browser_press_key", "browser_select_option", "browser_wait_for", "browser_tabs", "browser_take_screenshot", "browser_handle_dialog", "browser_hover", "browser_drag", "browser_resize", "desconhecida"]).optional(),
  itemId: z.string().regex(/^[a-f0-9]{64}$/).optional(), duracaoMs: z.number().finite().nonnegative().max(86_400_000).optional(),
  sequencia: z.number().int().positive().max(300).optional(),
  motivoFalha: z.enum(["TIMEOUT", "ALVO_DESATUALIZADO", "ALVO_AMBIGUO", "ELEMENTO_INDISPONIVEL", "OUTRA_FALHA"]).optional(),
}).strict();
export const processoNaoIniciadoV2Schema = z.object({ tipo: z.literal("processo_nao_iniciado"), processoIniciado: z.literal(false),
  motivo: z.enum(["EXECUTAVEL_AUSENTE", "PERMISSAO_NEGADA", "INICIALIZACAO_FALHOU", "PRAZO_ESGOTADO_ANTES_DESPACHO", "ESTADO_DESATUALIZADO_ANTES_DESPACHO"]) }).strict();
export type ProvaProcessoNaoIniciadoV2 = z.infer<typeof processoNaoIniciadoV2Schema>;
export const diagnosticoFaseV2Schema = z.object({ tipo: z.literal("diagnostico_fase"),
  etapa: z.enum(["EXECUTOR", "RESPOSTA", "TRANSICAO", "CONCLUSAO"]),
  motivo: z.enum(["TIMEOUT", "INTERROMPIDA", "CONTRATO_INVALIDO", "REGRA_INVALIDA", "FALHA_EXECUTOR"]),
  campos: z.array(z.enum(["checkpoint", "desfecho", "resultado", "resumoWhatsapp", "formularioSalvo", "evidencia", "resposta"])).max(7),
  validacoes: z.array(z.object({ caminho: z.string().max(240).regex(/^[a-zA-Z0-9_.*\[\]]+$/),
    codigo: z.enum(["invalid_type", "too_big", "too_small", "invalid_format", "invalid_value", "unrecognized_keys", "invalid_union", "custom", "outro"]),
  }).strict()).max(10).optional(),
}).strict();
export const eventoV2Schema = z.union([eventoFerramentaV2Schema, diagnosticoFaseV2Schema, z.object({ tipo: z.literal("fase_preparada"), fase: faseV2Schema, hashPromptFase: z.string().regex(/^[a-f0-9]{64}$/) }).strict(), processoNaoIniciadoV2Schema]);
export const operacaoWorkerV2Schema = z.discriminatedUnion("acao", [
  z.object({ protocolo: z.literal(2), acao: z.literal("validar") }).strict(),
  z.object({ protocolo: z.literal(2), acao: z.literal("reservar"), capacidades: z.tuple([z.literal(CAPACIDADE_WORKER_V2)]), workerBuild: versaoSegura, cli: versaoSegura }).strict(),
  z.object({ ...posse, acao: z.literal("renovar") }).strict(),
  z.object({ ...cas, acao: z.literal("intencao"), idOperacao: z.uuid(), tipo: z.enum(["CRIAR_OFERTA", "PREENCHER_LOTE"]), recurso: recursoOperacaoV2Schema }).strict(),
  z.object({ ...cas, acao: z.literal("checkpoint"), checkpoint: checkpointV2Schema }).strict(),
  z.object({ ...posse, acao: z.literal("eventos"), eventos: z.array(eventoV2Schema).min(1).max(30) }).strict(),
  z.object({ ...cas, acao: z.literal("finalizar"), desfecho: desfechoV2Schema, resultado: texto(2_000), resumoWhatsapp: texto(360), checkpoint: checkpointV2Schema.nullable(), encerramentoComprovado: z.boolean(), idOperacao: z.uuid().nullable() }).strict(),
]);
export type OperacaoWorkerV2 = z.infer<typeof operacaoWorkerV2Schema>;
export const respostaMutacaoV2Schema = z.object({ ok: z.literal(true), revisao: z.number().int().nonnegative(), status: z.string().max(80).optional() });

/** Valida a evolução declarada; o estado da interface ainda precisa ser reconciliado. */
export function validarTransicaoCheckpointV2(anterior: CheckpointV2, proximo: CheckpointV2, agora: Date) {
  checkpointV2Schema.parse(proximo);
  if (JSON.stringify(anterior.contexto) !== JSON.stringify(proximo.contexto) || anterior.loja !== proximo.loja || anterior.campanha.capacidade !== proximo.campanha.capacidade) throw new Error("Escopo do checkpoint mudou.");
  for (const campo of ["id", "inicio", "fim"] as const) {
    if (anterior.campanha[campo] !== null && anterior.campanha[campo] !== proximo.campanha[campo]) throw new Error("A campanha ancorada mudou.");
  }
  if (anterior.anunciosConfirmados.some(x => !proximo.anunciosConfirmados.some(y => y.anuncioId === x.anuncioId))) throw new Error("O progresso confirmado foi removido.");
  if (!anterior.ultimaOperacaoIncerta && proximo.ultimaOperacaoIncerta) throw new Error("O agente não pode criar contexto de operação incerta.");
  if (anterior.ultimaOperacaoIncerta && proximo.ultimaOperacaoIncerta && JSON.stringify(anterior.ultimaOperacaoIncerta) !== JSON.stringify(proximo.ultimaOperacaoIncerta)) throw new Error("A operação incerta foi substituída.");
  if (anterior.ultimaOperacaoIncerta && !proximo.ultimaOperacaoIncerta && (anterior.fase !== "PREPARAR" || proximo.reconciliacaoObrigatoria || !proximo.ultimaVerificacaoEm)) throw new Error("Operação incerta exige reconciliação em PREPARAR.");
  if (anterior.ultimaOperacaoIncerta && !proximo.ultimaOperacaoIncerta && proximo.ultimaVerificacaoEm && new Date(proximo.ultimaVerificacaoEm).getTime() < agora.getTime() - LIMITES_V2.validadeVerificacaoMs) throw new Error("A reconciliação da operação incerta precisa ser atual.");
  if (anterior.fonte.paginasLidas.some(x => !proximo.fonte.paginasLidas.includes(x)) || proximo.fonte.pagina < anterior.fonte.pagina || (anterior.fonte.coberturaCompleta && !proximo.fonte.coberturaCompleta) || (anterior.fonte.esgotada && !proximo.fonte.esgotada)) throw new Error("A cobertura da fonte regrediu.");
  const destinos: Record<FaseV2, FaseV2[]> = { PREPARAR: ["PREPARAR", "CRIAR", "PREENCHER", "VERIFICAR"], CRIAR: ["CRIAR", "PREENCHER", "PREPARAR"], PREENCHER: ["PREENCHER", "PREPARAR", "VERIFICAR"], VERIFICAR: ["VERIFICAR", "PREPARAR", "PREENCHER"] };
  if (!destinos[anterior.fase].includes(proximo.fase)) throw new Error("Transição de fase inválida.");
  for (const anuncio of anterior.anunciosConfirmados) {
    const atual = proximo.anunciosConfirmados.find(x => x.anuncioId === anuncio.anuncioId);
    if (anuncio.variantes.some(x => !atual?.variantes.some(y => y.varianteId === x.varianteId))) throw new Error("Variantes confirmadas foram removidas.");
  }
  const alterados = anunciosAlteradosV2(anterior, proximo);
  if (faseExecucaoV2(anterior) === "CRIAR" && alterados.length) throw new Error("Criar cabeçalho não confirma nem reconcilia produtos.");
  for (const observacao of anterior.observacoesRemotas) {
    const atual = proximo.observacoesRemotas.find(o => o.anuncioId === observacao.anuncioId);
    if (!atual || new Date(atual.verificadoEm) < new Date(observacao.verificadoEm)) throw new Error("Observação remota removida ou regredida.");
  }
  for (const anuncio of proximo.anunciosConfirmados) {
    if (JSON.stringify(anuncio) !== JSON.stringify(anterior.anunciosConfirmados.find(a => a.anuncioId === anuncio.anuncioId)) &&
      !proximo.observacoesRemotas.some(o => o.anuncioId === anuncio.anuncioId && o.estado === "CONFIRMADO")) throw new Error("Atualizar confirmação exige leitura remota conforme.");
  }
  for (const observacao of proximo.observacoesRemotas) {
    if (alterados.includes(observacao.anuncioId) &&
      (new Date(observacao.verificadoEm) > agora || agora.getTime() - new Date(observacao.verificadoEm).getTime() > LIMITES_V2.validadeVerificacaoMs)) throw new Error("A observação remota alterada precisa ser atual.");
  }
  if (proximo.ultimaVerificacaoEm && new Date(proximo.ultimaVerificacaoEm) > agora) throw new Error("Verificação no futuro.");
  if (proximo.anunciosConfirmados.some(x => new Date(x.verificadoEm) > agora)) throw new Error("Verificação no futuro.");
}

export function faseMutanteV2(fase: FaseV2) { return fase === "CRIAR" || fase === "PREENCHER"; }
export function verificarPrazoEscritaV2(checkpoint: CheckpointV2, agora: Date) {
  if (checkpoint.ultimaOperacaoIncerta) throw new Error("Operação incerta exige reconciliação antes de escrever.");
  if (checkpoint.reconciliacaoObrigatoria || faseExecucaoV2(checkpoint) !== checkpoint.fase) throw new Error("O estado remoto exige reconciliação antes de escrever.");
  if (!checkpoint.campanha.inicio || !checkpoint.campanha.fim || new Date(checkpoint.campanha.inicio) <= agora || new Date(checkpoint.contexto.limiteFim) <= agora) throw new Error("O período não permite novas escritas.");
  if (checkpoint.fase === "CRIAR" && (checkpoint.campanha.id || !checkpoint.candidatos.length || (checkpoint.candidatos.length < checkpoint.campanha.capacidade && !(checkpoint.fonte.esgotada && checkpoint.fonte.coberturaCompleta)))) throw new Error("Criação exige seleção preparada e ausência de campanha.");
  if (checkpoint.fase === "PREENCHER" && !checkpoint.campanha.id) throw new Error("Preenchimento exige campanha identificada.");
}

export function validarConclusaoFaseV2(resposta: RespostaFaseV2, agora: Date) {
  respostaFaseV2Schema.parse(resposta);
  if (resposta.desfecho === "SUCESSO" && resposta.checkpoint) {
    const minima = agora.getTime() - LIMITES_V2.validadeVerificacaoMs;
    if (!resposta.checkpoint.ultimaVerificacaoEm || new Date(resposta.checkpoint.ultimaVerificacaoEm).getTime() < minima || new Date(resposta.checkpoint.ultimaVerificacaoEm) > agora || resposta.checkpoint.anunciosConfirmados.some(x => new Date(x.verificadoEm).getTime() < minima || new Date(x.verificadoEm) > agora)) throw new Error("A verificação remota precisa ser atual.");
  }
}

export function jsonSchemaRespostaFaseV2() {
  const schema = z.toJSONSchema(respostaFaseV2Schema, { target: "draft-7", unrepresentable: "any", io: "input" });
  const normalizar = (valor: unknown) => {
    if (!valor || typeof valor !== "object") return;
    if (Array.isArray(valor)) { valor.forEach(normalizar); return; }
    const registro = valor as Record<string, unknown>;
    delete registro.default;
    if (registro.properties && typeof registro.properties === "object" && !Array.isArray(registro.properties)) registro.required = Object.keys(registro.properties);
    Object.values(registro).forEach(normalizar);
  };
  normalizar(schema);
  return schema;
}
