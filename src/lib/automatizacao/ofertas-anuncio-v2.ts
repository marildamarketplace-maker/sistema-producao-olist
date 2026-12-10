import { createHash } from "node:crypto";
import { z } from "zod";
import { faseV2Schema, LIMITES_V2 } from "./protocolo-v2";
import { tamanhoCheckpointJsonbV2 } from "./tamanho-checkpoint-v2";
export const FLUXO_OFERTAS_ANUNCIO = "SHOPEE_OFERTA_ANUNCIO" as const;
export const CAPACIDADE_OFERTAS_ANUNCIO = "ofertas-shopee.anuncio.v3" as const;
const id = z.string().regex(/^\d{1,30}$/), instante = z.iso.datetime({ offset: true });
const texto = z.string().trim().min(1).max(160).refine(v => !/[\u0000-\u001f]/.test(v));
const unicos = <T>(itens: T[], chave: (i: T) => string) => new Set(itens.map(chave)).size === itens.length;
export const varianteOfertaSchema = z.object({ varianteId: id, sku: texto, elegivel: z.boolean(),
    precoOriginalCentavos: z.number().int().positive().max(999999999), saldoPermitido: z.number().int().min(0).max(999999999),
    precoOfertaCentavos: z.number().int().min(0).max(999999999), estoqueCampanha: z.number().int().min(0).max(100),
    habilitada: z.boolean(), compraSemLimite: z.boolean(),
}).strict();
const variantes = z.array(varianteOfertaSchema).min(1).max(50).refine(v => unicos(v, x => x.varianteId));
export const candidatoOfertaSchema = z.object({ anuncioId: id, sku: texto, saldoERP: z.number().finite().positive().max(999999999),
    ordemERP: z.number().int().nonnegative().max(999999), variantes,
}).strict();
const periodoEntradaSchema = z.object({ inicio: instante, fim: instante, capacidade: z.number().int().min(1).max(20),
    ofertaId: id.nullable(), origem: z.enum(["VAGA", "ROTINA", "ALHEIA"]), anunciosExistentes: z.array(id).max(20).refine(v => new Set(v).size === v.length),
}).strict();
const periodoSchema = periodoEntradaSchema.extend({ chave: z.string().regex(/^[a-f0-9]{32}$/),
    estado: z.enum(["PENDENTE", "COMPLETO", "SEM_TRABALHO", "PRESERVADO", "PARCIAL"]), motivo: z.string().max(160).nullable(),
    confirmados: z.number().int().min(0).max(20),
}).strict();
export const alvoOfertaSchema = z.object({ tipo: z.enum(["DESCOBRIR", "PREPARAR", "CONFERIR", "CRIAR", "PREENCHER", "RECONCILIAR"]),
    chave: z.string().min(1).max(160), periodo: z.string().nullable(), anuncioId: id.nullable(),
}).strict();
export type AlvoOferta = z.infer<typeof alvoOfertaSchema>;
export const intencaoOfertaSchema = z.object({ idOperacao: z.uuid(), alvo: alvoOfertaSchema }).strict();
export const checkpointOfertasSchema = z.object({ versao: z.literal(3), fluxo: z.literal(FLUXO_OFERTAS_ANUNCIO), fase: faseV2Schema,
    contexto: z.object({ dataBase: z.iso.date(), mesFonte: z.number().int().min(1).max(12), anoFonte: z.number().int().min(2020).max(2200), limiteInicio: instante, limiteFim: instante }).strict(),
    descoberta: z.object({ pagina: z.number().int().min(1).max(200), concluida: z.boolean() }).strict(),
    periodos: z.array(periodoSchema).max(100).refine(v => unicos(v, x => x.chave)),
    atual: z.object({ periodo: z.string(), pagina: z.number().int().min(1).max(200), posicao: z.number().int().min(0).max(999999),
        esgotada: z.boolean(), candidatos: z.array(candidatoOfertaSchema).max(20).refine(v => unicos(v, x => x.anuncioId)),
        conferidos: z.array(id).max(20).refine(v => new Set(v).size === v.length),
        ajustes: z.array(id).max(20).refine(v => new Set(v).size === v.length),
        confirmados: z.array(z.object({ anuncioId: id, prova: z.string().regex(/^[a-f0-9]{64}$/), verificadoEm: instante }).strict()).max(20).refine(v => unicos(v, x => x.anuncioId)),
        bloqueados: z.array(id).max(20), preparacaoCursor: z.string().max(160).nullable(),
    }).strict().nullable(),
    falhas: z.record(z.string().max(160), z.number().int().min(0).max(2)).refine(v => Object.keys(v).length <= 200),
    incerta: intencaoOfertaSchema.nullable(), ultimaVerificacaoEm: instante.nullable(),
}).strict().superRefine((v, ctx) => {
    const erro = (message: string) => ctx.addIssue({ code: "custom", message });
    if (tamanhoCheckpointJsonbV2(v) > LIMITES_V2.checkpointBytes - 4000)
        erro("Checkpoint acima do limite.");
    if (new Date(v.contexto.limiteFim) <= new Date(v.contexto.limiteInicio))
        erro("Janela inválida.");
    for (const p of v.periodos) {
        if (new Date(p.inicio) < new Date(v.contexto.limiteInicio) || new Date(p.fim) > new Date(v.contexto.limiteFim) || new Date(p.fim) <= new Date(p.inicio))
            erro("Período fora da janela.");
        if (p.origem === "VAGA" && p.ofertaId && !v.atual)
            erro("Campanha fora de contexto.");
    }
    if (v.atual && !v.periodos.some(p => p.chave === v.atual?.periodo && p.estado === "PENDENTE"))
        erro("Trabalho sem período ativo.");
});
export type CheckpointOfertas = z.infer<typeof checkpointOfertasSchema>;
export type ResultadoOferta = z.infer<typeof resultadoOfertaSchema>;
/** Envelope fechado: campos sem uso ficam nulos, mantendo schema de saída objeto. */
export const resultadoOfertaSchema = z.object({ alvo: z.string().min(1).max(160), observadoEm: instante,
    situacao: z.enum(["PERIODOS", "PREPARADO", "CAMPANHA", "CONFIRMADO", "AJUSTAR", "AUSENTE", "PREPARACAO_PARCIAL", "FALHA_LEITURA", "BLOQUEADO", "INCERTO"]),
    periodos: z.array(periodoEntradaSchema).max(20).nullable(), pagina: z.number().int().min(1).max(200).nullable(),
    paginaConcluida: z.boolean().nullable(), posicao: z.number().int().min(0).max(999999).nullable(), fonteEsgotada: z.boolean().nullable(),
    candidatos: z.array(candidatoOfertaSchema).max(5).nullable(), ofertaId: id.nullable(), anuncioId: id.nullable(), variantes: variantes.nullable(),
    todasVariantesConferidas: z.boolean(), statusAgendado: z.boolean(), listaReconsultada: z.boolean(), submetido: z.boolean(),
    cursorPreparacao: z.string().min(1).max(160).nullable(),
    motivo: z.enum(["NENHUM", "TIMEOUT", "ELEMENTO_INDISPONIVEL", "DIVERGENCIA", "LOGIN", "CAPTCHA", "OUTRO", "CAMPO_BUSCA_INDISPONIVEL", "VARIANTES_INDISPONIVEIS", "LISTA_OFERTAS_INDISPONIVEL"]),
}).strict();
export function inicialOfertas(agora: Date): CheckpointOfertas {
    const dataBase = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
    const fim = new Date(`${dataBase}T23:59:59-03:00`);
    fim.setUTCDate(fim.getUTCDate() + 2);
    return checkpointOfertasSchema.parse({ versao: 3, fluxo: FLUXO_OFERTAS_ANUNCIO, fase: "PREPARAR",
        contexto: { dataBase, mesFonte: Number(dataBase.slice(5, 7)), anoFonte: Number(dataBase.slice(0, 4)), limiteInicio: agora.toISOString(), limiteFim: fim.toISOString() },
        descoberta: { pagina: 1, concluida: false }, periodos: [], atual: null, falhas: {}, incerta: null, ultimaVerificacaoEm: null });
}
export const hashOferta = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
export function normalizarOfertas(entrada: CheckpointOfertas, agora: Date): CheckpointOfertas {
    const cp = checkpointOfertasSchema.parse(entrada);
    if (cp.incerta || !cp.descoberta.concluida)
        return cp;
    for (const p of cp.periodos)
        if (p.estado === "PENDENTE" && new Date(p.inicio) <= agora) {
            p.estado = "PARCIAL";
            p.motivo = "Período começou antes de finalizar; escritas suspensas.";
            if (cp.atual?.periodo === p.chave) {
                p.confirmados = cp.atual.confirmados.length;
                cp.atual = null;
            }
        }
    if (!cp.atual) {
        const p = cp.periodos.find(p => p.estado === "PENDENTE");
        if (p)
            cp.atual = { periodo: p.chave, pagina: 1, posicao: 0, esgotada: false, candidatos: [], conferidos: [], ajustes: [], confirmados: [], bloqueados: [], preparacaoCursor: null };
    }
    cp.fase = faseOferta(cp);
    return checkpointOfertasSchema.parse(cp);
}
export function alvoOferta(cp: CheckpointOfertas): AlvoOferta | null {
    if (cp.incerta)
        return { ...cp.incerta.alvo, tipo: "RECONCILIAR", chave: `reconciliar:${cp.incerta.idOperacao}` };
    if (!cp.descoberta.concluida)
        return { tipo: "DESCOBRIR", chave: `periodos:${cp.descoberta.pagina}`, periodo: null, anuncioId: null };
    const a = cp.atual, p = cp.periodos.find(p => p.chave === a?.periodo);
    if (!a || !p)
        return null;
    const existente = p.anunciosExistentes.find(id => !a.conferidos.includes(id) && !a.bloqueados.includes(id));
    if (existente)
        return { tipo: "CONFERIR", chave: `${p.chave}:conferir:${existente}`, periodo: p.chave, anuncioId: existente };
    const candidato = a.candidatos.find(c => !a.confirmados.some(v => v.anuncioId === c.anuncioId) && !a.bloqueados.includes(c.anuncioId));
    if (candidato)
        return { tipo: p.ofertaId ? "PREENCHER" : "CRIAR", chave: `${p.chave}:${p.ofertaId ? candidato.anuncioId : "criar"}`, periodo: p.chave, anuncioId: p.ofertaId ? candidato.anuncioId : null };
    return { tipo: "PREPARAR", chave: `${p.chave}:fonte:${a.pagina}:${a.posicao}`, periodo: p.chave, anuncioId: a.ajustes.find(id => !a.bloqueados.includes(id)) ?? null };
}
function faseOferta(cp: CheckpointOfertas) {
    const alvo = alvoOferta(cp);
    return alvo?.tipo === "CRIAR" ? "CRIAR" as const : alvo?.tipo === "PREENCHER" ? "PREENCHER" as const : alvo ? "PREPARAR" as const : "VERIFICAR" as const;
}
export const mutanteOferta = (alvo: AlvoOferta) => alvo.tipo === "CRIAR" || alvo.tipo === "PREENCHER";
export function validarEscritaOferta(cp: CheckpointOfertas, alvo: AlvoOferta, agora: Date) {
    const p = cp.periodos.find(p => p.chave === alvo.periodo);
    if (!mutanteOferta(alvo) || cp.incerta || !p || p.estado !== "PENDENTE" || new Date(p.inicio) <= agora || new Date(p.fim) > new Date(cp.contexto.limiteFim))
        throw new Error("Escrita fora do período autorizado.");
}
function variantesValidas(v: z.infer<typeof varianteOfertaSchema>[]) {
    return v.some(x => x.elegivel) && v.every(x => x.elegivel
        ? x.saldoPermitido > 0 && x.habilitada && x.compraSemLimite && x.precoOfertaCentavos === Math.round(x.precoOriginalCentavos * .85) && x.estoqueCampanha === Math.min(100, x.saldoPermitido)
        : !x.habilitada);
}
/** Redutor puro: o resultado altera somente o alvo escolhido pelo servidor. */
export function aplicarOferta(entrada: CheckpointOfertas, alvo: AlvoOferta, r: ResultadoOferta, agora: Date) {
    const cp = checkpointOfertasSchema.parse(entrada);
    if (r.alvo !== alvo.chave || new Date(r.observadoEm) > agora || agora.getTime() - new Date(r.observadoEm).getTime() > 300000)
        throw new Error("Alvo ou instante inválido.");
    if (r.submetido && !mutanteOferta(alvo))
        throw new Error("Leitura não admite submissão.");
    if (mutanteOferta(alvo) && !["INCERTO", "BLOQUEADO", "FALHA_LEITURA", "PREPARACAO_PARCIAL"].includes(r.situacao))
        validarEscritaOferta(cp, alvo, agora);
    if (r.situacao === "PREPARACAO_PARCIAL" && r.submetido)
        throw new Error("Preparação não confirma submissão.");
    let avancou = false, desfecho: "CONTINUAR" | "BLOQUEADA" | "INCERTA" = "CONTINUAR";
    const a = cp.atual, p = cp.periodos.find(p => p.chave === alvo.periodo);
    const incerta = alvo.tipo === "RECONCILIAR" ? cp.incerta : null;
    const tipo = incerta?.alvo.tipo ?? alvo.tipo;
    if (["FALHA_LEITURA", "BLOQUEADO", "INCERTO"].includes(r.situacao)) {
        if (r.motivo === "NENHUM")
            throw new Error("Falha exige categoria.");
        if (mutanteOferta(alvo) || alvo.tipo === "RECONCILIAR" || r.situacao === "INCERTO")
            return { checkpoint: cp, desfecho: "INCERTA" as const, avancou };
        if (["LOGIN", "CAPTCHA"].includes(r.motivo) || r.situacao === "BLOQUEADO")
            return { checkpoint: cp, desfecho: "BLOQUEADA" as const, avancou };
        cp.falhas[alvo.chave] = Math.min(2, (cp.falhas[alvo.chave] ?? 0) + 1);
        if (cp.falhas[alvo.chave] >= 2) {
            if (a && p && alvo.anuncioId) {
                p.estado = "PARCIAL";
                p.motivo = `Duas falhas no anúncio ${alvo.anuncioId}: ${r.motivo}`;
                p.confirmados = a.confirmados.length;
                cp.atual = null;
                avancou = true;
            }
            else if (p) {
                p.estado = "PARCIAL";
                p.motivo = `Duas falhas sem avanço: ${r.motivo}`;
                p.confirmados = a?.confirmados.length ?? 0;
                cp.atual = null;
                avancou = true;
            }
            else
                desfecho = "BLOQUEADA";
        }
    }
    else {
        if (r.motivo !== "NENHUM")
            throw new Error("Resultado incompatível com motivo.");
        if (tipo === "DESCOBRIR" && r.situacao === "PERIODOS") {
            if (!r.periodos || r.pagina !== cp.descoberta.pagina || r.paginaConcluida === null || !r.listaReconsultada)
                throw new Error("Descoberta incompleta.");
            for (const dado of r.periodos) {
                if (new Date(dado.inicio) <= agora || new Date(dado.inicio) < new Date(cp.contexto.limiteInicio) || new Date(dado.fim) > new Date(cp.contexto.limiteFim) || new Date(dado.fim) <= new Date(dado.inicio))
                    throw new Error("Período fora da janela.");
                if (dado.origem !== "VAGA" && !dado.ofertaId || dado.origem === "VAGA" && (dado.ofertaId || dado.anunciosExistentes.length))
                    throw new Error("Identidade de oferta inválida.");
                const chave = hashOferta(["meuryshop", new Date(dado.inicio).toISOString(), new Date(dado.fim).toISOString()]).slice(0, 32);
                const existente = cp.periodos.find(p => p.chave === chave);
                if (existente) {
                    if (existente.ofertaId !== dado.ofertaId || existente.capacidade !== dado.capacidade || existente.origem !== dado.origem || hashOferta(existente.anunciosExistentes) !== hashOferta(dado.anunciosExistentes))
                        throw new Error("Período mudou entre páginas; reinspeção necessária.");
                    continue;
                }
                cp.periodos.push({ ...dado, chave, estado: dado.origem === "ALHEIA" ? "PRESERVADO" : "PENDENTE", motivo: dado.origem === "ALHEIA" ? "Oferta existente sem autoria da rotina comprovada; preservada." : null, confirmados: 0 });
                avancou = true;
            }
            cp.periodos.sort((a, b) => new Date(a.inicio).getTime() - new Date(b.inicio).getTime() || a.chave.localeCompare(b.chave));
            cp.descoberta.concluida = r.paginaConcluida;
            cp.descoberta.pagina += r.paginaConcluida ? 0 : 1;
            avancou = true;
        }
        else if (a && p) {
            if (tipo === "PREPARAR" && r.situacao === "PREPARADO") {
                if (!r.candidatos || r.pagina !== a.pagina || r.posicao === null || r.paginaConcluida === null || r.fonteEsgotada === null)
                    throw new Error("Fonte incompleta.");
                if (!r.paginaConcluida && r.posicao <= a.posicao || r.fonteEsgotada && !r.paginaConcluida)
                    throw new Error("Cursor sem avanço.");
                for (const c of r.candidatos) {
                    if (alvo.anuncioId && c.anuncioId !== alvo.anuncioId || a.confirmados.some(x => x.anuncioId === c.anuncioId) || a.bloqueados.includes(c.anuncioId))
                        throw new Error("Candidato fora do alvo.");
                    const anterior = a.candidatos.findIndex(x => x.anuncioId === c.anuncioId);
                    if (anterior >= 0)
                        a.candidatos[anterior] = c;
                    else
                        a.candidatos.push(c);
                }
                if (a.candidatos.length + a.confirmados.filter(x => !a.candidatos.some(c => c.anuncioId === x.anuncioId)).length > p.capacidade)
                    throw new Error("Capacidade excedida.");
                a.pagina += r.paginaConcluida && !r.fonteEsgotada ? 1 : 0;
                a.posicao = r.paginaConcluida ? 0 : r.posicao;
                a.esgotada = r.fonteEsgotada;
                avancou = true;
            }
            else if (tipo === "CRIAR" && r.situacao === "CAMPANHA") {
                if (!r.ofertaId || !r.listaReconsultada || !r.statusAgendado || p.ofertaId)
                    throw new Error("Cabeçalho inválido.");
                p.ofertaId = r.ofertaId;
                p.origem = "ROTINA";
                avancou = true;
            }
            else if (["PREENCHER", "CONFERIR"].includes(tipo) && r.situacao === "CONFIRMADO") {
                if (r.anuncioId !== (incerta?.alvo.anuncioId ?? alvo.anuncioId) || r.ofertaId !== p.ofertaId || !r.statusAgendado || !r.todasVariantesConferidas || !r.variantes || !variantesValidas(r.variantes))
                    throw new Error("Comprovação incompleta.");
                const candidato = a.candidatos.find(c => c.anuncioId === r.anuncioId);
                if (tipo === "PREENCHER" && (!r.listaReconsultada || !candidato || candidato.variantes.length !== r.variantes.length || candidato.variantes.some(v => !r.variantes?.some(x => x.varianteId === v.varianteId && x.precoOriginalCentavos === v.precoOriginalCentavos && x.elegivel === v.elegivel && x.saldoPermitido === v.saldoPermitido))))
                    throw new Error("Variantes fora da seleção.");
                if (a.confirmados.some(x => x.anuncioId === r.anuncioId))
                    throw new Error("Anúncio já confirmado.");
                a.confirmados.push({ anuncioId: r.anuncioId!, prova: hashOferta(r), verificadoEm: r.observadoEm });
                a.conferidos = [...new Set([...a.conferidos, r.anuncioId!])];
                a.ajustes = a.ajustes.filter(x => x !== r.anuncioId);
                a.preparacaoCursor = null;
                avancou = true;
            }
            else if (tipo === "CONFERIR" && r.situacao === "AJUSTAR" && r.anuncioId === alvo.anuncioId) {
                a.conferidos.push(r.anuncioId!);
                a.ajustes.push(r.anuncioId!);
                avancou = true;
            }
            else if (alvo.tipo === "RECONCILIAR" && r.situacao === "AUSENTE" && r.listaReconsultada) {
                // Leitura conclusiva permite tentar a intenção original em outra fase.
                avancou = true;
            }
            else if (tipo === "PREENCHER" && r.situacao === "PREPARACAO_PARCIAL" && r.anuncioId === alvo.anuncioId && r.cursorPreparacao && a.preparacaoCursor !== r.cursorPreparacao) {
                a.preparacaoCursor = r.cursorPreparacao;
                avancou = true;
            }
            else
                throw new Error("Resultado incompatível com operação.");
            if (incerta && avancou)
                cp.incerta = null;
        }
        else
            throw new Error("Período não autorizado.");
        if (avancou) {
            delete cp.falhas[alvo.chave];
            cp.ultimaVerificacaoEm = r.observadoEm;
        }
    }
    if (cp.atual) {
        const a = cp.atual, p = cp.periodos.find(p => p.chave === a.periodo)!;
        if (a.confirmados.length >= p.capacidade || a.esgotada && !a.candidatos.some(c => !a.confirmados.some(x => x.anuncioId === c.anuncioId) && !a.bloqueados.includes(c.anuncioId)) && !p.anunciosExistentes.some(id => !a.conferidos.includes(id) && !a.bloqueados.includes(id))) {
            p.confirmados = a.confirmados.length;
            p.estado = a.bloqueados.length || a.ajustes.length ? "PARCIAL" : p.confirmados ? "COMPLETO" : p.ofertaId ? "PARCIAL" : "SEM_TRABALHO";
            p.motivo = p.estado === "PARCIAL" ? "Oferta com pendências; confirmações preservadas." : null;
            cp.atual = null;
        }
    }
    return { checkpoint: normalizarOfertas(cp, agora), desfecho, avancou };
}
export function resumoOfertas(cp: CheckpointOfertas, revisao: number, pendencia: string | null = null) {
    const p = cp.periodos.find(p => p.chave === cp.atual?.periodo) ?? cp.periodos.at(-1);
    return { fase: cp.fase, fluxo: cp.fluxo, capacidade: p?.capacidade ?? 20, habilitados: cp.atual?.confirmados.length ?? p?.confirmados ?? 0,
        candidatos: cp.atual?.candidatos.length ?? p?.confirmados ?? 0, ultimaEvolucaoEm: cp.ultimaVerificacaoEm, ofertaId: p?.ofertaId ?? null, pendencia, revisao,
        periodos: cp.periodos.map(p => ({ chave: p.chave, inicio: p.inicio, fim: p.fim, estado: p.estado, motivo: p.motivo, confirmados: cp.atual?.periodo === p.chave ? cp.atual.confirmados.length : p.confirmados, capacidade: p.capacidade })),
        periodosTotal: cp.periodos.length, periodosResolvidos: cp.periodos.filter(p => p.estado !== "PENDENTE" && p.estado !== "PARCIAL").length,
        anunciosConfirmadosTotal: cp.periodos.reduce((n, p) => n + p.confirmados, 0) + (cp.atual?.confirmados.length ?? 0), parcial: cp.periodos.some(p => p.estado === "PARCIAL") || !!pendencia && /limite global|resultado parcial/i.test(pendencia),
    };
}
export function reconciliarOfertas(cp: CheckpointOfertas, intencao?: unknown) {
    const novo = checkpointOfertasSchema.parse(cp);
    if (intencao) {
        const i = intencaoOfertaSchema.parse(intencao), p = novo.periodos.find(p => p.chave === i.alvo.periodo);
        const confirmado = i.alvo.tipo === "CRIAR" ? !!p?.ofertaId : p?.estado === "COMPLETO" || novo.atual?.periodo === p?.chave && novo.atual?.confirmados.some(c => c.anuncioId === i.alvo.anuncioId);
        novo.incerta = confirmado ? null : i;
    }
    novo.fase = "PREPARAR";
    return novo;
}
export function schemaResultadoOferta() { return z.toJSONSchema(resultadoOfertaSchema, { target: "draft-7", io: "input" }); }

/** Retomada humana reabre somente preparação sem nenhum efeito comercial. */
export function retomarPreparacaoOfertas(entrada: CheckpointOfertas, agora: Date) {
    const cp = reconciliarOfertas(entrada);
    if (cp.incerta) return cp;
    for (const p of cp.periodos) {
        if (p.estado !== "PARCIAL" || p.confirmados !== 0 || p.ofertaId !== null || p.origem !== "VAGA" || !p.motivo?.startsWith("Duas falhas sem avanço:") || new Date(p.inicio) <= agora) continue;
        p.estado = "PENDENTE"; p.motivo = null;
        for (const chave of Object.keys(cp.falhas)) if (chave.startsWith(`${p.chave}:fonte:`)) delete cp.falhas[chave];
    }
    return normalizarOfertas(cp, agora);
}
