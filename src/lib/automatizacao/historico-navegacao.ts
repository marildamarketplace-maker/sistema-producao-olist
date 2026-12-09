export type VisualizacaoExecucaoHistorico = {
  tentativasAbertas: boolean;
  eventosAbertos: boolean;
  paginaTentativas: number;
  paginaEventos: number;
};

export const LIMITE_PAGINA_HISTORICO = 1_000;

function paginaValida(valor: string | null) {
  if (!valor || !/^\d{1,4}$/.test(valor)) return 0;
  const pagina = Number(valor);
  return pagina <= LIMITE_PAGINA_HISTORICO ? pagina : 0;
}

export function lerVisualizacaoExecucao(busca: Pick<URLSearchParams, "get">): VisualizacaoExecucaoHistorico {
  return {
    tentativasAbertas: busca.get("tentativas") !== "0",
    eventosAbertos: busca.get("eventos") === "1",
    paginaTentativas: paginaValida(busca.get("paginaTentativas")),
    paginaEventos: paginaValida(busca.get("paginaEventos")),
  };
}

/** Persiste somente o estado de leitura; não inclui resultados nem outros dados da execução. */
export function serializarVisualizacaoExecucao(busca: string, visualizacao: VisualizacaoExecucaoHistorico) {
  const query = new URLSearchParams(busca);
  query.set("tentativas", visualizacao.tentativasAbertas ? "1" : "0");
  query.set("eventos", visualizacao.eventosAbertos ? "1" : "0");
  for (const campo of ["paginaTentativas", "paginaEventos"] as const) {
    const pagina = visualizacao[campo];
    if (Number.isInteger(pagina) && pagina > 0 && pagina <= LIMITE_PAGINA_HISTORICO) query.set(campo, String(pagina));
    else query.delete(campo);
  }
  return query.toString();
}

export function enderecoDetalhesExecucao(id: string) {
  return `/automatizacao/historico/${encodeURIComponent(id)}`;
}
