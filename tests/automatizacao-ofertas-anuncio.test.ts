import { retomarPreparacaoOfertas } from "../src/lib/automatizacao/ofertas-anuncio-v2";
import assert from "node:assert/strict";
import { test } from "node:test";
import { alvoOferta, aplicarOferta, checkpointOfertasSchema, inicialOfertas, normalizarOfertas, resultadoOfertaSchema, varianteOfertaSchema, validarEscritaOferta, type ResultadoOferta, type CheckpointOfertas } from "../src/lib/automatizacao/ofertas-anuncio-v2";
export const agoraOferta = new Date("2030-05-15T12:00:00.000Z");
export function observacaoOferta(cp: CheckpointOfertas, entrada: Partial<ResultadoOferta>): ResultadoOferta {
    return resultadoOfertaSchema.parse({ alvo: alvoOferta(cp)!.chave, observadoEm: agoraOferta.toISOString(), situacao: "FALHA_LEITURA", motivo: "TIMEOUT",
        periodos: null, pagina: null, paginaConcluida: null, posicao: null, fonteEsgotada: null, candidatos: null, ofertaId: null, anuncioId: null, variantes: null,
        todasVariantesConferidas: false, statusAgendado: false, listaReconsultada: false, cursorPreparacao: null, submetido: false, ...entrada });
}
export const varianteOferta = varianteOfertaSchema.parse({ varianteId: "100", sku: "V-100", elegivel: true, precoOriginalCentavos: 1000, saldoPermitido: 500,
    precoOfertaCentavos: 850, estoqueCampanha: 100, habilitada: true, compraSemLimite: true });
export function prepararOfertaTeste(capacidade = 1) {
    let cp = inicialOfertas(agoraOferta);
    const aplicar = (r: Partial<ResultadoOferta>) => { cp = aplicarOferta(cp, alvoOferta(cp)!, observacaoOferta(cp, r), agoraOferta).checkpoint; };
    aplicar({ situacao: "PERIODOS", motivo: "NENHUM", pagina: 1, paginaConcluida: true, listaReconsultada: true, periodos: [{ inicio: "2030-05-16T12:00:00Z", fim: "2030-05-16T14:00:00Z", capacidade, ofertaId: null, origem: "VAGA", anunciosExistentes: [] }] });
    aplicar({ situacao: "PREPARADO", motivo: "NENHUM", pagina: 1, posicao: 1, paginaConcluida: false, fonteEsgotada: false,
        candidatos: [{ anuncioId: "10", sku: "SKU-10", saldoERP: 2, ordemERP: 0, variantes: [varianteOferta] }] });
    return cp;
}
test("janela usa São Paulo e preserva mês-fonte ao cruzar mês e ano", () => {
    const cp = inicialOfertas(new Date("2030-01-01T01:00:00Z"));
    assert.equal(cp.contexto.dataBase, "2029-12-31");
    assert.equal(cp.contexto.mesFonte, 12);
    assert.equal(cp.contexto.limiteFim, "2030-01-03T02:59:59.000Z");
});
test("oferta nova avança por anúncio e estoque da campanha não copia o limite físico do legado", () => {
    let cp = prepararOfertaTeste();
    assert.equal(alvoOferta(cp)!.tipo, "CRIAR");
    cp = aplicarOferta(cp, alvoOferta(cp)!, observacaoOferta(cp, { situacao: "CAMPANHA", motivo: "NENHUM", ofertaId: "900", statusAgendado: true, listaReconsultada: true, submetido: true }), agoraOferta).checkpoint;
    assert.equal(alvoOferta(cp)!.tipo, "PREENCHER");
    const r = observacaoOferta(cp, { situacao: "CONFIRMADO", motivo: "NENHUM", ofertaId: "900", anuncioId: "10", variantes: [varianteOferta], todasVariantesConferidas: true, statusAgendado: true, listaReconsultada: true, submetido: true });
    const final = aplicarOferta(cp, alvoOferta(cp)!, r, agoraOferta).checkpoint;
    assert.equal(final.periodos[0].estado, "COMPLETO");
    assert.equal(final.periodos[0].confirmados, 1);
    assert.equal(alvoOferta(final), null);
    assert.equal(cp.atual!.confirmados.length, 0);
});
test("prova exige o alvo exato, todas as variantes e 15% salvos", () => {
    let cp = prepararOfertaTeste();
    cp = aplicarOferta(cp, alvoOferta(cp)!, observacaoOferta(cp, { situacao: "CAMPANHA", motivo: "NENHUM", ofertaId: "900", statusAgendado: true, listaReconsultada: true }), agoraOferta).checkpoint;
    const base = observacaoOferta(cp, { situacao: "CONFIRMADO", motivo: "NENHUM", ofertaId: "900", anuncioId: "10", variantes: [varianteOferta], todasVariantesConferidas: true, statusAgendado: true, listaReconsultada: true });
    for (const r of [{ ...base, alvo: "outro" }, { ...base, anuncioId: "11" }, { ...base, todasVariantesConferidas: false }, { ...base, variantes: [{ ...varianteOferta, precoOfertaCentavos: 900 }] }, { ...base, variantes: [{ ...varianteOferta, estoqueCampanha: 2 }] }, { ...base, variantes: [{ ...varianteOferta, habilitada: false }] }])
        assert.throws(() => aplicarOferta(cp, alvoOferta(cp)!, r, agoraOferta));
});
test("duas falhas de fonte preservam pendência e mudam para outro período independente", () => {
    let cp = inicialOfertas(agoraOferta);
    const periods = [16, 17].map(d => ({ inicio: `2030-05-${d}T12:00:00Z`, fim: `2030-05-${d}T14:00:00Z`, capacidade: 1, ofertaId: null, origem: "VAGA" as const, anunciosExistentes: [] }));
    cp = aplicarOferta(cp, alvoOferta(cp)!, observacaoOferta(cp, { situacao: "PERIODOS", motivo: "NENHUM", pagina: 1, paginaConcluida: true, listaReconsultada: true, periodos: periods }), agoraOferta).checkpoint;
    const primeiro = alvoOferta(cp)!;
    for (let i = 0; i < 2; i++)
        cp = aplicarOferta(cp, alvoOferta(cp)!, observacaoOferta(cp, {}), agoraOferta).checkpoint;
    assert.equal(cp.periodos[0].estado, "PARCIAL");
    assert.notEqual(alvoOferta(cp)!.periodo, primeiro.periodo);
});
test("período iniciado fica parcial e não admite nova escrita", () => {
    const cp = prepararOfertaTeste(), alvo = alvoOferta(cp)!;
    assert.throws(() => validarEscritaOferta(cp, alvo, new Date("2030-05-16T12:00:00Z")));
    const parcial = normalizarOfertas(cp, new Date("2030-05-16T12:00:00Z"));
    assert.equal(parcial.periodos[0].estado, "PARCIAL");
    assert.equal(alvoOferta(parcial), null);
});
test("descoberta rejeita janelas ampliadas, candidatos grandes e submissão em fase de leitura", () => {
    const cp = inicialOfertas(agoraOferta);
    assert.throws(() => aplicarOferta(cp, alvoOferta(cp)!, observacaoOferta(cp, { situacao: "PERIODOS", motivo: "NENHUM", pagina: 1, paginaConcluida: true, listaReconsultada: true, periodos: [{ inicio: "2030-05-18T12:00:00Z", fim: "2030-05-18T13:00:00Z", capacidade: 1, origem: "VAGA", ofertaId: null, anunciosExistentes: [] }] }), agoraOferta));
    assert.throws(() => aplicarOferta(cp, alvoOferta(cp)!, observacaoOferta(cp, { submetido: true }), agoraOferta));
    assert.throws(() => checkpointOfertasSchema.parse({ ...cp, versao: 1 }));
});

test("vinte anúncios concluem sem revalidar provas antigas do mesmo período", () => {
    let cp = prepararOfertaTeste(20);
    cp = aplicarOferta(cp, alvoOferta(cp)!, observacaoOferta(cp, { situacao: "CAMPANHA", motivo: "NENHUM", ofertaId: "900", statusAgendado: true, listaReconsultada: true }), agoraOferta).checkpoint;
    for (let i = 0; i < 20; i++) {
        const agora = new Date(agoraOferta.getTime() + i * 120_000);
        if (i > 0) {
            const r = observacaoOferta(cp, { situacao: "PREPARADO", motivo: "NENHUM", pagina: 1, posicao: i + 1, paginaConcluida: false, fonteEsgotada: false,
                candidatos: [{ anuncioId: String(10 + i), sku: `SKU-${i}`, saldoERP: 2, ordemERP: i, variantes: [varianteOferta] }], observadoEm: agora.toISOString() });
            cp = aplicarOferta(cp, alvoOferta(cp)!, r, agora).checkpoint;
        }
        const r = observacaoOferta(cp, { situacao: "CONFIRMADO", motivo: "NENHUM", ofertaId: "900", anuncioId: String(10 + i), variantes: [varianteOferta], todasVariantesConferidas: true, statusAgendado: true, listaReconsultada: true, observadoEm: agora.toISOString() });
        cp = aplicarOferta(cp, alvoOferta(cp)!, r, agora).checkpoint;
    }
    assert.equal(cp.periodos[0].confirmados, 20);
    assert.equal(cp.periodos[0].estado, "COMPLETO");
    assert.equal(alvoOferta(cp), null);
});

test("retomada manual recupera somente fonte sem efeitos e preserva janela", () => {
    let cp = prepararOfertaTeste();
    cp.atual!.candidatos = [];
    for (let i=0;i<2;i++) cp=aplicarOferta(cp,alvoOferta(cp)!,observacaoOferta(cp,{}),agoraOferta).checkpoint;
    assert.equal(cp.periodos[0].estado,"PARCIAL");
    const retomado=retomarPreparacaoOfertas(cp,agoraOferta);
    assert.equal(retomado.periodos[0].estado,"PENDENTE"); assert.equal(alvoOferta(retomado)?.tipo,"PREPARAR");
    assert.deepEqual(retomado.contexto,cp.contexto); assert.deepEqual(retomado.falhas,{});
    const comEfeito=structuredClone(cp);comEfeito.periodos[0].ofertaId="900";comEfeito.periodos[0].origem="ROTINA";
    assert.equal(retomarPreparacaoOfertas(comEfeito,agoraOferta).periodos[0].estado,"PARCIAL");
    assert.equal(retomarPreparacaoOfertas(cp,new Date("2030-05-16T12:01:00Z")).periodos[0].estado,"PARCIAL");
});
