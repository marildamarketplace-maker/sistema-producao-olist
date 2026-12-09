import React from "react";
import { createRoot } from "react-dom/client";
import { HistoricoExecucao, type EventosHistorico, type ExecucaoHistorico, type TentativasHistorico, type VisualizacaoExecucaoHistorico } from "../../src/components/automatizacao/historico-execucao";

const root = createRoot(document.getElementById("root")!);
let versao = 1;
let atualizacao = 0;
let visualizacao: VisualizacaoExecucaoHistorico = {
  tentativasAbertas: true, eventosAbertos: false, paginaTentativas: 0, paginaEventos: 0,
};
const controle = {
  chamadas: [] as { tipo: string; pagina: number; versao: number }[],
  alteracoes: [] as VisualizacaoExecucaoHistorico[],
  falhar: false,
  atrasar: false,
  muitasPaginas: false,
  pendentes: [] as (() => void)[],
  atualizar(novaVersao: number) { versao = novaVersao; atualizacao++; renderizar(); },
  selecionar(nova: VisualizacaoExecucaoHistorico) { visualizacao = nova; renderizar(); },
  desmontar() { root.unmount(); },
};
Object.assign(window, { detalhesComponenteTeste: controle });
function tentativas(pagina: number, numeroVersao: number): TentativasHistorico {
  const total = controle.muitasPaginas ? 10_023 : 23;
  return {
    tentativas: Array.from({ length: pagina === 2 ? 3 : 10 }, (_, indice) => ({
      id: `tentativa-${total - pagina * 10 - indice}`,
      iniciadaEm: "2026-12-09T12:00:00Z", encerradaEm: null, status: "EM_EXECUCAO",
      resultado: `Tentativa versão ${numeroVersao} página ${pagina}`, avisos: [],
    })),
    totalTentativas: total, temMais: controle.muitasPaginas || pagina < 2,
  };
}
async function carregarTentativas(_id: string, pagina: number) {
  const numeroVersao = versao;
  controle.chamadas.push({ tipo: "tentativas", pagina, versao: numeroVersao });
  if (controle.falhar) throw new Error("Falha simulada ao atualizar tentativas.");
  return tentativas(pagina, numeroVersao);
}
async function carregarEventos(_id: string, pagina: number): Promise<EventosHistorico> {
  const numeroVersao = versao;
  controle.chamadas.push({ tipo: "eventos", pagina, versao: numeroVersao });
  const resposta = { eventos: [{ id: `evento-${pagina}`, tipo: `Evento versão ${numeroVersao} página ${pagina}`,
    criadoEm: "2026-12-09T12:00:00Z", dados: { fase: "EXECUTAR" } }], temMais: controle.muitasPaginas || pagina < 2 };
  if (controle.falhar) throw new Error("Falha simulada ao atualizar eventos.");
  if (controle.atrasar) return new Promise(resolve => controle.pendentes.push(() => resolve(resposta)));
  return resposta;
}
function alterarVisualizacao(nova: VisualizacaoExecucaoHistorico) {
  controle.alteracoes.push(nova); visualizacao = nova; renderizar();
}
function renderizar() {
  const item: ExecucaoHistorico = {
    id: "11111111-1111-4111-8111-111111111111", motor: "V2", fluxo: "SHOPEE_IMPULSIONAMENTO", protocolo: 2,
    tipo: "EXECUTAR_PROMPT", status: "EM_EXECUCAO", previstoEm: "2026-12-09T12:00:00Z",
    rotina: { nome: "Impulsionar produtos" }, versao: { numero: 15 }, totalTentativas: controle.muitasPaginas ? 10_023 : 23,
    tentativas: tentativas(0, versao).tentativas,
    origemId: "22222222-2222-4222-8222-222222222222", substituidaPorId: "33333333-3333-4333-8333-333333333333",
  };
  root.render(<main className="min-w-0 p-4"><HistoricoExecucao item={item} podeIntervir={false} ocupado={false}
    visualizacao={visualizacao} onVisualizacaoChange={alterarVisualizacao} atualizacao={atualizacao}
    onRetentar={() => { throw new Error("Atualizar não deve retomar a execução"); }}
    onCarregarTentativas={carregarTentativas} onCarregarEventos={carregarEventos} /></main>);
}
renderizar();
