"use client";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/components/auth-provider";
import { lerVisualizacaoExecucao, serializarVisualizacaoExecucao, type VisualizacaoExecucaoHistorico } from "@/lib/automatizacao/historico-navegacao";
import { Feedback, painel, secundario, TelaAutomatizacao, useAutomatizacaoApi } from "./compartilhado";
import { HistoricoExecucao, type EventosHistorico, type ExecucaoHistorico, type TentativasHistorico } from "./historico-execucao";

type ExecucaoDetalhada = ExecucaoHistorico & { rotinaId: string };
const formatoConsulta = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "medium" });

export default function DetalhesExecucao({ execucaoId }: { execucaoId: string }) {
  const { usuario, session } = useAuth();
  const escopo = `${session?.user?.id ?? ""}:${usuario?.id ?? ""}:${usuario?.aplicativo_id ?? ""}:${execucaoId}`;
  return <TelaAutomatizacao titulo="Detalhes da execução" descricao="Consulte o progresso, as tentativas e os resultados desta execução de rotina.">
    <Suspense fallback={<Feedback carregando />}><ConteudoExecucao key={escopo} execucaoId={execucaoId} /></Suspense>
  </TelaAutomatizacao>;
}

function ConteudoExecucao({ execucaoId }: { execucaoId: string }) {
  const api = useAutomatizacaoApi();
  const { usuario } = useAuth();
  const busca = useSearchParams();
  const router = useRouter();
  const [execucao, setExecucao] = useState<ExecucaoDetalhada | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState("");
  const [consultadoEm, setConsultadoEm] = useState<Date | null>(null);
  const [atualizacao, setAtualizacao] = useState(0);
  const consulta = useRef(0);
  const emConsulta = useRef(false);
  const mutacao = useRef(false);
  const montado = useRef(true);
  const ciclo = useRef(0);
  const visualizacao = lerVisualizacaoExecucao(busca);
  const carregar = useCallback(async () => {
    if (emConsulta.current) return;
    emConsulta.current = true;
    const atual = ++consulta.current;
    setCarregando(true);
    setErro("");
    try {
      const resposta = await api<ExecucaoDetalhada>(`execucao?id=${encodeURIComponent(execucaoId)}`);
      if (atual !== consulta.current) return;
      setExecucao(resposta);
      setConsultadoEm(new Date());
      setAtualizacao(valor => valor + 1);
    } catch (error) {
      if (atual === consulta.current) setErro(error instanceof Error ? error.message : "Não foi possível consultar esta execução.");
    } finally {
      if (atual === consulta.current) { emConsulta.current = false; setCarregando(false); }
    }
  }, [api, execucaoId]);

  const invalidarConsultas = useCallback(() => {
    montado.current = false;
    ciclo.current++;
    consulta.current++;
    emConsulta.current = false;
  }, []);

  useEffect(() => {
    montado.current = true;
    void carregar();
    return invalidarConsultas;
  }, [carregar, invalidarConsultas]);

  const carregarEventos = useCallback((id: string, pagina: number) => api<EventosHistorico>(`eventos?id=${encodeURIComponent(id)}&pagina=${pagina}`), [api]);
  const carregarTentativas = useCallback((id: string, pagina: number) => api<TentativasHistorico>(`tentativas?id=${encodeURIComponent(id)}&pagina=${pagina}`), [api]);

  function mudarVisualizacao(proxima: VisualizacaoExecucaoHistorico) {
    const query = serializarVisualizacaoExecucao(busca.toString(), proxima);
    router.replace(`/automatizacao/historico/${encodeURIComponent(execucaoId)}?${query}`, { scroll: false });
  }

  async function retentar(id: string, acao: "retomar" | "aplicar_atual" | "reenviar" | "cancelar") {
    if (mutacao.current || emConsulta.current) return;
    mutacao.current = true;
    const cicloInicial = ciclo.current;
    setSalvando(true); setSucesso(""); setErro("");
    try {
      const resposta = await api<{ situacao?: string }>(`historico?id=${encodeURIComponent(id)}&acao=${acao}`, "POST");
      if (!montado.current || cicloInicial !== ciclo.current) return;
      setSucesso(acao === "cancelar" ? resposta.situacao === "CANCELADA" ? "Execução cancelada." : "Cancelamento solicitado. Aguarde o encerramento das chamadas." : acao === "reenviar" ? "Notificação reenfileirada."
        : acao === "aplicar_atual" ? resposta.situacao === "EXISTENTE"
          ? "A continuação com a versão atual já existe. Acompanhe a execução vinculada."
          : "Continuação com a versão atual enfileirada. O motor original foi preservado."
        : "Execução original reenfileirada, preservando o motor e a versão da tarefa.");
      await carregar();
    } catch (error) { if (montado.current && cicloInicial === ciclo.current) setErro(error instanceof Error ? error.message : "Não foi possível realizar a ação."); }
    finally { mutacao.current = false; if (montado.current) setSalvando(false); }
  }

  const voltar = execucao ? `/automatizacao/historico?rotinaId=${encodeURIComponent(execucao.rotinaId)}` : "/automatizacao/historico";
  return <div className="min-w-0 space-y-4">
    <section className={painel} aria-label="Consulta da execução">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href={voltar} className={`${secundario} inline-flex items-center`}>Voltar ao Histórico</Link>
        <button type="button" className={secundario} disabled={carregando || salvando} onClick={() => void carregar()}>Atualizar</button>
      </div>
      <p className="break-all text-xs text-slate-500">Execução: {execucaoId}</p>
      {consultadoEm && <p className="text-xs text-slate-500">Resumo consultado em {formatoConsulta.format(consultadoEm)} · Brasília</p>}
      <p className="text-xs text-slate-500">Use F5 ou Atualizar para consultar mudanças nesta execução.</p>
    </section>
    <Feedback carregando={carregando} erro={erro} sucesso={sucesso} />
    {erro && execucao && <p role="status" className="text-sm text-amber-800">Os dados exibidos são da consulta anterior. A atualização não foi concluída; tente novamente.</p>}
    {execucao && <section aria-label="Execução de rotina" aria-busy={carregando || salvando}>
      <HistoricoExecucao item={execucao} podeIntervir={!!usuario?.podeIntervirAutomatizacao} ocupado={carregando || salvando}
        visualizacao={visualizacao} onVisualizacaoChange={mudarVisualizacao} atualizacao={atualizacao}
        onRetentar={(id, reenviar) => void retentar(id, reenviar ? "reenviar" : "retomar")}
        onCancelar={id => void retentar(id, "cancelar")}
        onAplicarAtual={id => void retentar(id, "aplicar_atual")}
        onCarregarEventos={carregarEventos} onCarregarTentativas={carregarTentativas} />
    </section>}
  </div>;
}
