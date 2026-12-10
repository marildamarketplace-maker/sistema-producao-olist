"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth-provider";
import type { FluxoRotinaV2, HorarioRotina } from "@/lib/automatizacao/contrato";
import type { ConflitoTesteRotina } from "@/lib/automatizacao/teste-rotina-contrato";
import { botao, ErroAutomatizacaoApi, Feedback, painel, secundario, TelaAutomatizacao, useAutomatizacaoApi } from "@/components/automatizacao/compartilhado";

const dias = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const horarioNovo = { dia: 1, hora: "08:00" };
type Motor = "V1" | "V2";
type Fluxo = FluxoRotinaV2 | null;
const nomesFluxos: Record<FluxoRotinaV2, string> = {
  HABILIDADE_ETAPAS: "Habilidade em etapas",
  SHOPEE_IMPULSIONAMENTO: "Impulsionamento gratuito Shopee",
  SHOPEE_OFERTA_RELAMPAGO: "Ofertas relâmpago Shopee",
  SHOPEE_OFERTA_ANUNCIO: "Ofertas relâmpago Shopee por anúncio",
};
const descricoesFluxos: Record<FluxoRotinaV2, string> = {
  HABILIDADE_ETAPAS: "Executa a habilidade selecionada em etapas limitadas, com progresso salvo, verificação e retomada. Os alvos e as ações seguem as instruções dessa habilidade.",
  SHOPEE_IMPULSIONAMENTO: "Seleciona candidatos no ERP, impulsiona gratuitamente na Shopee e confere o cronômetro. Escolha uma habilidade de impulsionamento compatível.",
  SHOPEE_OFERTA_RELAMPAGO: "Prepara candidatos, reconhece a oferta Shopee, preenche em lotes e confere os produtos salvos. Escolha uma habilidade de ofertas relâmpago compatível.",
  SHOPEE_OFERTA_ANUNCIO: "Somente Shopee: coordena os períodos de hoje até depois de amanhã e salva um anúncio por fase. Até 100 fases ou duas horas; progresso parcial preservado. Exclusivo para novas execuções.",
};
type FormRotina = { id: string; revisao: string; nome: string; habilidadeId: string; ativa: boolean; horarios: HorarioRotina[]; motor: Motor; fluxo: Fluxo };
const vazio: FormRotina = { id: "", revisao: "", nome: "", habilidadeId: "", ativa: false, horarios: [horarioNovo], motor: "V1", fluxo: null };
type Rotina = Omit<FormRotina, "motor" | "fluxo"> & { motor?: Motor; fluxo?: Fluxo; arquivada: boolean };
type Habilidade = { id: string; nome: string; arquivada: boolean };
type RecursoBrowser = { modo: Motor; estado: "LIVRE" | "OCUPADO" | "QUARENTENA"; revisao: number; motivo: string | null; execucaoId: string | null };
type RespostaTeste = { id: string; situacao: string; motor: Motor; fluxo: Fluxo };
type FeedbackTeste = { carregando: boolean; erro?: string; resposta?: RespostaTeste; conflito?: ConflitoTesteRotina;
  confirmarEncerramento?: boolean; confirmarEstadoRemoto?: boolean };

export default function RotinasPage() {
  return <TelaAutomatizacao titulo="Rotinas" descricao="Programe execuções semanais ou mensais no horário de São Paulo."><Rotinas /></TelaAutomatizacao>;
}

function Rotinas() {
  const api = useAutomatizacaoApi();
  const { usuario } = useAuth();
  const [rotinas, setRotinas] = useState<Rotina[]>([]);
  const [habilidades, setHabilidades] = useState<Habilidade[]>([]);
  const campoNome = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState(vazio);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState("");
  const [testes, setTestes] = useState<Record<string, FeedbackTeste>>({});
  const carregar = useCallback(async () => {
    try {
      const [lista, prompts] = await Promise.all([api<Rotina[]>("rotinas"), api<Habilidade[]>("habilidades")]);
      setRotinas(lista);
      setHabilidades(prompts);
    } catch (error) { setErro((error as Error).message); }
    finally { setCarregando(false); }
  }, [api]);
  useEffect(() => { void carregar(); }, [carregar]);

  async function alterar(method: string, rotina: FormRotina | Rotina = form, ativa?: boolean) {
    setSalvando(true);
    setErro("");
    setSucesso("");
    try {
      const acao = ativa === undefined ? "" : "&acao=status";
      const dados = ativa === undefined ? rotina : { ativa, revisao: rotina.revisao };
      await api(rotina.id ? `rotinas?id=${rotina.id}${acao}` : "rotinas", method, method === "DELETE" ? undefined : dados);
      if (rotina.id) setTestes((atuais) => { const novos = { ...atuais }; delete novos[rotina.id]; return novos; });
      setForm(vazio);
      setSucesso(method === "DELETE" ? "Rotina arquivada." : "Rotina salva.");
      await carregar();
    } catch (error) { setErro((error as Error).message); await carregar(); }
    finally { setSalvando(false); }
  }

  async function testar(id: string, usarAtual = false) {
    const anterior = testes[id];
    if (usarAtual && (!anterior?.conflito || !anterior.confirmarEncerramento || !anterior.confirmarEstadoRemoto)) return;
    setSalvando(true);
    setErro("");
    setSucesso("");
    setTestes((atuais) => ({ ...atuais, [id]: { ...(usarAtual ? anterior : {}), carregando: true, erro: undefined } }));
    try {
      const resposta = await api<RespostaTeste>(`testar-rotina?id=${id}${usarAtual ? "&acao=usar_atual" : ""}`, "POST",
        usarAtual && anterior?.conflito ? { execucaoAnteriorId: anterior.conflito.execucaoAnterior.id,
          revisaoRotina: anterior.conflito.revisaoRotina, confirmarEncerramento: true, confirmarEstadoRemoto: true } : undefined);
      if (!resposta || typeof resposta.id !== "string" || !resposta.id || (resposta.motor !== "V1" && resposta.motor !== "V2")) throw new Error("A resposta não identificou o motor da execução. Confira o Histórico e atualize o backend antes de tentar novamente.");
      setTestes((atuais) => ({ ...atuais, [id]: { carregando: false, resposta } }));
    } catch (error) { setTestes((atuais) => ({ ...atuais, [id]: { carregando: false,
      erro: error instanceof Error ? error.message : "Não foi possível testar a rotina.",
      conflito: error instanceof ErroAutomatizacaoApi ? error.conflito : undefined,
    } })); }
    finally { setSalvando(false); }
  }

  function confirmarTeste(id: string, campo: "confirmarEncerramento" | "confirmarEstadoRemoto", valor: boolean) {
    setTestes((atuais) => {
      const atual = atuais[id];
      return atual?.conflito ? { ...atuais, [id]: { ...atual, [campo]: valor } } : atuais;
    });
  }

  function editarRotina(item: Rotina) {
    setForm({ ...item, motor: item.motor ?? "V1", fluxo: item.motor === "V2" ? item.fluxo ?? "HABILIDADE_ETAPAS" : null });
    campoNome.current?.focus();
    campoNome.current?.scrollIntoView({ block: "center" });
  }

  function salvar(evento: FormEvent) {
    evento.preventDefault();
    void alterar(form.id ? "PATCH" : "POST");
  }

  function editarHorario(index: number, horario: HorarioRotina) {
    setForm({ ...form, horarios: form.horarios.map((item, i) => i === index ? horario : item) });
  }

  return <div className="space-y-4">
    <Feedback {...{ carregando, erro, sucesso }} />
    <ModoNavegador />
    {usuario?.podeGerenciarRotinas && <form onSubmit={salvar} className={painel}>
      <h2 className="font-semibold">{form.id ? "Editar rotina" : "Nova rotina"}</h2>
      <fieldset disabled={salvando} className="min-w-0 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm">Nome<input ref={campoNome} className="input mt-1 min-h-11 w-full" required maxLength={120} value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })} /></label>
          <label className="text-sm">Habilidade<select className="input mt-1 min-h-11 w-full" required value={form.habilidadeId} onChange={(e) => setForm({ ...form, habilidadeId: e.target.value })}>
            <option value="">Selecione</option>{habilidades.filter((item) => !item.arquivada).map((item) => <option key={item.id} value={item.id}>{item.nome}</option>)}
          </select></label>
        </div>
        <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-4">
          <label className="block text-sm">Motor da rotina<select className="input mt-1 min-h-11 w-full" value={form.motor} aria-describedby="motor-rotina-descricao" onChange={(e) => {
            const motor = e.target.value === "V2" ? "V2" : "V1";
            setForm({ ...form, motor, fluxo: motor === "V2" ? form.fluxo ?? "HABILIDADE_ETAPAS" : null });
          }}>
            <option value="V1">V1 · Execução por prompt</option>
            <option value="V2">V2 · Execução por etapas com retomada</option>
          </select></label>
          <p id="motor-rotina-descricao" className="text-sm text-slate-600">{form.motor === "V2"
            ? "O motor V2 registra o progresso entre etapas. Escolha abaixo o fluxo e a habilidade que definem o trabalho."
            : "Executa o prompt completo da habilidade pelo motor original."}</p>
          {form.motor === "V2" && <>
            <label className="block text-sm">Fluxo V2<select className="input mt-1 min-h-11 w-full" value={form.fluxo ?? "HABILIDADE_ETAPAS"} aria-describedby="fluxo-v2-descricao" onChange={(evento) => {
              const fluxo = evento.target.value;
              if (fluxo === "HABILIDADE_ETAPAS" || fluxo === "SHOPEE_IMPULSIONAMENTO" || fluxo === "SHOPEE_OFERTA_RELAMPAGO" || fluxo === "SHOPEE_OFERTA_ANUNCIO") setForm({ ...form, fluxo });
            }}>{Object.entries(nomesFluxos).map(([fluxo, nome]) => <option key={fluxo} value={fluxo}>{nome}</option>)}</select></label>
            <p id="fluxo-v2-descricao" className="text-sm text-slate-600">{descricoesFluxos[form.fluxo ?? "HABILIDADE_ETAPAS"]}</p>
          </>}
          <p className="text-sm text-slate-600">O motor escolhido vale para novas execuções. Trabalhos já enfileirados mantêm seu motor e sua instrução. O navegador precisa estar no modo correspondente.</p>
        </div>
        <p className="text-sm">Destino: WhatsApp configurado no aplicativo</p>
        <p className="text-sm">Use horários de São Paulo com pelo menos 15 minutos de intervalo entre si e em relação às outras rotinas ativas. Essa regra também é conferida ao ativar a rotina.</p>
        <p className="text-sm">Na agenda mensal, o dia escolhido só executa nos meses em que existe. Por exemplo, dia 31 não executa em fevereiro.</p>
        {form.horarios.map((item, index) => <div key={index} className="grid items-end gap-2 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_auto]">
          <label className="min-w-0 text-sm">Frequência {index + 1}<select className="input mt-1 min-h-11 w-full" value={"diaMes" in item ? "mensal" : "semanal"} onChange={(e) => editarHorario(index, e.target.value === "mensal" ? { diaMes: 1, hora: item.hora } : { dia: 1, hora: item.hora })}>
            <option value="semanal">Semanal</option><option value="mensal">Mensal</option>
          </select></label>
          {"diaMes" in item
            ? <label className="min-w-0 text-sm">Dia do mês {index + 1}<select className="input mt-1 min-h-11 w-full" value={item.diaMes} onChange={(e) => editarHorario(index, { diaMes: Number(e.target.value), hora: item.hora })}>{Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}</select></label>
            : <label className="min-w-0 text-sm">Dia da semana {index + 1}<select className="input mt-1 min-h-11 w-full" value={item.dia} onChange={(e) => editarHorario(index, { dia: Number(e.target.value), hora: item.hora })}>{dias.map((dia, i) => <option key={dia} value={i}>{dia}</option>)}</select></label>}
          <label className="min-w-0 text-sm">Horário {index + 1}<input type="time" required className="input mt-1 min-h-11 w-full" value={item.hora} onChange={(e) => editarHorario(index, { ...item, hora: e.target.value })} /></label>
          <button type="button" className={secundario} disabled={form.horarios.length === 1} onClick={() => setForm({ ...form, horarios: form.horarios.filter((_, i) => i !== index) })}>Remover horário {index + 1}</button>
        </div>)}
        <button type="button" className={secundario} disabled={form.horarios.length >= 56} onClick={() => setForm({ ...form, horarios: [...form.horarios, horarioNovo] })}>Adicionar horário</button>
        {!form.id && <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={form.ativa} onChange={(e) => setForm({ ...form, ativa: e.target.checked })} /> Rotina ativa</label>}
        <div className="flex flex-wrap gap-2">
          <button className={botao} type="submit">Salvar rotina</button>
          {form.id && <button type="button" className={secundario} onClick={() => setForm(vazio)}>Cancelar edição</button>}
        </div>
      </fieldset>
    </form>}
    {!carregando && !rotinas.length && <p>Nenhuma rotina cadastrada.</p>}
    {rotinas.map((item) => {
      const feedback = testes[item.id];
      const resposta = feedback?.resposta;
      return <article key={item.id} className={painel}>
      <h2 className="break-words font-semibold">{item.nome}</h2>
      <p className="break-words text-sm">{habilidades.find((h) => h.id === item.habilidadeId)?.nome} · {item.arquivada ? "Arquivada" : item.ativa ? "Ativa" : "Pausada"}</p>
      <p className="text-sm text-slate-600">Motor {item.motor ?? "V1"}{item.motor === "V2" ? " · Execução por etapas com retomada" : " · Execução por prompt"}</p>
      {item.motor === "V2" && <p className="text-sm text-slate-600">Fluxo: {nomesFluxos[item.fluxo ?? "HABILIDADE_ETAPAS"]}</p>}
      <ul className="flex flex-wrap gap-2 text-sm">{item.horarios.map((horario) => <li key={`${"diaMes" in horario ? `mes-${horario.diaMes}` : `semana-${horario.dia}`}-${horario.hora}`}>{"diaMes" in horario ? `Todo mês, dia ${horario.diaMes}` : dias[horario.dia]} às {horario.hora}</li>)}</ul>
      <div className="flex flex-wrap gap-2"><Link className={`${secundario} inline-flex items-center`} href={`/automatizacao/historico?rotinaId=${encodeURIComponent(item.id)}`} aria-label={`Histórico da rotina ${item.nome}`}>Histórico</Link></div>
      {usuario?.podeIntervirAutomatizacao && !item.arquivada && <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={secundario} disabled={salvando} aria-busy={feedback?.carregando} onClick={() => void testar(item.id)}>Testar rotina</button>
          <span className="text-sm">Executa a habilidade real agora, mesmo com a rotina pausada. Pode realizar ações externas e enviar WhatsApp.</span>
        </div>
        {feedback && <div className="min-w-0 space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
          {feedback.carregando && <p role="status">Solicitando execução…</p>}
          {feedback.erro && <p role="alert" className="break-words text-red-700">{feedback.erro}</p>}
          {feedback.conflito && <div className="space-y-3">
            <p>Execução anterior: motor {feedback.conflito.execucaoAnterior.motor}{feedback.conflito.execucaoAnterior.fluxo ? ` · ${nomesFluxos[feedback.conflito.execucaoAnterior.fluxo]}` : " · Execução por prompt"}.</p>
            <p className="break-all">Execução a preservar: {feedback.conflito.execucaoAnterior.id}</p>
            <p>Configuração atual: motor {feedback.conflito.configuracaoAtual.motor}{feedback.conflito.configuracaoAtual.motor === "V2" ? ` · ${nomesFluxos[feedback.conflito.configuracaoAtual.fluxo ?? "HABILIDADE_ETAPAS"]}` : " · Execução por prompt"}.</p>
            <p className="break-words">Habilidade da nova execução: {habilidades.find(habilidade => habilidade.id === feedback.conflito?.configuracaoAtual.habilidadeId)?.nome ?? `ID ${feedback.conflito.configuracaoAtual.habilidadeId}`}.</p>
            <p id={`nova-configuracao-${item.id}`}>Confira a habilidade e o fluxo antes de continuar. A execução anterior será preservada no Histórico como substituída. A nova execução começa pela preparação, sem reutilizar o checkpoint anterior.</p>
            {usuario?.podeGerenciarRotinas && <button type="button" className={secundario} disabled={salvando} onClick={() => editarRotina(item)}>Editar configuração</button>}
            {!["PENDENTE", "AGUARDANDO_RETRY", "FALHA_FINAL", "BLOQUEADA"].includes(feedback.conflito.execucaoAnterior.status)
              ? <p>Confira e encerre as chamadas da execução anterior pelo Histórico antes de iniciar outra configuração.</p> : <>
            <label className="flex min-h-11 items-center gap-2"><input type="checkbox" disabled={salvando} checked={feedback.confirmarEncerramento ?? false}
              onChange={evento => confirmarTeste(item.id, "confirmarEncerramento", evento.target.checked)} />Conferi que as chamadas da execução anterior estão encerradas.</label>
            <label className="flex min-h-11 items-center gap-2"><input type="checkbox" disabled={salvando} checked={feedback.confirmarEstadoRemoto ?? false}
              onChange={evento => confirmarTeste(item.id, "confirmarEstadoRemoto", evento.target.checked)} />Conferi o resultado anterior no marketplace para evitar repetir ações.</label>
            <button type="button" className={botao} aria-describedby={`nova-configuracao-${item.id}`}
              disabled={salvando || !feedback.confirmarEncerramento || !feedback.confirmarEstadoRemoto}
              onClick={() => void testar(item.id, true)}>Iniciar nova execução com a configuração atual</button>
            </>}
          </div>}
          {resposta && <div role="status" className="space-y-1">
            <p>{resposta.situacao === "EM_EXECUCAO" ? "Esta execução já está em andamento."
              : resposta.situacao === "EXISTENTE" ? "A nova execução já foi registrada. Acompanhe o estado no Histórico."
              : resposta.situacao === "REENFILEIRADA" ? "Execução reenfileirada para agora, preservando a versão original da habilidade."
                : "Execução na fila para agora. O worker do motor informado iniciará assim que estiver disponível."}</p>
            <p>Motor da execução: {resposta.motor}{resposta.fluxo ? ` · ${nomesFluxos[resposta.fluxo]}` : ""}</p>
            <p className="break-all">Execução: {resposta.id}</p>
          </div>}
          {!feedback.carregando && <Link className={`${secundario} inline-flex items-center`} href={`/automatizacao/historico?rotinaId=${encodeURIComponent(item.id)}`}>Ver execução no Histórico</Link>}
        </div>}
      </div>}
      {usuario?.podeGerenciarRotinas && !item.arquivada && <div className="flex flex-wrap gap-2">
        <button className={secundario} disabled={salvando} onClick={() => editarRotina(item)}>Editar</button>
        <button className={secundario} disabled={salvando} onClick={() => void alterar("PATCH", item, !item.ativa)}>{item.ativa ? "Pausar" : "Ativar"}</button>
        <p className="text-xs text-slate-500">Pausar impede novos agendamentos. Para interromper um trabalho existente, use Cancelar execução no Histórico.</p>
        <button className={secundario} disabled={salvando} onClick={() => { if (window.confirm(`Arquivar ${item.nome}?`)) void alterar("DELETE", item); }}>Arquivar</button>
      </div>}
    </article>; })}
  </div>;
}

function ModoNavegador() {
  const api = useAutomatizacaoApi();
  const { usuario } = useAuth();
  const [recurso, setRecurso] = useState<RecursoBrowser | null>(null);
  const [modo, setModo] = useState<Motor>("V1");
  const [confirmado, setConfirmado] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState("");
  const consultaAtual = useRef(0);
  const carregar = useCallback(async () => {
    const consulta = ++consultaAtual.current;
    setCarregando(true);
    setErro("");
    try {
      const atual = await api<RecursoBrowser>("recurso-browser");
      if (consulta !== consultaAtual.current) return;
      setRecurso(atual);
      setModo(atual.modo);
      setConfirmado(false);
    } catch (error) { if (consulta === consultaAtual.current) setErro((error as Error).message); }
    finally { if (consulta === consultaAtual.current) setCarregando(false); }
  }, [api]);
  useEffect(() => { void carregar(); }, [carregar]);

  async function salvar() {
    if (!recurso || !confirmado || recurso.estado === "OCUPADO") return;
    setSalvando(true);
    setErro("");
    setSucesso("");
    try {
      await api("recurso-browser", "PATCH", { modo, revisao: recurso.revisao, confirmarSemChamadaAtiva: true });
      await carregar();
      setSucesso("Modo do navegador atualizado. As execuções mantêm seus motores originais.");
    } catch (error) { setErro((error as Error).message); setConfirmado(false); }
    finally { setSalvando(false); }
  }

  return <section className={painel} aria-labelledby="modo-navegador-titulo" aria-busy={carregando || salvando}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><h2 id="modo-navegador-titulo" className="font-semibold">Modo do navegador da VM</h2>
        <p className="mt-1 text-sm text-slate-600">Um único motor pode usar o navegador compartilhado por vez.</p></div>
      <button type="button" className={secundario} disabled={carregando || salvando} onClick={() => void carregar()}>Atualizar navegador</button>
    </div>
    <Feedback {...{ carregando, erro, sucesso }} />
    {recurso && <>
      <p className="text-sm">Modo atual: <strong>{recurso.modo}</strong> · {recurso.estado === "LIVRE" ? "Disponível" : recurso.estado === "OCUPADO" ? "Em uso" : "Em quarentena"}</p>
      {recurso.motivo && <p className="break-words text-sm text-slate-600">{recurso.motivo}</p>}
      {recurso.estado !== "LIVRE" && <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-800">{recurso.estado === "OCUPADO"
        ? "Há uma chamada ou execução registrada em andamento. Aguarde e atualize o estado antes de trocar o modo."
        : "O navegador está bloqueado após uma execução incerta. Confira na VM se a chamada terminou antes de confirmar a liberação. Timeout não comprova que o navegador parou."}</p>}
      {usuario?.podeIntervirAutomatizacao && <fieldset className="min-w-0 space-y-3" disabled={carregando || salvando || recurso.estado === "OCUPADO"}>
        <label className="block text-sm">Motor autorizado no navegador<select className="input mt-1 min-h-11 w-full" value={modo} onChange={(e) => { setModo(e.target.value === "V2" ? "V2" : "V1"); setConfirmado(false); setSucesso(""); }}>
          <option value="V1">V1 · Rotinas atuais</option><option value="V2">V2 · Execução por etapas</option>
        </select></label>
        <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-sm"><input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} />
          <span>Conferi na VM que não há chamada de navegador em andamento e confirmo o modo selecionado.</span></label>
        <button type="button" className={secundario} disabled={!confirmado || (modo === recurso.modo && recurso.estado === "LIVRE")} onClick={() => void salvar()}>{salvando ? "Salvando modo…" : recurso.estado === "QUARENTENA" ? "Confirmar modo e liberar navegador" : "Salvar modo do navegador"}</button>
      </fieldset>}
    </>}
  </section>;
}
