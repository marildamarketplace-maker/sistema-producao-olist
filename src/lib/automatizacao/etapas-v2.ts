import { fonteAtual } from "./preparacao-impulsionamento";
import { createHash } from "node:crypto";
import { z } from "zod";
import { LIMITES_V2, desfechoV2Schema } from "./protocolo-v2";
import { tamanhoCheckpointJsonbV2 } from "./tamanho-checkpoint-v2";

export const CAPACIDADE_ETAPAS_V2 = "habilidade.etapas.v2" as const;
export const CAPACIDADE_IMPULSIONAMENTO_V2 = "impulsionamento-shopee.etapas.v3" as const;
export const fluxoEtapasV2Schema = z.enum(["HABILIDADE_ETAPAS", "SHOPEE_IMPULSIONAMENTO"]);
export type FluxoEtapasV2 = z.infer<typeof fluxoEtapasV2Schema>;
export const faseEtapasV2Schema = z.enum(["PREPARAR", "EXECUTAR", "VERIFICAR"]);
export type FaseEtapasV2 = z.infer<typeof faseEtapasV2Schema>;
const texto = (max: number) => z.string().trim().min(1).max(max).refine(v => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v));
const instante = z.iso.datetime({ offset: true });
const idEtapa = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/);
const idRemoto = z.string().regex(/^\d{1,30}$/);

export const recursoEtapaV2Schema = z.object({ fluxo: fluxoEtapasV2Schema, etapaId: idEtapa, chaveAlvo: texto(300) }).strict();
export const intencaoEtapaV2Schema = z.object({ idOperacao: z.uuid(), tipo: z.literal("EXECUTAR_ETAPA"), recurso: recursoEtapaV2Schema }).strict();
export type IntencaoEtapaV2 = z.infer<typeof intencaoEtapaV2Schema>;
export type RecursoEtapaV2 = z.infer<typeof recursoEtapaV2Schema>;

export const etapaPlanoV2Schema = z.object({
  id: idEtapa, alvo: texto(300), descricao: texto(500), tipo: z.enum(["LEITURA", "MUTACAO"]), obrigatoria: z.boolean(),
  estado: z.enum(["PENDENTE", "CONFIRMADA", "DESCARTADA"]), motivo: texto(360).nullable(),
  evidencia: texto(800).nullable(), confirmadoEm: instante.nullable(),
}).strict().superRefine((v, ctx) => {
  if (v.estado === "PENDENTE" && (v.confirmadoEm !== null || v.evidencia !== null)) ctx.addIssue({ code: "custom", message: "Etapa pendente não pode declarar comprovação." });
  if (v.estado !== "PENDENTE" && (!v.confirmadoEm || !v.evidencia)) ctx.addIssue({ code: "custom", message: "Etapa encerrada exige data e evidência observada." });
  if (v.estado === "DESCARTADA" && !v.motivo) ctx.addIssue({ code: "custom", message: "Descarte exige motivo individual." });
});
export type EtapaPlanoV2 = z.infer<typeof etapaPlanoV2Schema>;

export const candidatoImpulsionamentoV2Schema = z.object({
  sku: texto(160), estampa: texto(80), saldoERP: z.number().finite().positive().max(999_999_999), ordemERP: z.number().int().nonnegative().max(999_999),
  anuncioId: idRemoto.nullable(), estado: z.enum(["PENDENTE", "INELEGIVEL", "JA_ATIVO", "CONFIRMADO"]),
  motivo: texto(360).nullable(), cronometroSegundos: z.number().int().min(1).max(14_400).nullable(), verificadoEm: instante.nullable(),
}).strict().superRefine((v, ctx) => {
  if (["JA_ATIVO", "CONFIRMADO"].includes(v.estado) && (!v.anuncioId || !v.verificadoEm || !v.cronometroSegundos)) ctx.addIssue({ code: "custom", message: "Impulsionamento ativo exige anúncio e cronômetro observados." });
  if (v.estado === "INELEGIVEL" && (!v.motivo || !v.verificadoEm)) ctx.addIssue({ code: "custom", message: "Candidato inelegível exige motivo e data da leitura." });
  if (v.estado === "PENDENTE" && (v.cronometroSegundos !== null || v.verificadoEm !== null)) ctx.addIssue({ code: "custom", message: "Candidato pendente não comprova ação remota." });
});
export type CandidatoImpulsionamentoV2 = z.infer<typeof candidatoImpulsionamentoV2Schema>;
const fonteSchema = z.object({
  calendario: z.object({ origem: z.literal("CALENDARIO_DIVULGACAO"), mes: z.number().int().min(1).max(12), ano: z.number().int().min(2000).max(2200), atualizadoEm: instante }).strict().nullable().default(null),
  pagina: z.number().int().min(1).max(LIMITES_V2.paginas), paginasLidas: z.array(z.number().int().min(1).max(LIMITES_V2.paginas)).max(LIMITES_V2.paginas),
  coberturaCompleta: z.boolean(), esgotada: z.boolean(),
}).strict();
export const impulsionamentoV2Schema = z.object({
  limite: z.number().int().min(1).max(4), fonte: fonteSchema, candidatos: z.array(candidatoImpulsionamentoV2Schema).max(100),
  vagasEsgotadas: z.boolean(), vagasVerificadasEm: instante.nullable(),
  verificacaoFinal: z.object({ iniciadaEm: instante, anuncios: z.array(z.object({
    anuncioId: idRemoto, verificadoEm: instante, cronometroSegundos: z.number().int().min(1).max(14_400),
  }).strict()).max(4) }).strict().nullable().default(null),
}).strict();

const base = {
  versao: z.literal(2), fase: faseEtapasV2Schema,
  contexto: z.object({ timezone: z.literal("America/Sao_Paulo"), iniciadoEm: instante }).strict(),
  objetivo: texto(1000).nullable(), criteriosConclusao: z.array(texto(500)).max(20), plano: z.array(etapaPlanoV2Schema).max(100),
  reconciliacaoObrigatoria: z.boolean(), ultimaVerificacaoEm: instante.nullable(), ultimaOperacaoIncerta: intencaoEtapaV2Schema.nullable(),
  semTrabalhoComprovado: z.boolean(), motivoSemTrabalho: texto(800).nullable(),
};
const checkpointBaseSchema = z.discriminatedUnion("fluxo", [
  z.object({ ...base, fluxo: z.literal("HABILIDADE_ETAPAS"), impulsionamento: z.null() }).strict(),
  z.object({ ...base, fluxo: z.literal("SHOPEE_IMPULSIONAMENTO"), impulsionamento: impulsionamentoV2Schema }).strict(),
]);
export type CheckpointEtapasV2 = z.infer<typeof checkpointBaseSchema>;

/** Inclui o maior envelope de recuperação, para nunca perder progresso após uma ação. */
export function tamanhoPersistenciaEtapasV2(cp: CheckpointEtapasV2) {
  const envelope: IntencaoEtapaV2 = { idOperacao: "00000000-0000-4000-8000-000000000000", tipo: "EXECUTAR_ETAPA",
    recurso: { fluxo: cp.fluxo, etapaId: "9".repeat(80), chaveAlvo: "界".repeat(300) } };
  // Caracteres BMP podem ocupar três bytes por unidade UTF-16 permitida. Fase
  // e booleano abaixo medem o maior cabeçalho, sem persistir dados fictícios.
  return Math.max(tamanhoCheckpointJsonbV2(cp), tamanhoCheckpointJsonbV2({ ...cp, fase: "VERIFICAR", reconciliacaoObrigatoria: false, ultimaOperacaoIncerta: envelope }));
}

export const checkpointEtapasV2Schema = checkpointBaseSchema.superRefine((v, ctx) => {
  const erro = (message: string) => ctx.addIssue({ code: "custom", message });
  if (tamanhoPersistenciaEtapasV2(v) > LIMITES_V2.checkpointBytes) erro("Checkpoint excede o limite de JSONB, incluindo recuperação.");
  if (new Set(v.plano.map(e => e.id)).size !== v.plano.length) erro("Etapas duplicadas.");
  if (v.objetivo === null && (v.criteriosConclusao.length || v.plano.length)) erro("Plano exige objetivo explícito.");
  if (v.objetivo !== null && !v.criteriosConclusao.length) erro("Objetivo exige critérios de conclusão.");
  if (v.fase !== "PREPARAR" && !v.objetivo) erro("Execução exige objetivo preparado.");
  if (v.semTrabalhoComprovado !== (v.motivoSemTrabalho !== null)) erro("Ausência de trabalho exige comprovação explícita.");
  if (v.ultimaOperacaoIncerta && (v.ultimaOperacaoIncerta.recurso.fluxo !== v.fluxo || !v.plano.some(e => e.id === v.ultimaOperacaoIncerta?.recurso.etapaId && e.alvo === v.ultimaOperacaoIncerta.recurso.chaveAlvo))) erro("Operação incerta fora do plano ancorado.");
  if (v.fluxo === "SHOPEE_IMPULSIONAMENTO") {
    const b = v.impulsionamento;
    const leituras = b.verificacaoFinal?.anuncios ?? [];
    if (new Set(leituras.map(l => l.anuncioId)).size !== leituras.length || leituras.some(l => !b.candidatos.some(c => c.estado === "CONFIRMADO" && c.anuncioId === l.anuncioId) || new Date(l.verificadoEm) < new Date(b.verificacaoFinal!.iniciadaEm))) erro("Conferência final contém anúncio duplicado, não confirmado ou leitura anterior à âncora.");
    if (new Set(b.candidatos.map(c => c.sku)).size !== b.candidatos.length || new Set(b.candidatos.map(c => c.ordemERP)).size !== b.candidatos.length) erro("Candidatos ou posições do ERP duplicados.");
    const ids = b.candidatos.flatMap(c => c.anuncioId ? [c.anuncioId] : []);
    if (new Set(ids).size !== ids.length) erro("Deduplicar candidatos pelo ID do anúncio.");
    if (b.candidatos.filter(c => c.estado === "CONFIRMADO").length > b.limite) erro("Limite de impulsionamentos excedido.");
    if (new Set(b.fonte.paginasLidas).size !== b.fonte.paginasLidas.length || b.fonte.esgotada && !b.fonte.coberturaCompleta) erro("Cobertura da fonte inválida.");
    if (b.vagasEsgotadas && !b.vagasVerificadasEm) erro("Vagas esgotadas exigem leitura na Shopee.");
    for (const e of v.plano.filter(e => e.tipo === "MUTACAO")) {
      if (!b.candidatos.some(c => c.anuncioId === e.alvo)) erro("Etapa de impulsionamento deve identificar o anúncio de um candidato do ERP.");
      if (e.estado === "CONFIRMADA" && !b.candidatos.some(c => c.anuncioId === e.alvo && c.estado === "CONFIRMADO")) erro("Etapa confirmada exige cronômetro do candidato correspondente.");
    }
    for (const c of b.candidatos.filter(c => c.estado === "CONFIRMADO")) if (!v.plano.some(e => e.tipo === "MUTACAO" && e.alvo === c.anuncioId && e.estado === "CONFIRMADA")) erro("Atribuir novo impulsionamento exige etapa correspondente confirmada.");
  }
});

export function checkpointInicialEtapasV2(fluxo: FluxoEtapasV2, agora: Date): CheckpointEtapasV2 {
  return checkpointEtapasV2Schema.parse({ versao: 2, fluxo, fase: "PREPARAR", contexto: { timezone: "America/Sao_Paulo", iniciadoEm: agora.toISOString() },
    objetivo: null, criteriosConclusao: [], plano: [], reconciliacaoObrigatoria: true, ultimaVerificacaoEm: null, ultimaOperacaoIncerta: null,
    semTrabalhoComprovado: false, motivoSemTrabalho: null,
    impulsionamento: fluxo === "SHOPEE_IMPULSIONAMENTO" ? { limite: 4, fonte: { pagina: 1, paginasLidas: [], coberturaCompleta: false, esgotada: false }, candidatos: [], vagasEsgotadas: false, vagasVerificadasEm: null } : null });
}
export function faseAtualEtapasV2(cp: CheckpointEtapasV2): FaseEtapasV2 { return cp.reconciliacaoObrigatoria || cp.ultimaOperacaoIncerta ? "PREPARAR" : cp.fase; }
export function etapaPendenteV2(cp: CheckpointEtapasV2) {
  if (cp.fluxo !== "SHOPEE_IMPULSIONAMENTO") return cp.plano.find(e => e.estado === "PENDENTE");
  const leitura = cp.plano.find(e => e.estado === "PENDENTE" && e.tipo === "LEITURA");
  if (leitura) return leitura;
  const candidato = [...cp.impulsionamento.candidatos].filter(c => c.estado === "PENDENTE")
    .sort((a, b) => b.saldoERP - a.saldoERP || a.ordemERP - b.ordemERP)[0];
  return candidato?.anuncioId ? cp.plano.find(e => e.estado === "PENDENTE" && e.tipo === "MUTACAO" && e.alvo === candidato.anuncioId) : undefined;
}
export function faseMutanteEtapasV2(cp: CheckpointEtapasV2) { return faseAtualEtapasV2(cp) === "EXECUTAR" && etapaPendenteV2(cp)?.tipo === "MUTACAO"; }

const recente = (data: string | null, agora: Date) => data !== null && new Date(data) <= agora && agora.getTime() - new Date(data).getTime() <= LIMITES_V2.validadeVerificacaoMs;
const pendentesObrigatorias = (cp: CheckpointEtapasV2) => cp.plano.filter(e => e.obrigatoria && e.estado !== "CONFIRMADA");
export function impulsionamentoConcluido(cp: CheckpointEtapasV2) {
  if (cp.fluxo !== "SHOPEE_IMPULSIONAMENTO") return false;
  const b = cp.impulsionamento;
  return b.vagasEsgotadas || b.candidatos.filter(c => c.estado === "CONFIRMADO").length >= b.limite ||
    b.fonte.esgotada && b.fonte.coberturaCompleta && b.candidatos.every(c => c.estado !== "PENDENTE");
}

export const respostaEtapasV2Schema = z.object({ desfecho: desfechoV2Schema, checkpoint: checkpointEtapasV2Schema.nullable(),
  resultado: texto(2_000), resumoWhatsapp: texto(360), evidencia: z.string().max(4096).nullable(), formularioSalvo: z.boolean(),
}).strict().superRefine((r, ctx) => {
  const erro = (message: string) => ctx.addIssue({ code: "custom", message });
  if (["CONTINUAR", "SUCESSO", "SEM_TRABALHO"].includes(r.desfecho) && (!r.checkpoint || !r.formularioSalvo)) erro("Avanço exige checkpoint e formulário salvo.");
  if (!["SUCESSO", "SEM_TRABALHO"].includes(r.desfecho)) return;
  const cp = r.checkpoint;
  if (!cp || cp.fase !== "VERIFICAR" || cp.reconciliacaoObrigatoria || cp.ultimaOperacaoIncerta || !cp.ultimaVerificacaoEm) { erro("Conclusão exige verificação final e nenhuma reconciliação em aberto."); return; }
  if (cp.fluxo === "SHOPEE_IMPULSIONAMENTO") {
    if (!impulsionamentoConcluido(cp)) erro("Impulsionamento exige meta, vagas esgotadas ou fonte integralmente esgotada.");
    if (r.desfecho === "SEM_TRABALHO" && cp.impulsionamento.candidatos.some(c => c.estado === "CONFIRMADO")) erro("Ausência de trabalho não pode atribuir impulsionamentos novos.");
  } else if (r.desfecho === "SUCESSO" && (!cp.plano.length || pendentesObrigatorias(cp).length || cp.plano.some(e => e.estado === "PENDENTE"))) erro("Sucesso exige etapas obrigatórias confirmadas e plano sem pendências.");
  if (cp.fluxo === "HABILIDADE_ETAPAS" && r.desfecho === "SEM_TRABALHO" && cp.plano.some(e => e.estado === "PENDENTE")) erro("Ausência de trabalho não pode deixar etapas conhecidas pendentes.");
  if (r.desfecho === "SEM_TRABALHO" && (!cp.semTrabalhoComprovado || !cp.motivoSemTrabalho || cp.plano.some(e => e.tipo === "MUTACAO" && e.estado === "CONFIRMADA"))) erro("Ausência de trabalho exige comprovação e nenhuma nova mutação confirmada.");
});
export type RespostaEtapasV2 = z.infer<typeof respostaEtapasV2Schema>;

export function validarIntencaoEtapasV2(cp: CheckpointEtapasV2, recurso: RecursoEtapaV2, agora: Date) {
  checkpointEtapasV2Schema.parse(cp); recursoEtapaV2Schema.parse(recurso);
  const etapa = etapaPendenteV2(cp);
  if (!faseMutanteEtapasV2(cp) || !etapa || recurso.fluxo !== cp.fluxo || recurso.etapaId !== etapa.id || recurso.chaveAlvo !== etapa.alvo) throw new Error("Intenção fora da etapa mutante autorizada.");
  if (!recente(cp.ultimaVerificacaoEm, agora)) throw new Error("A preparação da escrita precisa de leitura remota atual.");
  if (cp.fluxo === "SHOPEE_IMPULSIONAMENTO") {
    const b = cp.impulsionamento;
    if (!fonteAtual(cp, agora)) throw new Error("Atualize o calendário do mês atual antes de impulsionar.");
    if (b.vagasEsgotadas || b.candidatos.filter(c => c.estado === "CONFIRMADO").length >= b.limite) throw new Error("Não há autorização para outro impulsionamento.");
    const prioridade = [...b.candidatos].filter(c => c.estado === "PENDENTE").sort((a, b) => b.saldoERP - a.saldoERP || a.ordemERP - b.ordemERP)[0];
    if (!prioridade?.anuncioId || prioridade.anuncioId !== recurso.chaveAlvo) throw new Error("A etapa não respeita a prioridade individual do estoque ERP.");
  }
}

export function validarTransicaoEtapasV2(anterior: CheckpointEtapasV2, proximo: CheckpointEtapasV2, agora: Date) {
  checkpointEtapasV2Schema.parse(anterior); checkpointEtapasV2Schema.parse(proximo);
  if (anterior.reconciliacaoObrigatoria && !proximo.reconciliacaoObrigatoria &&
    (faseAtualEtapasV2(anterior) !== "PREPARAR" || !recente(proximo.ultimaVerificacaoEm, agora))) throw new Error("Reconciliação exige leitura atual na preparação.");
  if (anterior.fluxo !== proximo.fluxo || JSON.stringify(anterior.contexto) !== JSON.stringify(proximo.contexto)) throw new Error("Fluxo ou contexto ancorado mudou.");
  if (anterior.objetivo !== null && (anterior.objetivo !== proximo.objetivo || JSON.stringify(anterior.criteriosConclusao) !== JSON.stringify(proximo.criteriosConclusao))) throw new Error("Objetivo e critérios preparados são imutáveis.");
  if (faseAtualEtapasV2(anterior) !== "PREPARAR" && (anterior.plano.length !== proximo.plano.length || anterior.plano.some((e, i) => e.id !== proximo.plano[i]?.id))) throw new Error("Somente PREPARAR pode estender o plano.");
  for (const [indice, e] of anterior.plano.entries()) {
    const p = proximo.plano[indice];
    if (!p || e.id !== p.id || e.alvo !== p.alvo || e.descricao !== p.descricao || e.tipo !== p.tipo || e.obrigatoria !== p.obrigatoria) throw new Error("Etapa ancorada removida, reordenada ou alterada.");
    if (e.estado === "CONFIRMADA" && p.estado !== "CONFIRMADA") throw new Error("Confirmação histórica não pode ser removida.");
    if (e.confirmadoEm && p.confirmadoEm && new Date(p.confirmadoEm) < new Date(e.confirmadoEm)) throw new Error("Data de comprovação regrediu.");
  }
  const alteradas = proximo.plano.filter(e => e.estado !== "PENDENTE" && JSON.stringify(e) !== JSON.stringify(anterior.plano.find(p => p.id === e.id)));
  if (faseAtualEtapasV2(anterior) === "EXECUTAR" && alteradas.some(e => e.id !== etapaPendenteV2(anterior)?.id)) throw new Error("Somente uma etapa autorizada pode avançar por execução.");
  const novasMutacoes = alteradas.filter(e => e.tipo === "MUTACAO" && e.estado === "CONFIRMADA" && anterior.plano.find(p => p.id === e.id)?.estado !== "CONFIRMADA");
  if (faseAtualEtapasV2(anterior) !== "EXECUTAR" && novasMutacoes.some(e =>
    !anterior.ultimaOperacaoIncerta || e.id !== anterior.ultimaOperacaoIncerta.recurso.etapaId || e.alvo !== anterior.ultimaOperacaoIncerta.recurso.chaveAlvo)) throw new Error("Preparação/verificação só pode reconciliar a mutação da intenção ancorada.");
  if (!anterior.ultimaOperacaoIncerta && proximo.ultimaOperacaoIncerta || anterior.ultimaOperacaoIncerta && proximo.ultimaOperacaoIncerta && JSON.stringify(anterior.ultimaOperacaoIncerta) !== JSON.stringify(proximo.ultimaOperacaoIncerta)) throw new Error("O agente não pode inventar ou substituir a operação incerta.");
  if (anterior.ultimaOperacaoIncerta && !proximo.ultimaOperacaoIncerta && (faseAtualEtapasV2(anterior) !== "PREPARAR" || proximo.reconciliacaoObrigatoria || !recente(proximo.ultimaVerificacaoEm, agora))) throw new Error("Operação incerta exige reconciliação atual em PREPARAR.");
  for (const e of alteradas) if (!recente(e.confirmadoEm, agora)) throw new Error("Comprovação alterada precisa ser atual.");
  if (proximo.ultimaVerificacaoEm && new Date(proximo.ultimaVerificacaoEm) > agora) throw new Error("Verificação no futuro.");
  if (anterior.ultimaVerificacaoEm && proximo.ultimaVerificacaoEm && new Date(proximo.ultimaVerificacaoEm) < new Date(anterior.ultimaVerificacaoEm)) throw new Error("A última verificação remota não pode regredir.");
  if (anterior.fluxo === "SHOPEE_IMPULSIONAMENTO" && proximo.fluxo === "SHOPEE_IMPULSIONAMENTO") {
    const a = anterior.impulsionamento, p = proximo.impulsionamento;
    if (a.verificacaoFinal?.iniciadaEm !== p.verificacaoFinal?.iniciadaEm) throw new Error("A âncora da conferência final pertence ao servidor.");
    if (a.verificacaoFinal && p.verificacaoFinal) {
      if (faseAtualEtapasV2(anterior) === "VERIFICAR" && (JSON.stringify(a.candidatos) !== JSON.stringify(p.candidatos) || JSON.stringify(anterior.plano) !== JSON.stringify(proximo.plano))) throw new Error("Conferência final não altera candidatos nem ações já confirmadas.");
      const anteriores = a.verificacaoFinal.anuncios, atuais = p.verificacaoFinal.anuncios;
      if (anteriores.some((v, i) => JSON.stringify(v) !== JSON.stringify(atuais[i])) || atuais.length < anteriores.length || atuais.length > anteriores.length + 1) throw new Error("Conferência final deve preservar leituras e avançar um anúncio por fase.");
      const nova = atuais[anteriores.length];
      if (nova && (faseAtualEtapasV2(anterior) !== "VERIFICAR" || nova.anuncioId !== proximaConferenciaFinal(anterior)?.anuncioId || !recente(nova.verificadoEm, agora) || new Date(nova.verificadoEm) < new Date(a.verificacaoFinal.iniciadaEm))) throw new Error("Conferência fora do anúncio autorizado ou sem leitura atual.");
    }
    const mudouPeriodo = JSON.stringify(a.fonte.calendario && [a.fonte.calendario.ano, a.fonte.calendario.mes]) !== JSON.stringify(p.fonte.calendario && [p.fonte.calendario.ano, p.fonte.calendario.mes]);
    if (p.fonte.calendario && JSON.stringify(p.fonte.calendario) !== JSON.stringify(a.fonte.calendario) &&
      (faseAtualEtapasV2(anterior) !== "PREPARAR" || !fonteAtual(proximo, agora))) throw new Error("Fonte exige leitura atual do calendário em PREPARAR.");
    if (a.fonte.calendario && !p.fonte.calendario) throw new Error("A origem do calendário não pode ser removida.");
    if (anterior.objetivo !== null && a.limite !== p.limite || !mudouPeriodo && (a.fonte.paginasLidas.some(v => !p.fonte.paginasLidas.includes(v)) || p.fonte.pagina < a.fonte.pagina || a.fonte.coberturaCompleta && !p.fonte.coberturaCompleta || a.fonte.esgotada && !p.fonte.esgotada)) throw new Error("Limite ou cobertura de candidatos regrediu.");
    for (const c of a.candidatos) {
      const atual = p.candidatos.find(x => x.sku === c.sku);
      if (!atual || c.estampa !== atual.estampa || c.ordemERP !== atual.ordemERP || c.anuncioId !== null && c.anuncioId !== atual.anuncioId || c.estado === "CONFIRMADO" && (atual.estado !== "CONFIRMADO" || c.saldoERP !== atual.saldoERP)) throw new Error("Candidato ancorado ou confirmação histórica alterados.");
      if (c.saldoERP !== atual.saldoERP && (faseAtualEtapasV2(anterior) !== "PREPARAR" || !recente(proximo.ultimaVerificacaoEm, agora))) throw new Error("Saldo ERP alterado exige preparação com nova leitura atual.");
      if (c.estado === "INELEGIVEL" && atual.estado !== "INELEGIVEL") throw new Error("Descarte comprovado não pode voltar a pendente.");
      if (c.estado === "JA_ATIVO" && atual.estado === "CONFIRMADO") throw new Error("Impulsionamento anterior não pode ser atribuído à execução atual.");
      if (c.estado === "JA_ATIVO" && atual.estado !== "JA_ATIVO") throw new Error("Anúncio já ativo permanece encerrado para este lote.");
      if (c.verificadoEm && atual.verificadoEm && new Date(atual.verificadoEm) < new Date(c.verificadoEm)) throw new Error("A observação do candidato não pode regredir.");
    }
    const novos = p.candidatos.filter(c => c.estado === "CONFIRMADO" && a.candidatos.find(x => x.sku === c.sku)?.estado !== "CONFIRMADO");
    if (novos.length > 1 || novos.some(c => c.anuncioId !== etapaPendenteV2(anterior)?.alvo && c.anuncioId !== anterior.ultimaOperacaoIncerta?.recurso.chaveAlvo)) throw new Error("Impulsionamento confirmado fora da etapa autorizada.");
    if (novos.length && !faseMutanteEtapasV2(anterior) && !anterior.ultimaOperacaoIncerta) throw new Error("Somente execução ou reconciliação da intenção pode confirmar impulsionamento.");
    for (const c of p.candidatos.filter(c => c.estado !== "PENDENTE" && JSON.stringify(c) !== JSON.stringify(a.candidatos.find(x => x.sku === c.sku)))) if (!recente(c.verificadoEm, agora)) throw new Error("Observação de impulsionamento precisa ser atual.");
    if (p.vagasEsgotadas && (!a.vagasEsgotadas || p.vagasVerificadasEm !== a.vagasVerificadasEm) && !recente(p.vagasVerificadasEm, agora)) throw new Error("Limite de vagas exige leitura atual.");
  }
}

export function validarConclusaoEtapasV2(resposta: RespostaEtapasV2, agora: Date) {
  respostaEtapasV2Schema.parse(resposta);
  if (!["SUCESSO", "SEM_TRABALHO"].includes(resposta.desfecho) || !resposta.checkpoint) return;
  const cp = resposta.checkpoint;
  if (!recente(cp.ultimaVerificacaoEm, agora)) throw new Error("Conclusão exige verificação remota atual.");
  if (cp.fluxo === "SHOPEE_IMPULSIONAMENTO") {
    if (cp.impulsionamento.vagasEsgotadas && !recente(cp.impulsionamento.vagasVerificadasEm, agora)) throw new Error("Vagas esgotadas precisam de confirmação atual.");
    const final = cp.impulsionamento.verificacaoFinal;
    if (final) {
      if (agora.getTime() - new Date(final.iniciadaEm).getTime() > 1_200_000 || proximaConferenciaFinal(cp) ||
        final.anuncios.some(v => new Date(v.verificadoEm) > agora || new Date(v.verificadoEm) < new Date(final.iniciadaEm) || new Date(v.verificadoEm).getTime() + v.cronometroSegundos * 1000 <= agora.getTime())) throw new Error("Conferência final exige todos os anúncios lidos e cronômetros ainda ativos, em até vinte minutos.");
    } else if (cp.impulsionamento.candidatos.some(c => c.estado === "CONFIRMADO" && !recente(c.verificadoEm, agora))) throw new Error("Impulsionamentos precisam de cronômetro atual na verificação final.");
  }
}

export function reconciliarEtapasV2(cp: CheckpointEtapasV2, intencao: IntencaoEtapaV2 | null = null): CheckpointEtapasV2 {
  return checkpointEtapasV2Schema.parse({ ...cp, fase: "PREPARAR", reconciliacaoObrigatoria: true, ultimaOperacaoIncerta: intencao ?? cp.ultimaOperacaoIncerta });
}
export function alterouEstadoRemotoEtapasV2(anterior: CheckpointEtapasV2, proximo: CheckpointEtapasV2) {
  if (JSON.stringify(anterior.impulsionamento?.verificacaoFinal) !== JSON.stringify(proximo.impulsionamento?.verificacaoFinal)) return true;
  if (proximo.plano.some(e => e.estado !== "PENDENTE" && JSON.stringify(e) !== JSON.stringify(anterior.plano.find(p => p.id === e.id)))) return true;
  if (anterior.fluxo === "SHOPEE_IMPULSIONAMENTO" && proximo.fluxo === "SHOPEE_IMPULSIONAMENTO") return proximo.impulsionamento.vagasEsgotadas !== anterior.impulsionamento.vagasEsgotadas || proximo.impulsionamento.vagasVerificadasEm !== anterior.impulsionamento.vagasVerificadasEm || proximo.impulsionamento.candidatos.some(c => c.estado !== "PENDENTE" && JSON.stringify(c) !== JSON.stringify(anterior.impulsionamento.candidatos.find(p => p.sku === c.sku)));
  return false;
}
export function hashProgressoEtapasV2(cp: CheckpointEtapasV2) {
  return createHash("sha256").update(JSON.stringify([cp.objetivo, cp.criteriosConclusao, cp.plano.map(e => [e.id, e.alvo, e.tipo, e.estado]), cp.semTrabalhoComprovado,
    cp.fluxo === "SHOPEE_IMPULSIONAMENTO" ? [cp.impulsionamento.fonte.pagina, [...cp.impulsionamento.fonte.paginasLidas].sort((a, b) => a - b), cp.impulsionamento.fonte.esgotada, cp.impulsionamento.fonte.coberturaCompleta, cp.impulsionamento.vagasEsgotadas,
      [...cp.impulsionamento.candidatos].sort((a, b) => a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0).map(c => [c.sku, c.anuncioId, c.estado]), cp.impulsionamento.verificacaoFinal?.anuncios.map(v => v.anuncioId) ?? []] : null,
  ])).digest("hex");
}
export function resumoEtapasV2(cp: CheckpointEtapasV2, revisao: number, pendencia: string | null = null) {
  return { fluxo: cp.fluxo, fase: cp.fase, capacidade: cp.fluxo === "SHOPEE_IMPULSIONAMENTO" ? cp.impulsionamento.limite : Math.max(1, cp.plano.length),
    habilitados: cp.fluxo === "SHOPEE_IMPULSIONAMENTO" ? cp.impulsionamento.candidatos.filter(c => c.estado === "CONFIRMADO").length : cp.plano.filter(e => e.estado === "CONFIRMADA").length,
    vinculos: cp.impulsionamento?.candidatos.filter(c => c.anuncioId !== null).length ?? 0,
    descartes: cp.impulsionamento?.candidatos.filter(c => c.estado === "INELEGIVEL").length ?? 0,
    jaAtivos: cp.impulsionamento?.candidatos.filter(c => c.estado === "JA_ATIVO").length ?? 0,
    candidatos: cp.fluxo === "SHOPEE_IMPULSIONAMENTO" ? cp.impulsionamento.candidatos.length : cp.plano.length,
    ultimaEvolucaoEm: cp.ultimaVerificacaoEm, ofertaId: null, pendencia, revisao };
}
export type ResumoEtapasV2 = ReturnType<typeof resumoEtapasV2>;
export function proximaConferenciaFinal(cp: CheckpointEtapasV2) {
  const b = cp.impulsionamento;
  return b?.candidatos.find(c => c.estado === "CONFIRMADO" && !b.verificacaoFinal?.anuncios.some(v => v.anuncioId === c.anuncioId));
}
export function jsonSchemaRespostaEtapasV2() {
  const schema = z.toJSONSchema(respostaEtapasV2Schema, { target: "draft-7", unrepresentable: "any", io: "input" });
  const normalizar = (valor: unknown) => {
    if (!valor || typeof valor !== "object") return;
    if (Array.isArray(valor)) { valor.forEach(normalizar); return; }
    const registro = valor as Record<string, unknown>;
    delete registro.default;
    // Fluxos têm literais diferentes; anyOf preserva a união e é aceito pelo CLI.
    if (Array.isArray(registro.oneOf)) { registro.anyOf = registro.oneOf; delete registro.oneOf; }
    if (registro.properties && typeof registro.properties === "object" && !Array.isArray(registro.properties)) registro.required = Object.keys(registro.properties);
    Object.values(registro).forEach(normalizar);
  };
  normalizar(schema); return schema;
}
