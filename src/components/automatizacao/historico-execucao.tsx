import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { ResumoV2 } from "@/lib/automatizacao/protocolo-v2";
import type { ResumoEtapasV2 } from "@/lib/automatizacao/etapas-v2";
import type { resumoOfertas } from "@/lib/automatizacao/ofertas-anuncio-v2";
import type { FluxoRotinaV2 } from "@/lib/automatizacao/contrato";
import { secundario } from "./estilos";
import { LIMITE_PAGINA_HISTORICO, type VisualizacaoExecucaoHistorico } from "@/lib/automatizacao/historico-navegacao";

export type { VisualizacaoExecucaoHistorico } from "@/lib/automatizacao/historico-navegacao";

type ResumoEtapasHistorico = Omit<ResumoEtapasV2, "vinculos" | "descartes" | "jaAtivos"> & { etapaAtual?: string | null; vinculos?: number; descartes?: number; jaAtivos?: number };

export type ExecucaoHistorico = {
  id: string; status: string; tipo: string; previstoEm: string;
  rotina: { nome: string }; versao: { numero: number };
  motor?: "V1" | "V2"; fluxo?: string | null; protocolo?: number | null;
  resumoV2?: ResumoV2 | ResumoEtapasHistorico | ReturnType<typeof resumoOfertas> | null; revisaoCheckpoint?: number;
  origemId?: string | null; substituidaPorId?: string | null;
  cancelamentoSolicitadoEm?: string | null;
  totalTentativas?: number;
  tentativas: TentativaHistorico[];
};

export type TentativaHistorico = {
  id?: string; iniciadaEm: string; encerradaEm: string | null; status: string; resultado: string | null;
  avisos: { notification: { id: string; status: string } }[];
};
export type TentativasHistorico = { tentativas: TentativaHistorico[]; temMais: boolean; totalTentativas: number };

export type EventosHistorico = {
  eventos: { id: string; tipo: string; criadoEm: string; dados: unknown }[];
  temMais: boolean;
};

const fases: Record<string, string> = { PREPARAR: "Preparar candidatos", CRIAR: "Reconhecer ou criar oferta", PREENCHER: "Preencher e habilitar produtos", VERIFICAR: "Conferir o resultado salvo" };
const fasesEtapas: Record<string, string> = { PREPARAR: "Preparar e reconciliar o trabalho", EXECUTAR: "Executar a etapa autorizada", VERIFICAR: "Conferir o resultado salvo" };
const nomesFluxos: Record<FluxoRotinaV2, string> = { HABILIDADE_ETAPAS: "Habilidade em etapas", SHOPEE_IMPULSIONAMENTO: "Impulsionamento gratuito Shopee", SHOPEE_OFERTA_RELAMPAGO: "Ofertas relâmpago Shopee", SHOPEE_OFERTA_ANUNCIO: "Ofertas relâmpago Shopee por anúncio" };
const camposEvento = { motivo: "Motivo", fase: "Etapa", revisao: "Revisão", idOperacao: "Operação", tipo: "Tipo", duracaoMs: "Duração (ms)", ferramenta: "Ferramenta" };

export function detalhesEventoPermitidos(dados: unknown): { nome: string; valor: string | number }[] {
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) return [];
  const campos = dados as Record<string, unknown>;
  return Object.entries(camposEvento).flatMap<{ nome: string; valor: string | number }>(([chave, nome]) => {
    const valor = campos[chave];
    return typeof valor === "string" ? [{ nome, valor: valor.slice(0, 240) }]
      : typeof valor === "number" && Number.isFinite(valor) ? [{ nome, valor }] : [];
  });
}

const formato = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
export function dataHistorico(valor: string) {
  const data = new Date(valor);
  return Number.isNaN(data.getTime()) ? "Data indisponível" : formato.format(data);
}

export const statusLabel: Record<string, string> = {
  CONTINUACAO: "Continuação agendada", CANCELADA: "Cancelada", CANCELAMENTO_SOLICITADO: "Cancelamento solicitado",
  BLOQUEADA: "Intervenção necessária", PENDENTE: "Pendente", EM_EXECUCAO: "Em execução", AGUARDANDO_RETRY: "Aguardando retentativa",
  CONCLUIDA: "Concluída", FALHA_FINAL: "Falha final", RESERVA_EXPIRADA: "Reserva expirada",
  INDISPONIVEL: "Executor indisponível", SOBREPOSICAO: "Execução anterior em aberto",
  FALHA_ANTERIOR: "Falha anterior bloqueia a rotina", SUPERADO: "Horário mais recente priorizado",
  ATRASO_AGREGADO: "Janela anterior ignorada por atraso",
  SUBSTITUIDA: "Substituída por nova execução",
  QUARENTENA: "Navegador em quarentena", ENCERRAMENTO_CONFIRMADO: "Encerramento confirmado pelo operador",
};
export const statusWhatsApp: Record<string, string> = {
  PENDENTE: "Pendente", SUCESSO: "Aceito pelo provedor", ERRO: "Falha no envio",
};

export function SituacaoHistorico({ status }: { status: string }) {
  const cor = status === "CONCLUIDA" || status === "SUCESSO"
    ? "bg-emerald-50 text-emerald-700 dark:text-emerald-300"
    : ["FALHA_FINAL", "ERRO", "RESERVA_EXPIRADA"].includes(status)
      ? "bg-red-50 text-red-700"
      : ["PENDENTE", "AGUARDANDO_RETRY", "EM_EXECUCAO", "BLOQUEADA", "QUARENTENA"].includes(status)
        ? "bg-amber-50 text-amber-800" : "bg-slate-100 text-slate-700";
  return <span className={`inline-flex max-w-full items-center rounded-md px-2 py-1 text-xs font-medium ${cor}`}>
    {statusLabel[status] ?? statusWhatsApp[status] ?? status}
  </span>;
}

export function HistoricoExecucao({ item, podeIntervir, ocupado, onRetentar, onAplicarAtual, onCancelar, onCarregarEventos, onCarregarTentativas, visualizacao, onVisualizacaoChange, atualizacao = 0, detalhesHref }: {
  item: ExecucaoHistorico; podeIntervir: boolean; ocupado: boolean;
  onRetentar: (id: string, reenviar?: boolean) => void;
  onAplicarAtual?: (id: string) => void;
  onCancelar?: (id: string) => void;
  onCarregarEventos?: (id: string, pagina: number) => Promise<EventosHistorico>;
  onCarregarTentativas?: (id: string, pagina: number) => Promise<TentativasHistorico>;
  visualizacao?: VisualizacaoExecucaoHistorico;
  onVisualizacaoChange?: (visualizacao: VisualizacaoExecucaoHistorico) => void;
  atualizacao?: number; detalhesHref?: string;
}) {
  const ultimaVisualizacao = useRef(visualizacao);
  ultimaVisualizacao.current = visualizacao;
  function mudarVisualizacao(alteracao: Partial<VisualizacaoExecucaoHistorico>) {
    if (!ultimaVisualizacao.current || !onVisualizacaoChange) return;
    const proxima = { ...ultimaVisualizacao.current, ...alteracao };
    ultimaVisualizacao.current = proxima;
    onVisualizacaoChange(proxima);
  }
  const podeRetomar = podeIntervir && item.tipo !== "TESTE_ROTINA" && !item.substituidaPorId && !item.cancelamentoSolicitadoEm && ["FALHA_FINAL", "BLOQUEADA"].includes(item.status);
  const totalTentativas = item.totalTentativas ?? item.tentativas.length;
  const fluxo = item.resumoV2 && "fluxo" in item.resumoV2 ? item.resumoV2.fluxo : item.fluxo;
  const porEtapas = fluxo === "HABILIDADE_ETAPAS" || fluxo === "SHOPEE_IMPULSIONAMENTO";
  const nomeFluxo = fluxo === "HABILIDADE_ETAPAS" || fluxo === "SHOPEE_IMPULSIONAMENTO" || fluxo === "SHOPEE_OFERTA_RELAMPAGO" || fluxo === "SHOPEE_OFERTA_ANUNCIO" ? nomesFluxos[fluxo] : "Ofertas relâmpago Shopee";
  return <article className="min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
    <div className="space-y-4 p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-medium text-slate-500">{item.tipo === "TESTE_ROTINA" ? "Teste de rotina" : "Execução de rotina"}</p>
          <h3 className="break-words font-semibold text-slate-900">{item.rotina.nome}</h3>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2"><SituacaoHistorico status={item.cancelamentoSolicitadoEm && !["CANCELADA", "QUARENTENA", "CONCLUIDA"].includes(item.status) ? "CANCELAMENTO_SOLICITADO" : item.status} />
          {detalhesHref && <Link href={detalhesHref} className={secundario}>Ver detalhes</Link>}
        </div>
      </div>
      {item.motor === "V2" && podeIntervir && onCancelar && ["PENDENTE", "AGUARDANDO_RETRY", "EM_EXECUCAO", "QUARENTENA"].includes(item.status) && <div className="space-y-2">
        <button type="button" className={secundario} disabled={ocupado || !!item.cancelamentoSolicitadoEm} onClick={() => onCancelar(item.id)}>{item.cancelamentoSolicitadoEm ? "Cancelamento solicitado" : "Cancelar execução"}</button>
        <p className="text-xs text-slate-500">Interrompe esta execução pela próxima renovação. Uma ação já enviada pode terminar; efeitos confirmados são preservados.</p>
      </div>}
      {item.cancelamentoSolicitadoEm && item.status !== "CANCELADA" && <p role="status" className="text-sm text-amber-800">Cancelamento registrado. A confirmação depende do encerramento das chamadas; quarentena exige conferência na VM.</p>}
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-xs text-slate-500">Horário previsto · Brasília</dt><dd className="mt-1">{dataHistorico(item.previstoEm)}</dd></div>
        <div><dt className="text-xs text-slate-500">Habilidade</dt><dd className="mt-1">Versão {item.versao.numero}</dd></div>
        <div><dt className="text-xs text-slate-500">{item.motor === "V2" ? "Fases executadas" : "Tentativas"}</dt><dd className="mt-1">{totalTentativas || "Ainda não iniciada"}</dd></div>
      </dl>
      <p className="text-sm text-slate-600">Motor <strong>{item.motor ?? "V1"}</strong>{item.motor === "V2" ? ` · Protocolo ${item.protocolo ?? "não informado"} · ${nomeFluxo}` : " · Execução por prompt"}</p>
      {item.motor === "V2" && <section className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-4" aria-label="Progresso da execução por etapas">
        {item.resumoV2 ? <>
          <p className="text-sm font-medium">Etapa: {(porEtapas ? fasesEtapas : fases)[item.resumoV2.fase] ?? item.resumoV2.fase}</p>
          {"periodosTotal" in item.resumoV2 && <div className="space-y-1 text-sm" role="status">
            <p>Períodos resolvidos: {item.resumoV2.periodosResolvidos} de {item.resumoV2.periodosTotal} · Anúncios confirmados na ocorrência: {item.resumoV2.anunciosConfirmadosTotal}</p>
            {item.resumoV2.parcial && <p className="text-amber-800">Resultado parcial: confirmações preservadas; consulte os períodos pendentes.</p>}
            <ul className="space-y-2 break-words">{item.resumoV2.periodos.map(p => <li key={p.chave}>
              {dataHistorico(p.inicio)} — {dataHistorico(p.fim)} · {p.confirmados}/{p.capacidade} anúncios · {p.estado}
              {p.motivo && <span className="block">{p.motivo}</span>}
            </li>)}</ul>
          </div>}
          {"etapaAtual" in item.resumoV2 && item.resumoV2.etapaAtual && <p className="break-words text-sm">Trabalho atual: {item.resumoV2.etapaAtual}</p>}
          <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
            <div><dt className="text-xs text-slate-500">{fluxo === "HABILIDADE_ETAPAS" ? "Etapas confirmadas" : fluxo === "SHOPEE_IMPULSIONAMENTO" ? "Anúncios impulsionados" : "Anúncios habilitados"}</dt><dd className="mt-1">{item.resumoV2.habilitados} de {item.resumoV2.capacidade}</dd></div>
            <div><dt className="text-xs text-slate-500">{fluxo === "HABILIDADE_ETAPAS" ? "Etapas planejadas" : fluxo === "SHOPEE_IMPULSIONAMENTO" ? "Candidatos coletados" : "Candidatos preparados"}</dt><dd className="mt-1">{item.resumoV2.candidatos}</dd></div>
            <div><dt className="text-xs text-slate-500">Último avanço confirmado</dt><dd className="mt-1">{item.resumoV2.ultimaEvolucaoEm ? dataHistorico(item.resumoV2.ultimaEvolucaoEm) : "Ainda não registrado"}</dd></div>
            <div><dt className="text-xs text-slate-500">Revisão do progresso</dt><dd className="mt-1">{item.revisaoCheckpoint ?? item.resumoV2.revisao}</dd></div>
          </dl>
          {"vinculos" in item.resumoV2 && <p className="text-sm">Vínculos verificados: {item.resumoV2.vinculos ?? "não informado"} · Descartes: {item.resumoV2.descartes ?? "não informado"} · Já ativos: {item.resumoV2.jaAtivos ?? "não informado"}</p>}
          {item.resumoV2.ofertaId && <p className="break-words text-sm">Oferta Shopee: {item.resumoV2.ofertaId}</p>}
          {item.resumoV2.pendencia && <p className="break-words text-sm text-amber-800">Pendência: {item.resumoV2.pendencia}</p>}
        </> : <p className="text-sm text-slate-600">O progresso ainda não foi registrado. Quantidades permanecem desconhecidas.</p>}
        <p className="text-xs text-slate-500">Atividade do processo e chamada de ferramenta não comprovam {porEtapas ? "conclusão do trabalho" : "produtos salvos"}. O progresso mostra apenas o que foi confirmado.</p>
      </section>}
      {item.origemId && <p className="break-words text-sm text-slate-600 [overflow-wrap:anywhere]">Continuação vinculada à execução <Link className="underline underline-offset-2" href={`/automatizacao/historico/${encodeURIComponent(item.origemId)}`}>{item.origemId}</Link>.</p>}
      {(item.status === "SUBSTITUIDA" || item.substituidaPorId) && <p className="break-words text-sm text-slate-600 [overflow-wrap:anywhere]">Esta execução foi substituída{item.substituidaPorId && <> pela execução <Link className="underline underline-offset-2" href={`/automatizacao/historico/${encodeURIComponent(item.substituidaPorId)}`}>{item.substituidaPorId}</Link></>}. Acompanhe a continuação; a origem não pode ser retomada.</p>}
      {item.status === "QUARENTENA" && <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
        <p>O tempo limite não comprova o encerramento das chamadas. Confira na VM se ainda há alguma chamada ativa antes de liberar o navegador; o efeito remoto será reconciliado antes da retomada.</p>
        {podeIntervir && <Link href="/automatizacao/rotinas" className={`${secundario} w-fit`}>Conferir recurso do navegador</Link>}
      </div>}
      {podeRetomar && <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2"><button type="button" className={secundario} disabled={ocupado} onClick={() => onRetentar(item.id)}>Retomar execução original</button>
          <p className="text-xs text-slate-500">Preserva a versão {item.versao.numero}, o motor {item.motor ?? "V1"} e o trabalho já registrado. Bloqueios exigem intervenção antes da retomada.</p></div>
        {onAplicarAtual && <div className="space-y-2"><button type="button" className={secundario} disabled={ocupado} onClick={() => onAplicarAtual(item.id)}>Aplicar versão atual e continuar</button>
          <p className="text-xs text-slate-500">Cria uma continuação vinculada, com o mesmo motor, fluxo e contexto do trabalho. O servidor confere a compatibilidade do progresso.</p></div>}
      </div>}
    </div>
    {item.motor === "V2" && onCarregarEventos && <EventosExecucao id={item.id} carregar={onCarregarEventos} atualizacao={atualizacao}
      aberta={visualizacao?.eventosAbertos} paginaControlada={visualizacao?.paginaEventos}
      onAberta={visualizacao && onVisualizacaoChange ? aberta => mudarVisualizacao({ eventosAbertos: aberta }) : undefined}
      onPagina={visualizacao && onVisualizacaoChange ? pagina => mudarVisualizacao({ paginaEventos: pagina }) : undefined} />}
    {totalTentativas > 0 && <TentativasExecucao key={visualizacao ? item.id : `${item.id}:${totalTentativas}:${item.tentativas[0]?.id ?? item.tentativas[0]?.iniciadaEm ?? ""}`}
      id={item.id} porFases={item.motor === "V2"} iniciais={item.tentativas} total={totalTentativas} carregar={onCarregarTentativas} atualizacao={atualizacao}
      aberta={visualizacao?.tentativasAbertas} paginaControlada={visualizacao?.paginaTentativas}
      onAberta={visualizacao && onVisualizacaoChange ? aberta => mudarVisualizacao({ tentativasAbertas: aberta }) : undefined}
      onPagina={visualizacao && onVisualizacaoChange ? pagina => mudarVisualizacao({ paginaTentativas: pagina }) : undefined}
      podeIntervir={podeIntervir} ocupado={ocupado} onRetentar={onRetentar} />}
  </article>;
}

type PaginaDetalhe<T> = { id: string; pagina: number; dados: T };

/** Mantém o último resultado visível e invalida apenas a consulta superada. */
function usePaginaDetalhe<T>({ id, pagina, aberta, atualizacao, carregar, consultarPagina = true }: {
  id: string; pagina: number; aberta: boolean; atualizacao: number;
  carregar?: (id: string, pagina: number) => Promise<T>; consultarPagina?: boolean;
}) {
  const [resultado, setResultado] = useState<PaginaDetalhe<T> | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");
  const [pedido, setPedido] = useState(0);
  const consulta = useRef(0);
  const ultimaValida = useRef<string | null>(null);
  const atualizar = useCallback(() => setPedido(anterior => anterior + 1), []);

  useEffect(() => {
    const atual = ++consulta.current;
    let ativa = true;
    if (!aberta || !consultarPagina || !carregar) {
      setCarregando(false);
      if (!consultarPagina) setErro("");
      return;
    }
    const chave = `${id}:${pagina}:${atualizacao}:${pedido}`;
    if (ultimaValida.current === chave) { setCarregando(false); setErro(""); return; }
    setCarregando(true);
    setErro("");
    void carregar(id, pagina).then(dados => {
      if (!ativa || atual !== consulta.current) return;
      ultimaValida.current = chave;
      setResultado({ id, pagina, dados });
    }).catch(error => {
      if (ativa && atual === consulta.current) setErro(error instanceof Error ? error.message : "Não foi possível atualizar os detalhes.");
    }).finally(() => {
      if (ativa && atual === consulta.current) setCarregando(false);
    });
    return () => { ativa = false; };
  }, [id, pagina, aberta, atualizacao, carregar, consultarPagina, pedido]);

  return { resultado: resultado?.id === id ? resultado : null, carregando, erro, atualizar };
}

type ControleDetalhe = {
  aberta?: boolean; paginaControlada?: number; atualizacao: number;
  onAberta?: (aberta: boolean) => void; onPagina?: (pagina: number) => void;
};

function TentativasExecucao({ id, porFases, iniciais, total, carregar, podeIntervir, ocupado, onRetentar,
  aberta, paginaControlada, atualizacao, onAberta, onPagina }: {
  id: string; porFases?: boolean; iniciais: TentativaHistorico[]; total: number;
  carregar?: (id: string, pagina: number) => Promise<TentativasHistorico>;
  podeIntervir: boolean; ocupado: boolean; onRetentar: (id: string, reenviar?: boolean) => void;
} & ControleDetalhe) {
  const [paginaLocal, setPaginaLocal] = useState(0);
  const [abertaLocal, setAbertaLocal] = useState(false);
  const pagina = paginaControlada ?? paginaLocal;
  const { resultado, carregando, erro, atualizar } = usePaginaDetalhe({ id, pagina, atualizacao,
    aberta: aberta ?? abertaLocal, carregar, consultarPagina: pagina !== 0 });
  const dados = resultado?.dados;
  const tentativas = pagina === 0 ? iniciais : dados?.tentativas ?? iniciais;
  const paginaExibida = pagina === 0 ? 0 : resultado?.pagina ?? 0;
  const quantidade = pagina === 0 ? total : dados?.totalTentativas ?? total;
  const temMais = pagina === 0 ? total > iniciais.length : dados?.temMais ?? total > iniciais.length;
  function mudarPagina(proxima: number) {
    if (pagina === proxima) atualizar();
    else if (onPagina) onPagina(proxima);
    else setPaginaLocal(proxima);
  }
  return <details className="group border-t border-slate-200" open={aberta} onToggle={evento => {
    const valor = evento.currentTarget.open;
    if (aberta !== undefined) { if (valor !== aberta) onAberta?.(valor); }
    else setAbertaLocal(valor);
  }}>
      <summary className="min-h-11 cursor-pointer px-5 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-offset-[-2px]">Ver tentativas, resultados e WhatsApp ({quantidade})</summary>
      <div aria-busy={carregando}>
      {porFases && <p className="px-5 pt-4 text-xs text-slate-500">No V2, cada registro abaixo representa uma fase. Continuação agendada não significa falha.</p>}
      {carregando && <p role="status" className="px-5 pt-4 text-sm">Carregando tentativas…</p>}
      {erro && <p role="alert" className="px-5 pt-4 text-sm text-red-700">{erro} Os dados anteriores foram mantidos e podem estar desatualizados. Use os controles abaixo para tentar novamente.</p>}
      <ol className="space-y-4 border-t border-slate-200 bg-slate-50 p-4 sm:p-5" aria-label="Tentativas, mais recentes primeiro">
        {tentativas.map((tentativa, indice) => <li key={tentativa.id ?? `${tentativa.iniciadaEm}-${indice}`} className="min-w-0 space-y-4 rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold">{porFases ? "Fase" : "Tentativa"} {quantidade - paginaExibida * 10 - indice}{paginaExibida === 0 && indice === 0 && <span className="ml-2 text-xs font-normal text-slate-500">Mais recente</span>}</h4>
            <SituacaoHistorico status={porFases && tentativa.status === "AGUARDANDO_RETRY" ? "CONTINUACAO" : tentativa.status} />
          </div>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-xs text-slate-500">Início · Brasília</dt><dd className="mt-1">{dataHistorico(tentativa.iniciadaEm)}</dd></div>
            <div><dt className="text-xs text-slate-500">Encerramento · Brasília</dt><dd className="mt-1">{tentativa.encerradaEm ? dataHistorico(tentativa.encerradaEm) : "Não registrado"}</dd></div>
          </dl>
          <div className="space-y-2 border-t border-slate-200 pt-3">
            <p className="text-xs font-medium text-slate-500">Notificações WhatsApp</p>
            {!tentativa.avisos.length ? <p className="text-sm text-slate-500">Não aplicável</p> : <ul className="space-y-2">
              {tentativa.avisos.map(({ notification }, i) => <li key={notification.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span>Aviso {i + 1}</span><SituacaoHistorico status={notification.status} />
                {podeIntervir && notification.status === "ERRO" && <button className={secundario} disabled={ocupado} onClick={() => onRetentar(notification.id, true)}>Reenviar aviso {i + 1}</button>}
              </li>)}
            </ul>}
          </div>
          {tentativa.resultado && <div className="space-y-2 border-t border-slate-200 pt-3">
            <p className="text-xs font-medium text-slate-500">Resultado da tentativa</p>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-slate-50 p-3 font-sans text-sm leading-relaxed [overflow-wrap:anywhere]" tabIndex={0} aria-label="Resultado da tentativa">{tentativa.resultado}</pre>
          </div>}
        </li>)}
      </ol>
      {carregar && quantidade > 10 && <nav aria-label="Paginação das tentativas" className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 p-4 sm:px-5">
        <button type="button" className={secundario} disabled={carregando || paginaExibida === 0} onClick={() => mudarPagina(paginaExibida - 1)}>Tentativas mais recentes</button>
        <span className="text-sm">Página de tentativas {paginaExibida + 1} · {quantidade} no total</span>
        <button type="button" className={secundario} disabled={carregando || !temMais || paginaExibida >= LIMITE_PAGINA_HISTORICO} onClick={() => mudarPagina(paginaExibida + 1)}>Tentativas anteriores</button>
      </nav>}
      </div>
    </details>;
}

function EventosExecucao({ id, carregar, aberta, paginaControlada, atualizacao, onAberta, onPagina }: {
  id: string; carregar: (id: string, pagina: number) => Promise<EventosHistorico>;
} & ControleDetalhe) {
  const [paginaLocal, setPaginaLocal] = useState(0);
  const [abertaLocal, setAbertaLocal] = useState(false);
  const pagina = paginaControlada ?? paginaLocal;
  const { resultado, carregando, erro, atualizar } = usePaginaDetalhe({ id, pagina, atualizacao,
    aberta: aberta ?? abertaLocal, carregar });
  const dados = resultado?.dados;
  const paginaExibida = resultado?.pagina ?? pagina;
  function mudarPagina(proxima: number) {
    if (pagina === proxima) atualizar();
    else if (onPagina) onPagina(proxima);
    else setPaginaLocal(proxima);
  }

  return <details className="border-t border-slate-200" open={aberta} onToggle={evento => {
    const valor = evento.currentTarget.open;
    if (aberta !== undefined) { if (valor !== aberta) onAberta?.(valor); }
    else setAbertaLocal(valor);
  }}>
    <summary className="min-h-11 cursor-pointer px-5 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-offset-[-2px]">Ver eventos da execução por etapas</summary>
    <div className="space-y-3 border-t border-slate-200 bg-slate-50 p-4 sm:p-5" aria-busy={carregando}>
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-slate-500">Eventos consultados sob demanda, em páginas limitadas.</p>
        <button type="button" className={secundario} disabled={carregando} onClick={atualizar}>Atualizar eventos</button></div>
      {carregando && <p role="status" className="text-sm">Carregando eventos…</p>}
      {erro && <p role="alert" className="text-sm text-red-700">{erro} Os dados anteriores foram mantidos e podem estar desatualizados.</p>}
      {dados && !dados.eventos.length && <p className="text-sm text-slate-600">Nenhum evento registrado nesta página.</p>}
      {dados && <ol className="space-y-3" aria-label="Eventos da execução">{dados.eventos.map((evento) => <li key={evento.id} className="min-w-0 space-y-2 rounded-md border border-slate-200 bg-white p-3">
        <p className="break-words text-sm font-medium">{evento.tipo}</p><p className="text-xs text-slate-500">{dataHistorico(evento.criadoEm)}</p>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">{detalhesEventoPermitidos(evento.dados).map((campo) => <div key={campo.nome} className="min-w-0"><dt className="text-xs text-slate-500">{campo.nome}</dt><dd className="break-words [overflow-wrap:anywhere]">{campo.valor}</dd></div>)}</dl>
      </li>)}</ol>}
      {dados && <nav aria-label="Paginação dos eventos" className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className={secundario} disabled={carregando || paginaExibida === 0} onClick={() => mudarPagina(paginaExibida - 1)}>Eventos anteriores</button>
        <span className="text-sm">Página de eventos {paginaExibida + 1}</span>
        <button type="button" className={secundario} disabled={carregando || !dados.temMais || paginaExibida >= LIMITE_PAGINA_HISTORICO} onClick={() => mudarPagina(paginaExibida + 1)}>Próximos eventos</button>
      </nav>}
    </div>
  </details>;
}
