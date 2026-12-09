import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dataHistorico, detalhesEventoPermitidos, HistoricoExecucao, type ExecucaoHistorico } from "../src/components/automatizacao/historico-execucao";

const item: ExecucaoHistorico = {
  id: "execucao", status: "FALHA_FINAL", tipo: "EXECUTAR_PROMPT", previstoEm: "2026-11-11T12:00:00Z",
  rotina: { nome: "Rotina de avaliações com nome extenso para conferência do histórico" }, versao: { numero: 2 },
  tentativas: [{ iniciadaEm: "2026-11-11T12:01:00Z", encerradaEm: "2026-11-11T12:02:00Z", status: "FALHA_FINAL",
    resultado: '<script>alert("xss")</script>\nFalha recuperável.',
    avisos: [{ notification: { id: "aviso", status: "ERRO" } }],
  }],
};
const renderizar = (podeIntervir = false, ocupado = false, execucao = item) => renderToStaticMarkup(React.createElement(HistoricoExecucao, {
  item: execucao, podeIntervir, ocupado, onRetentar: () => {}, onAplicarAtual: () => {},
}));

test("organiza horários, resultado e notificações sem interpretar HTML do resultado", () => {
  const html = renderizar();
  for (const texto of ["Horário previsto", "09:00", "Encerramento", "09:02", "Mais recente", "Resultado da tentativa", "Falha no envio"]) assert.ok(html.includes(texto), texto);
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("Retomar execução original"));
  assert.ok(!html.includes("Aplicar versão atual e continuar"));
  assert.ok(!html.includes("Reenviar aviso"));
});

test("preserva permissão, bloqueio durante operações e restrição de retentativa em testes", () => {
  const html = renderizar(true, true);
  assert.match(html, /disabled="">Retomar execução original/);
  assert.match(html, /disabled="">Aplicar versão atual e continuar/);
  assert.match(html, /disabled="">Reenviar aviso 1/);
  assert.ok(!renderizar(true, false, { ...item, tipo: "TESTE_ROTINA" }).includes("Retomar execução original"));
  assert.ok(!renderizar(true, false, { ...item, status: "CONCLUIDA" }).includes("Retomar execução original"));
});

test("execução sem tentativa e dados desconhecidos continuam legíveis", () => {
  const html = renderizar(false, false, { ...item, status: "NOVO_STATUS", tentativas: [] });
  assert.ok(html.includes("Ainda não iniciada"));
  assert.ok(html.includes("NOVO_STATUS"));
  assert.ok(!html.includes("<details"));
  assert.equal(dataHistorico("inválida"), "Data indisponível");
});

test("tentativas mantêm ordem da API e exibem ausência de encerramento e aviso", () => {
  const html = renderizar(false, false, { ...item, tentativas: [
    { ...item.tentativas[0], encerradaEm: null, avisos: [], resultado: null },
    { ...item.tentativas[0], iniciadaEm: "2026-11-11T11:00:00Z" },
  ] });
  assert.ok(html.indexOf("Tentativa 2") < html.indexOf("Tentativa 1"));
  assert.ok(html.includes("Não registrado"));
  assert.ok(html.includes("Não aplicável"));
});


test("bloqueio tem aviso e retomada respeita permissão e operação em andamento", () => {
  const bloqueada = { ...item, status: "BLOQUEADA", tentativas: [{ ...item.tentativas[0], status: "BLOQUEADA" }] };
  const html = renderizar(true, false, bloqueada);
  assert.match(html, /Intervenção necessária/);
  assert.match(html, /bg-amber-50/);
  assert.match(html, /Retomar execução original/);
  assert.match(html, /Bloqueios exigem intervenção/);
  assert.doesNotMatch(html, /Falha final/);
  assert.doesNotMatch(renderizar(false, false, bloqueada), /Retomar execução original/);
  assert.match(renderizar(true, true, bloqueada), /disabled="">Retomar execução original/);
});

test("V2 exibe resumo estruturado e diferencia ausência de progresso de zero", () => {
  const v2: ExecucaoHistorico = { ...item, motor: "V2", protocolo: 2, revisaoCheckpoint: 4,
    resumoV2: { fase: "PREENCHER", capacidade: 20, habilitados: 8, candidatos: 20,
      ultimaEvolucaoEm: "2026-12-04T12:00:00Z", ofertaId: "532821110370476", pendencia: "Conferir variantes", revisao: 4 } };
  const html = renderizar(true, false, v2);
  for (const texto of ["Protocolo 2", "Preencher e habilitar produtos", "8 de 20", "Último avanço confirmado", "532821110370476", "Conferir variantes"]) assert.ok(html.includes(texto), texto);
  assert.match(renderizar(false, false, { ...v2, resumoV2: null }), /Quantidades permanecem desconhecidas/);
});

test("histórico V2 de habilidade mostra progresso em etapas sem apresentar campanha de ofertas", () => {
  const etapas: ExecucaoHistorico = { ...item, motor: "V2", protocolo: 2, fluxo: "HABILIDADE_ETAPAS",
    resumoV2: { fluxo: "HABILIDADE_ETAPAS", fase: "EXECUTAR", capacidade: 100, habilitados: 12, candidatos: 100,
      etapaAtual: "Conferir os resultados salvos", ultimaEvolucaoEm: null, ofertaId: null, pendencia: null, revisao: 3 } };
  const html = renderizar(true, false, etapas);
  for (const texto of ["Habilidade em etapas", "Executar a etapa autorizada", "Etapas confirmadas", "12 de 100", "Etapas planejadas", "Conferir os resultados salvos"]) assert.ok(html.includes(texto), texto);
  assert.doesNotMatch(html, /Ofertas relâmpago Shopee|Anúncios habilitados|Oferta Shopee:/);
});

test("histórico de impulsionamento identifica o fluxo sem mostrar anúncios de oferta", () => {
  const impulso: ExecucaoHistorico = { ...item, motor: "V2", protocolo: 2, fluxo: "SHOPEE_IMPULSIONAMENTO",
    resumoV2: { fluxo: "SHOPEE_IMPULSIONAMENTO", fase: "VERIFICAR", capacidade: 4, habilitados: 3, candidatos: 8,
      ultimaEvolucaoEm: null, ofertaId: null, pendencia: "Vagas esgotadas", revisao: 2 } };
  const html = renderizar(false, false, impulso);
  for (const texto of ["Impulsionamento gratuito Shopee", "Anúncios impulsionados", "3 de 4", "Candidatos avaliados", "Vagas esgotadas"]) assert.ok(html.includes(texto), texto);
  assert.doesNotMatch(html, /Anúncios habilitados|Oferta Shopee:/);
});

test("execução substituída mostra vínculo e não oferece nenhuma retomada", () => {
  const html = renderizar(true, false, { ...item, status: "SUBSTITUIDA", substituidaPorId: "sucessora" });
  assert.match(html, /Substituída por nova execução/);
  assert.match(html, /sucessora/);
  assert.doesNotMatch(html, /Retomar execução original|Aplicar versão atual e continuar/);
  assert.doesNotMatch(renderizar(true, false, { ...item, substituidaPorId: "sucessora" }), /Retomar execução original|Aplicar versão atual e continuar/);
});

test("quarentena exige conferir o navegador e não habilita retomada", () => {
  const html = renderizar(true, false, { ...item, status: "QUARENTENA" });
  assert.match(html, /Navegador em quarentena/);
  assert.match(html, /O tempo limite não comprova/);
  assert.match(html, /Conferir recurso do navegador/);
  assert.doesNotMatch(html, /Retomar execução original|Aplicar versão atual e continuar/);
  assert.doesNotMatch(renderizar(false, false, { ...item, status: "QUARENTENA" }), /Conferir recurso do navegador/);
});

test("total de tentativas considera as anteriores à página recebida", () => {
  const html = renderizar(false, false, { ...item, totalTentativas: 23,
    tentativas: Array.from({ length: 10 }, (_, indice) => ({ ...item.tentativas[0], id: `tentativa-${23 - indice}` })) });
  assert.match(html, /WhatsApp \(23\)/);
  assert.match(html, /Tentativa 23/);
  assert.match(html, /Tentativa 14/);
  assert.doesNotMatch(html, /Tentativa 1</);
});

test("eventos só exibem metadados escalares permitidos e limitados", () => {
  const campos = detalhesEventoPermitidos({ ferramenta: "browser_click", duracaoMs: 15, motivo: "x".repeat(400),
    headers: { Authorization: "segredo" }, prompt: "segredo", fase: { valor: "injetado" }, revisao: Infinity });
  assert.deepEqual(campos.map((campo) => campo.nome), ["Motivo", "Duração (ms)", "Ferramenta"]);
  assert.equal(String(campos[0].valor).length, 240);
  assert.doesNotMatch(JSON.stringify(campos), /segredo|injetado/);
  assert.deepEqual(detalhesEventoPermitidos(null), []);
  assert.deepEqual(detalhesEventoPermitidos(["segredo"]), []);
});
