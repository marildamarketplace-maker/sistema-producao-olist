import { montarConsultaDivulgacao, serializarPaginaDivulgacao } from "../calendario-comercial/divulgacao-consulta";
import { eventosParaDivulgar } from "../calendario-comercial/divulgacao";
import { fonteOfertasSchema } from "./fonte-ofertas";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type ExecucaoAutomatizacao, type TentativaAutomatizacao } from "@prisma/client";
import { alvoOferta, alvoOfertaSchema, aplicarOferta, checkpointOfertasSchema, hashOferta, inicialOfertas, intencaoOfertaSchema, mutanteOferta, normalizarOfertas, reconciliarOfertas, resultadoOfertaSchema, resumoOfertas, validarEscritaOferta } from "./ofertas-anuncio-v2";
import { LIMITES_V2, versoesTrabalhoV2Schema } from "./protocolo-v2";
import type { OperacaoConsumidorV2 } from "./protocolo-fluxos-v2";
import { encerrarFaseV2 } from "./encerramento-fase-v2";
import { notificarFimV2 } from "./notificacao-v2";
import { ConflitoAutomatizacao } from "./recurso-browser";
import { prazoReservaMs } from "./renovacao";
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
type Escopo = {
    id: string;
    aplicativoId: string;
};
type Tx = Prisma.TransactionClient;
type Execucao = ExecucaoAutomatizacao & {
    versao: {
        id: string;
        numero: number;
        markdown: string;
    };
};
const resultadoSeguro = "Shopee: progresso da oferta salvo; confira períodos e anúncios no histórico.";
/** Chamado dentro do mesmo lock de aplicativo da fila comum. */
export async function reservarOfertaAnuncio(tx: Tx, ex: Execucao, escopo: Escopo, auditoria: {
    workerBuild: string;
    cli: string;
}, agora: Date) {
    if (ex.intencaoV2) {
        await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { status: "QUARENTENA" } });
        await tx.recursoBrowserAutomatizacao.update({ where: { aplicativoId: escopo.aplicativoId }, data: { estado: "QUARENTENA", execucaoId: ex.id, motivo: "INTENCAO_NAO_ENCERRADA" } });
        return { trabalho: null, aguardarMs: 30000 };
    }
    const cp = normalizarOfertas(ex.checkpointV2 ? checkpointOfertasSchema.parse(ex.checkpointV2) : inicialOfertas(agora), agora);
    const alvo = alvoOferta(cp), reserva = randomUUID();
    const restante = ex.iniciadaV2 ? LIMITES_V2.execucaoMs - (agora.getTime() - ex.iniciadaV2.getTime()) : LIMITES_V2.execucaoMs;
    if (ex.fasesV2 >= LIMITES_V2.maxFases || restante < 10000 || !alvo) {
        const parcial = cp.periodos.some(p => p.estado === "PARCIAL" || p.estado === "PENDENTE") || !cp.descoberta.concluida;
        const status = parcial ? "FALHA_FINAL" : "CONCLUIDA";
        const resultado = parcial ? "Shopee: resultado parcial. Limite de 100 fases/duas horas ou janela atingido; provas preservadas e períodos restantes no histórico. Sem retentativa automática." : "Shopee: períodos resolvidos com provas salvas; sem ações adicionais.";
        await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { status, checkpointV2: json(cp), resumoV2: json(resumoOfertas(cp, ex.revisaoCheckpoint, parcial ? resultado : null)) } });
        await tx.tentativaAutomatizacao.create({ data: { id: reserva, execucaoId: ex.id, worker: escopo.id, rodada: ex.rodada, status, encerradaEm: agora, resultado } });
        await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, tipo: parcial ? "LIMITE_EXECUCAO" : "CONCLUSAO_DETERMINISTICA", dados: { motivo: resultado } } });
        await notificarFimV2(tx, escopo.aplicativoId, ex.rotinaId, reserva, status, resultado, resultado, agora);
        return { trabalho: null, aguardarMs: 30000 };
    }
    const hashPrompt = createHash("sha256").update(ex.versao.markdown).digest("hex");
    if (ex.versoesV2 && versoesTrabalhoV2Schema.parse(ex.versoesV2).hashPrompt !== hashPrompt)
        throw new ConflitoAutomatizacao("A habilidade ancorada mudou.");
    const versoes = { tarefaId: ex.versao.id, tarefaNumero: ex.versao.numero, compartilhadaId: null, hashPrompt, workerBuild: auditoria.workerBuild, cli: auditoria.cli };
    const reservaAte = new Date(agora.getTime() + prazoReservaMs);
    await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: {
            status: "EM_EXECUCAO", reserva, reservaAte, worker: escopo.id, checkpointV2: json(cp), resumoV2: json(resumoOfertas(cp, ex.revisaoCheckpoint)),
            versoesV2: json(versoes), iniciadaV2: ex.iniciadaV2 ?? agora, fasesV2: { increment: 1 }, hashInicioV2: hashOferta(cp),
        } });
    await tx.tentativaAutomatizacao.create({ data: { id: reserva, execucaoId: ex.id, worker: escopo.id, rodada: ex.rodada } });
    await tx.recursoBrowserAutomatizacao.update({ where: { aplicativoId: escopo.aplicativoId }, data: { estado: "OCUPADO", reserva, reservaAte, execucaoId: ex.id, worker: escopo.id, motivo: null, atualizadoEm: agora, revisao: { increment: 1 } } });
    await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, reserva, tipo: "FASE_INICIADA", dados: json({ fase: cp.fase, alvoOferta: alvo, workerBuild: auditoria.workerBuild, cli: auditoria.cli }) } });
    return { trabalho: { fluxo: cp.fluxo, execucaoId: ex.id, reserva, revisao: ex.revisaoCheckpoint, checkpoint: cp, alvoOferta: alvo,
            timeoutMs: Math.min(300000, restante), versoes, markdown: ex.versao.markdown }, aguardarMs: 0 };
}
/** Posse e lease são verificadas pelo coordenador antes desta função. */
export async function persistirOfertaAnuncio(o: {
    tx: Tx;
    ex: ExecucaoAutomatizacao;
    tentativa: TentativaAutomatizacao;
    escopo: Escopo;
    op: OperacaoConsumidorV2;
    agora: Date;
}) {
    const { tx, ex, tentativa, escopo, op, agora } = o;
    if (!("reserva" in op) || !("revisaoEsperada" in op))
        throw new ConflitoAutomatizacao("Operação de oferta incompatível.");
    const cp = checkpointOfertasSchema.parse(ex.checkpointV2);
    const inicio = await tx.eventoAutomatizacaoV2.findFirst({ where: { execucaoId: ex.id, aplicativoId: escopo.aplicativoId, reserva: op.reserva, tipo: "FASE_INICIADA" }, select: { dados: true } });
    const d = inicio?.dados;
    const alvo = alvoOfertaSchema.parse(d && typeof d === "object" && !Array.isArray(d) ? d.alvoOferta : null);
    const intencao = ex.intencaoV2 ? intencaoOfertaSchema.parse(ex.intencaoV2) : null;
    if (op.acao === "resultado_oferta") {
        const chave = `oferta:${op.reserva}`;
        const previa = await tx.eventoAutomatizacaoV2.findUnique({ where: { execucaoId_idOperacao: { execucaoId: ex.id, idOperacao: chave } }, select: { dados: true } });
        if (previa) {
            if (!isDeepStrictEqual(previa.dados, json({ observacao: op.observacao, idOperacao: op.idOperacao })))
                throw new ConflitoAutomatizacao("Resultado já salvo com outro conteúdo.");
            return { ok: true as const, revisao: ex.revisaoCheckpoint };
        }
    }
    if (op.revisaoEsperada !== ex.revisaoCheckpoint)
        throw new ConflitoAutomatizacao("A revisão da oferta mudou.");
    if (op.acao === "fonte_oferta") {
        if (alvo.tipo !== "PREPARAR" || !cp.atual) throw new ConflitoAutomatizacao("Fonte disponível somente na preparação reservada.");
        const anterior = await tx.eventoAutomatizacaoV2.findFirst({ where: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, reserva: op.reserva, tipo: "FONTE_OFERTA" }, select: { dados: true } });
        if (anterior) return { ok: true as const, revisao: ex.revisaoCheckpoint, fonte: fonteOfertasSchema.parse(anterior.dados) };
        const eventos = eventosParaDivulgar({ mes: cp.contexto.mesFonte, regiao: "Nacional", pagina: cp.atual.pagina - 1 });
        await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
        const pagina = serializarPaginaDivulgacao(await tx.$queryRaw<unknown[]>(montarConsultaDivulgacao(escopo.aplicativoId, eventos, cp.atual.pagina - 1, agora)));
        const skus = pagina.produtos.map(p => p.sku);
        const vinculos = skus.length ? await tx.$queryRaw<{ sku: string; anuncioId: string }[]>(Prisma.sql`
          SELECT DISTINCT ON (c->>'sku') c->>'sku' AS sku, c->>'anuncioId' AS "anuncioId"
          FROM automatizacao_evento_v2 e CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.dados->'observacao'->'candidatos')='array' THEN e.dados->'observacao'->'candidatos' ELSE '[]'::jsonb END) c
          WHERE e."aplicativoId"=${escopo.aplicativoId}::uuid AND e."execucaoId"=${ex.id}::uuid
            AND e."idOperacao">='oferta:' AND e."idOperacao"<'oferta;'
            AND e.tipo='RESULTADO_OFERTA' AND e.dados->'observacao'->>'situacao'='PREPARADO'
            AND c->>'sku' IN (${Prisma.join(skus)}) AND c->>'anuncioId' ~ '^[0-9]{1,30}$'
          ORDER BY c->>'sku', e."criadoEm" DESC, e.id DESC LIMIT 20
        `) : [];
        const fonte = fonteOfertasSchema.parse({ pagina: cp.atual.pagina, posicao: cp.atual.posicao, temMais: pagina.temMais, consultadoEm: agora.toISOString(),
          produtos: pagina.produtos.map((p, i) => ({ sku: p.sku, anuncioId: vinculos.find(v => v.sku === p.sku)?.anuncioId ?? null, titulo: p.titulo.slice(0, 400), saldoERP: p.estoque, ordemERP: (cp.atual!.pagina - 1) * 20 + i })) });
        await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, reserva: op.reserva, tipo: "FONTE_OFERTA", dados: json(fonte) } });
        return { ok: true as const, revisao: ex.revisaoCheckpoint, fonte };
    }
    if (op.acao === "intencao_oferta") {
        if (!isDeepStrictEqual(op.alvo, alvo))
            throw new ConflitoAutomatizacao("Intenção fora do alvo da fase.");
        try {
            validarEscritaOferta(cp, alvo, agora);
        }
        catch {
            throw new ConflitoAutomatizacao("O período não permite esta escrita.");
        }
        if (intencao) {
            if (intencao.idOperacao === op.idOperacao && isDeepStrictEqual(intencao.alvo, alvo))
                return { ok: true as const, revisao: ex.revisaoCheckpoint };
            throw new ConflitoAutomatizacao("Outra intenção já está aberta.");
        }
        if (await tx.eventoAutomatizacaoV2.findUnique({ where: { execucaoId_idOperacao: { execucaoId: ex.id, idOperacao: op.idOperacao } }, select: { id: true } }))
            throw new ConflitoAutomatizacao("Intenção já encerrada.");
        await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, reserva: op.reserva, idOperacao: op.idOperacao, tipo: "INTENCAO", dados: json(op.alvo) } });
        await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { intencaoV2: json({ idOperacao: op.idOperacao, alvo }) } });
        return { ok: true as const, revisao: ex.revisaoCheckpoint };
    }
    if (op.acao === "resultado_oferta") {
        if (mutanteOferta(alvo) && (!intencao || op.idOperacao !== intencao.idOperacao) || !mutanteOferta(alvo) && op.idOperacao)
            throw new ConflitoAutomatizacao("Resultado sem intenção do alvo autorizado.");
        const r = resultadoOfertaSchema.parse(op.observacao);
        let fonteSemInteracao = false;
        if (alvo.tipo === "PREPARAR" && r.situacao === "PREPARADO") {
            const registroFonte = await tx.eventoAutomatizacaoV2.findFirst({ where: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, reserva: op.reserva, tipo: "FONTE_OFERTA" }, select: { dados: true } });
            if (registroFonte) {
                const fonte = fonteOfertasSchema.parse(registroFonte.dados);
                if (agora.getTime() - new Date(fonte.consultadoEm).getTime() > 300_000 || r.pagina !== fonte.pagina || r.posicao === null || r.posicao > fonte.produtos.length || r.paginaConcluida && r.posicao !== fonte.produtos.length || r.fonteEsgotada && (fonte.temMais || !r.paginaConcluida)
                    || r.candidatos?.some(c => !fonte.produtos.slice(fonte.posicao, r.posicao!).some(p => p.sku === c.sku && p.ordemERP === c.ordemERP && p.saldoERP > 0 && p.saldoERP === c.saldoERP))) throw new ConflitoAutomatizacao("Candidatos ou cursor fora da fonte ERP reservada.");
                fonteSemInteracao = r.candidatos?.length === 0 && fonte.produtos.slice(fonte.posicao, r.posicao!).every(p => p.saldoERP <= 0);
            }
        }
        if (!["FALHA_LEITURA", "BLOQUEADO", "INCERTO"].includes(r.situacao)) {
            const eventos = await tx.eventoAutomatizacaoV2.findMany({ where: { execucaoId: ex.id, aplicativoId: escopo.aplicativoId, reserva: op.reserva, tipo: "FERRAMENTA" }, select: { dados: true }, take: 301 });
            let snapshot = -1, clique = -1;
            for (const { dados } of eventos) {
                if (!dados || typeof dados !== "object" || Array.isArray(dados) || typeof dados.sequencia !== "number")
                    continue;
                if (dados.tipo === "ferramenta_concluida" && dados.ferramenta === "browser_snapshot")
                    snapshot = Math.max(snapshot, dados.sequencia);
                if (dados.ferramenta === "browser_click")
                    clique = Math.max(clique, dados.sequencia);
            }
            if (!fonteSemInteracao && snapshot < 0 || r.submetido && (clique < 0 || snapshot <= clique))
                throw new ConflitoAutomatizacao("Prova exige snapshot posterior à interação.");
        }
        let aplicado: ReturnType<typeof aplicarOferta>;
        try {
            aplicado = aplicarOferta(cp, alvo, r, agora);
        }
        catch {
            throw new ConflitoAutomatizacao("Resultado incompatível com o alvo, período ou variantes.");
        }
        const revisao = ex.revisaoCheckpoint + 1;
        await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { checkpointV2: json(aplicado.checkpoint), resumoV2: json(resumoOfertas(aplicado.checkpoint, revisao)), revisaoCheckpoint: revisao } });
        await tx.eventoAutomatizacaoV2.create({ data: { aplicativoId: escopo.aplicativoId, execucaoId: ex.id, reserva: op.reserva, tipo: "RESULTADO_OFERTA", idOperacao: `oferta:${op.reserva}`, dados: json({ observacao: r, idOperacao: op.idOperacao }) } });
        return { ok: true as const, revisao };
    }
    if (op.acao !== "finalizar" || op.checkpoint !== null)
        throw new ConflitoAutomatizacao("O servidor controla o checkpoint das ofertas.");
    const registro = await tx.eventoAutomatizacaoV2.findUnique({ where: { execucaoId_idOperacao: { execucaoId: ex.id, idOperacao: `oferta:${op.reserva}` } }, select: { dados: true } });
    const dados = registro?.dados;
    const r = resultadoOfertaSchema.safeParse(dados && typeof dados === "object" && !Array.isArray(dados) ? dados.observacao : null);
    let desfecho = "INCERTA", avancou = false;
    if (!r.success && !mutanteOferta(alvo) && op.encerramentoComprovado)
        desfecho = "BLOQUEADA";
    if (!r.success && op.desfecho === "FALHA_FINAL" && op.encerramentoComprovado) {
        const naoIniciado = await tx.eventoAutomatizacaoV2.findFirst({ where: { execucaoId: ex.id, reserva: op.reserva, tipo: "FERRAMENTA", dados: { path: ["tipo"], equals: "processo_nao_iniciado" } }, select: { id: true } });
        if (naoIniciado)
            desfecho = "FALHA_FINAL";
    }
    if (r.success) {
        const falha = ["FALHA_LEITURA", "BLOQUEADO", "INCERTO"].includes(r.data.situacao);
        desfecho = r.data.situacao === "INCERTO" || falha && (mutanteOferta(alvo) || alvo.tipo === "RECONCILIAR") ? "INCERTA"
            : r.data.situacao === "BLOQUEADO" || ["LOGIN", "CAPTCHA"].includes(r.data.motivo) || (cp.falhas[alvo.chave] ?? 0) >= 2 && !cp.atual ? "BLOQUEADA" : "CONTINUAR";
        avancou = !falha;
        if (!alvoOferta(cp) && desfecho === "CONTINUAR")
            desfecho = cp.periodos.some(p => p.estado === "PARCIAL") ? "BLOQUEADA" : "SUCESSO";
    }
    const limiteGlobal = desfecho === "CONTINUAR" && (ex.fasesV2 >= LIMITES_V2.maxFases || !!ex.iniciadaV2 && agora.getTime() - ex.iniciadaV2.getTime() >= LIMITES_V2.execucaoMs);
    if (limiteGlobal) desfecho = "FALHA_FINAL";
    const resultado = limiteGlobal ? "Shopee: resultado parcial. Limite global de 100 fases/duas horas atingido; confirmações preservadas e sem retentativa automática." : desfecho === "SUCESSO" ? "Shopee: todos os períodos resolvidos com comprovações salvas."
        : desfecho === "BLOQUEADA" ? "Shopee: resultado parcial; períodos ou anúncios pendentes. Confira o histórico."
            : desfecho === "INCERTA" ? "Shopee: submissão ou encerramento incerto. Reconciliação obrigatória; não repetir ações." : resultadoSeguro;
    return encerrarFaseV2({ tx, ex, tentativa, escopo, agora, op: { ...op, desfecho, resultado, resumoWhatsapp: resultado },
        faseExecutada: d && typeof d === "object" && !Array.isArray(d) && typeof d.fase === "string" ? d.fase : cp.fase,
        intencao, anterior: cp, proximo: cp, exigirTrilhaCompleta: true, avancoOperacional: avancou,
        progresso: hashOferta, reconciliar: c => reconciliarOfertas(c, intencao), resumo: resumoOfertas,
        validarConclusao: () => { if (desfecho === "SUCESSO" && (!cp.descoberta.concluida || alvoOferta(cp) || cp.incerta || cp.periodos.some(p => p.estado === "PARCIAL")))
            throw new Error("Oferta pendente."); },
    });
}
