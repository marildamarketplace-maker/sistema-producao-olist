import React from "react";
import { createRoot } from "react-dom/client";
import RotinasPage from "../../src/app/automatizacao/rotinas/page";
import HistoricoPage from "../../src/app/automatizacao/historico/page";

const params = new URLSearchParams(location.search);
const auth = { session: { access_token: "token-ficticio" }, usuario: { ativo: true, podeVisualizarAutomatizacao: true,
  podeGerenciarRotinas: !params.has("semPermissao") && !params.has("semGerenciar"), podeIntervirAutomatizacao: !params.has("semPermissao") } };
export function useAuth() { return auth; }

const controle = { chamadas: [] as { caminho: string; metodo: string; dados: Record<string, unknown> | null }[], falharEventos: params.has("erroEventos"), falharTentativas: params.has("erroTentativas"), falharTeste: params.has("erroTeste"), falharInicio: params.has("erroInicio") };
Object.assign(window, { automatizacaoTeste: controle });
let recurso = { modo: "V1", estado: params.has("ocupado") ? "OCUPADO" : "QUARENTENA", revisao: 3, motivo: "Chamada anterior excedeu o tempo limite.", execucaoId: "execucao-v2" };
let cancelamentoSolicitadoEm: string | null = null;
let status = params.has("emExecucao") ? "EM_EXECUCAO" : params.has("substituida") ? "SUBSTITUIDA" : params.has("quarentena") ? "QUARENTENA" : "BLOQUEADA";
const fluxo = params.get("fluxo");
const rotina = { id: "rotina-v2", revisao: "a".repeat(64), nome: "Ofertas da Shopee com nome longo para conferir a leitura no celular", habilidadeId: "habilidade", ativa: false, arquivada: false, horarios: [{ dia: 1, hora: "08:00" }],
  ...(fluxo ? { motor: "V2", fluxo } : {}),
};
const tentativas = params.has("muitasTentativas") ? Array.from({ length: 23 }, (_, indice) => ({
  id: `tentativa-${23 - indice}`, iniciadaEm: new Date(Date.parse("2026-12-04T12:00:00Z") - indice * 60_000).toISOString(),
  encerradaEm: "2026-12-04T12:05:00Z", status: "FALHA_FINAL", resultado: `Resultado histórico ${23 - indice}`,
  avisos: [{ notification: { id: `aviso-${23 - indice}`, status: "ERRO" } }],
})) : [];

window.fetch = async (input, init) => {
  const endereco = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
  const caminho = endereco.pathname.replace("/api/automatizacao/", "");
  const metodo = init?.method ?? "GET";
  const dados = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
  controle.chamadas.push({ caminho: `${caminho}${endereco.search}`, metodo, dados });
  if (caminho === "rotinas") {
    if (metodo === "PATCH" && dados) Object.assign(rotina, dados, { revisao: "b".repeat(64) });
    return Response.json(metodo === "GET" ? [rotina] : { ok: true });
  }
  if (caminho === "habilidades") return Response.json([{ id: "habilidade", nome: "Criar ofertas relâmpago Shopee", arquivada: false },
    { id: "22222222-2222-4222-8222-222222222222", nome: "Impulsionar Produtos Gratuitamente | Shopee", arquivada: false }]);
  if (caminho === "testar-rotina") {
    if (endereco.searchParams.get("acao") === "usar_atual") {
      if (controle.falharInicio) return Response.json({ error: "A configuração mudou. Confira a rotina e teste novamente antes de iniciar." }, { status: 409 });
      return Response.json({ id: "execucao-nova-confirmada", situacao: params.has("idempotente") ? "EXISTENTE" : "CRIADA", motor: rotina.motor ?? "V1", fluxo: rotina.fluxo ?? null });
    }
    if (controle.falharTeste) return Response.json({ error: "A execução antiga usa V1 e não pode ser executada pelo worker V2. Confira o Histórico.", codigo: "CONFIGURACAO_DIVERGENTE", conflito: {
      execucaoAnterior: { id: params.has("conflitoInvalido") ? "id-invalido" : "11111111-1111-4111-8111-111111111111", motor: "V1", fluxo: null, status: params.has("execucaoAtiva") ? "EM_EXECUCAO" : "PENDENTE" }, revisaoRotina: rotina.revisao,
      configuracaoAtual: { motor: rotina.motor ?? "V1", fluxo: params.has("configuracaoDivergente") ? "SHOPEE_IMPULSIONAMENTO" : rotina.fluxo ?? null,
        habilidadeId: "22222222-2222-4222-8222-222222222222" },
    } }, { status: 409 });
    return Response.json({ id: "execucao-manual-confirmada", situacao: "NA_FILA", motor: rotina.motor ?? "V1", fluxo: rotina.fluxo ?? null });
  }
  if (caminho === "recurso-browser") {
    if (metodo === "PATCH") {
      if (params.has("conflito")) return Response.json({ error: "O navegador ainda possui chamada ativa." }, { status: 409 });
      recurso = { ...recurso, modo: String(dados?.modo), estado: "LIVRE", revisao: recurso.revisao + 1 };
    }
    return Response.json(recurso);
  }
  if (caminho === "historico") {
    if (metodo === "POST") {
      if (endereco.searchParams.get("acao") === "cancelar") {
        cancelamentoSolicitadoEm = new Date().toISOString();
        return Response.json({ situacao: "CANCELAMENTO_SOLICITADO" }, { status: 202 });
      }
      status = endereco.searchParams.get("acao") === "aplicar_atual" ? "SUBSTITUIDA" : "PENDENTE";
      return Response.json({ id: "sucessora", situacao: "CRIADA" });
    }
    return Response.json({ execucoes: [{ id: "execucao-v2", motor: params.has("v1") ? "V1" : "V2", fluxo: fluxo ?? "SHOPEE_OFERTA_RELAMPAGO", protocolo: 2,
      status, cancelamentoSolicitadoEm, tipo: "EXECUTAR_PROMPT", previstoEm: "2026-12-04T12:00:00Z", rotina: { nome: rotina.nome }, versao: { numero: 15 },
      resumoV2: { ...(fluxo === "SHOPEE_OFERTA_ANUNCIO" ? { fluxo, periodosTotal: 2, periodosResolvidos: 1, anunciosConfirmadosTotal: 21, parcial: true, periodos: [{ chave: "periodo", inicio: "2026-12-05T12:00:00Z", fim: "2026-12-05T14:00:00Z", confirmados: 1, capacidade: 20, estado: "PARCIAL", motivo: "Duas leituras sem avanço; confirmações preservadas." }] } : {}), fase: "PREENCHER", capacidade: 20, habilitados: 8, candidatos: 20, ultimaEvolucaoEm: "2026-12-04T12:05:00Z", ofertaId: "532821110370476", pendencia: "Conferir o resultado remoto antes de continuar.", revisao: 4 },
      revisaoCheckpoint: 4, origemId: "origem-com-identificador-extenso-para-validar-a-quebra-no-mobile",
      substituidaPorId: status === "SUBSTITUIDA" ? "sucessora" : null, totalTentativas: tentativas.length,
      tentativas: tentativas.slice(0, 10) }], disparos: [], temMais: false });
  }
  if (caminho === "tentativas") {
    if (controle.falharTentativas) return Response.json({ error: "Falha recuperável ao consultar tentativas." }, { status: 500 });
    const pagina = Number(endereco.searchParams.get("pagina"));
    return Response.json({ tentativas: tentativas.slice(pagina * 10, (pagina + 1) * 10), totalTentativas: tentativas.length, temMais: (pagina + 1) * 10 < tentativas.length });
  }
  if (caminho === "eventos") {
    if (controle.falharEventos) return Response.json({ error: "Falha recuperável ao consultar eventos." }, { status: 500 });
    const pagina = Number(endereco.searchParams.get("pagina"));
    return Response.json({ eventos: [{ id: `evento-${pagina}`, tipo: pagina === 0 ? "FERRAMENTA_CONCLUIDA" : "CHECKPOINT_SALVO", criadoEm: "2026-12-04T12:05:00Z",
      dados: { ferramenta: "browser_snapshot", duracaoMs: 23, fase: "PREENCHER", prompt: "SECRET_TEST", headers: { Authorization: "SECRET_TEST" } } }], temMais: pagina === 0 });
  }
  return Response.json({ error: "Recurso não simulado." }, { status: 404 });
};

document.documentElement.classList.toggle("dark", params.get("tema") === "dark");
createRoot(document.getElementById("root")!).render(<main className="mx-auto min-w-0 p-4">{params.get("tela") === "historico" ? <HistoricoPage /> : <RotinasPage />}</main>);
