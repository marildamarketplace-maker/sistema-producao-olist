import React, { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import DetalhesExecucao from "../../src/components/automatizacao/execucao-detalhes";

const params = new URLSearchParams(location.search);
let execucaoId = params.get("id") ?? "11111111-1111-4111-8111-111111111111";
const rotinaId = "22222222-2222-4222-8222-222222222222";
let auth = { session: { access_token: "token-ficticio", user: { id: "usuario-a" } }, usuario: { id: "usuario-a", aplicativo_id: "app-a", ativo: true,
  podeVisualizarAutomatizacao: true, podeIntervirAutomatizacao: !params.has("semIntervir") } };
const ouvintes = new Set<() => void>();
const subscribe = (ouvinte: () => void) => { ouvintes.add(ouvinte); return () => { ouvintes.delete(ouvinte); }; };
export function useAuth() { return useSyncExternalStore(subscribe, () => auth); }

type Recurso = "execucao" | "tentativas" | "eventos" | "historico";
const controle = {
  chamadas: [] as { caminho: string; metodo: string; dados: unknown }[],
  navegacoes: [] as { caminho: string; opcoes: unknown }[],
  geracao: 1,
  falharResumo: params.has("erroResumo"), falharEventos: false, falharTentativas: false,
  atrasarPost: false,
  atrasarEventosPagina: null as number | null,
  pendentes: [] as { recurso: Recurso; pagina: number; liberar: () => void }[],
  liberar() { this.pendentes.splice(0).forEach(pendente => pendente.liberar()); },
  trocarIdentidade() {
    auth = { ...auth, session: { access_token: "outro-token-ficticio", user: { id: "usuario-b" } },
      usuario: { ...auth.usuario, id: "usuario-b", aplicativo_id: "app-b" } };
    this.falharResumo = true;
    ouvintes.forEach(ouvinte => ouvinte());
  },
  trocarExecucao(id: string) { execucaoId = id; ouvintes.forEach(ouvinte => ouvinte()); },
};
Object.assign(window, { detalheTeste: controle });

function tentativas(geracao: number) {
  return Array.from({ length: 23 }, (_, indice) => ({
    id: `tentativa-${23 - indice}`,
    iniciadaEm: new Date(Date.parse("2026-12-09T14:00:00Z") - indice * 60_000).toISOString(),
    encerradaEm: indice === 0 && geracao === 1 ? null : "2026-12-09T14:05:00Z",
    status: indice === 0 && geracao === 1 ? "EM_EXECUCAO" : "CONCLUIDA",
    resultado: `Resultado da tentativa ${23 - indice} geração ${geracao} <script>injetado()</script>`,
    avisos: [{ notification: { id: `aviso-${23 - indice}`, status: indice === 0 ? "ERRO" : "SUCESSO" } }],
  }));
}

window.fetch = async (input, init) => {
  const endereco = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  const caminho = endereco.pathname.replace("/api/automatizacao/", "");
  const metodo = init?.method ?? "GET";
  controle.chamadas.push({ caminho: `${caminho}${endereco.search}`, metodo,
    dados: init?.body ? JSON.parse(String(init.body)) as unknown : null });
  if (metodo !== "GET") {
    if (controle.atrasarPost) await new Promise<void>(liberar => controle.pendentes.push({ recurso: "historico", pagina: 0, liberar }));
    return Response.json({ id: execucaoId, situacao: "CRIADA" });
  }
  const geracao = controle.geracao;
  const pagina = Number(endereco.searchParams.get("pagina") ?? 0);
  if (caminho === "execucao") {
    if (controle.falharResumo) return Response.json({ error: "Execução indisponível para esta consulta." }, { status: 404 });
    const lista = tentativas(geracao);
    return Response.json({ id: endereco.searchParams.get("id") ?? execucaoId, rotinaId,
      motor: params.has("v1") ? "V1" : "V2", fluxo: params.has("v1") ? null : "SHOPEE_IMPULSIONAMENTO", protocolo: params.has("v1") ? null : 2,
      status: params.get("status") ?? (geracao === 1 ? "EM_EXECUCAO" : "CONCLUIDA"), tipo: "EXECUTAR_PROMPT",
      previstoEm: "2026-12-09T14:00:00Z", rotina: { nome: "Impulsionar Produtos Gratuitamente | Shopee com nome extenso para conferir a leitura no celular" }, versao: { numero: 11 },
      resumoV2: params.has("v1") ? null : { fluxo: "SHOPEE_IMPULSIONAMENTO", fase: geracao === 1 ? "EXECUTAR" : "VERIFICAR", capacidade: 4,
        habilitados: geracao - 1, candidatos: 8, ultimaEvolucaoEm: "2026-12-09T14:05:00Z", ofertaId: null, pendencia: null, revisao: geracao },
      revisaoCheckpoint: geracao,
      origemId: "33333333-3333-4333-8333-333333333333",
      substituidaPorId: params.has("sucessora") ? "44444444-4444-4444-8444-444444444444" : null,
      totalTentativas: lista.length, tentativas: lista.slice(0, 10),
    });
  }
  if (caminho === "tentativas") {
    if (controle.falharTentativas) return Response.json({ error: "Falha recuperável nas tentativas." }, { status: 500 });
    const lista = tentativas(geracao);
    return Response.json({ tentativas: lista.slice(pagina * 10, (pagina + 1) * 10), totalTentativas: lista.length, temMais: (pagina + 1) * 10 < lista.length });
  }
  if (caminho === "eventos") {
    if (controle.falharEventos) return Response.json({ error: "Falha recuperável nos eventos." }, { status: 500 });
    if (controle.atrasarEventosPagina === pagina) await new Promise<void>(liberar => controle.pendentes.push({ recurso: "eventos", pagina, liberar }));
    return Response.json({ eventos: [{ id: `evento-${pagina}`, tipo: `EVENTO_PAGINA_${pagina}_GERACAO_${geracao}`,
      criadoEm: "2026-12-09T14:05:00Z", dados: { fase: "EXECUTAR", motivo: `Página ${pagina} geração ${geracao}`, prompt: "SECRET_TEST", headers: { Authorization: "SECRET_TEST" } } }],
    temMais: pagina < 2 });
  }
  return Response.json({ error: "Recurso não simulado." }, { status: 404 });
};

document.documentElement.classList.toggle("dark", params.get("tema") === "dark");
function FixtureDetalhes() {
  const id = useSyncExternalStore(subscribe, () => execucaoId);
  return <main className="mx-auto min-w-0 p-4"><DetalhesExecucao execucaoId={id} /></main>;
}
createRoot(document.getElementById("root")!).render(<FixtureDetalhes />);
