'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useAuth } from '@/components/auth-provider';
import { parametrosIniciais,parametrosSchema,jobAtivo,type EntradaPrecos,type FiltrosPrecos,type ParametrosPrecos } from '@/lib/precificacao/contrato';
import { paginaPrecosSchema,resumoPrecosSchema,type ItemPrecos,type ResumoPrecos } from '@/lib/precificacao/resultado';

class ErroHttpPrecos extends Error { constructor(message: string, public status: number) { super(message); } }
const btn='min-h-11 rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-slate-500';
const money=(n:number|undefined)=>n===undefined?'—':n.toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const channels=[['shopee','Shopee'],['mercadoLivre','Mercado Livre Premium'],['tiktokShop','TikTok Shop']] as const;
const statuses:Record<string,string>={PENDENTE:'Na fila',PROCESSANDO:'Calculando',CONCLUIDO:'Concluído',COM_PENDENCIAS:'Concluído com pendências',FALHOU:'Falha técnica'};
export function PrecificacaoProdutos({ids,todos,filtros,total,onTodos,onLimpar}:{ids:string[];todos:boolean;filtros:FiltrosPrecos;total:number;onTodos:()=>void;onLimpar:()=>void}) {
  const {session,usuario}=useAuth();
  const [open,setOpen]=useState(false),[form,setForm]=useState<ParametrosPrecos>(parametrosIniciais);
  const [job,setJob]=useState<ResumoPrecos|null>(null),[itens,setItens]=useState<ItemPrecos[]>([]);
  const [cursor,setCursor]=useState<string|null>(null),[history,setHistory]=useState<Array<string|undefined>>([undefined]);
  const [erro,setErro]=useState(''),[busy,setBusy]=useState(false),[exporting,setExporting]=useState(false);
  const key=useRef<string|null>(null),pending=useRef<EntradaPrecos|null>(null);
  const storageKey=usuario?`precos:${usuario.aplicativo_id}:${usuario.id}`:null;
  const request=useCallback(async(path:string,init?:RequestInit)=>{
    const response=await fetch(path,{...init,headers:{'Content-Type':'application/json',Authorization:`Bearer ${session?.access_token??''}`,...init?.headers},cache:'no-store'});
    if(!response.ok){const body=await response.json().catch(()=>({error:'Falha na conexão.'}));throw new ErroHttpPrecos(typeof body.error==='string'?body.error:'Falha no cálculo.',response.status);}
    return response;
  },[session?.access_token]);
  const load=useCallback(async(id:string,pageCursor?:string)=>{
    const response=await request(`/api/produtos/precificacao/${id}?resultados=1${pageCursor?`&cursor=${pageCursor}`:''}`);
    const p=paginaPrecosSchema.parse(await response.json());setJob(p.job);setItens(p.itens);setCursor(p.cursor);
  },[request]);
  useEffect(()=>{
    if(!storageKey||!session)return;
    setJob(null); setItens([]);
    let cancelled=false;
    void request('/api/produtos/precificacao').then(r=>r.json()).then(raw=>{
      const list=z.object({jobs:z.array(resumoPrecosSchema)}).parse(raw).jobs;
      const saved=localStorage.getItem(storageKey);const latest=list.find(j=>j.id===saved)??list[0];
      if(!cancelled&&latest){setJob(latest);void load(latest.id).catch(e=>{if(!cancelled)setErro(e.message);});}
    }).catch(e=>{if(!cancelled)setErro(e.message);});
    return()=>{cancelled=true;};
  },[storageKey,session,load,request]);
  const jobId = job?.id;
  const jobStatus = job?.status;
  useEffect(()=>{
    if(!jobId || !jobStatus || !jobAtivo(jobStatus))return;
    let disposed=false,timer:ReturnType<typeof setTimeout>,delay=3000;
    async function poll(){
      if(disposed)return;
      if(document.hidden){timer=setTimeout(poll,10000);return;}
      try{
        const r=await request(`/api/produtos/precificacao/${jobId}`);const next=z.object({job:resumoPrecosSchema}).parse(await r.json()).job;
        if(disposed)return;setJob(next);delay=3000;
        if(!jobAtivo(next.status)){setHistory([undefined]);await load(next.id);return;}
      }catch(e){if(!disposed){setErro(e instanceof Error?e.message:'Falha ao acompanhar.');if(e instanceof ErroHttpPrecos && [401,403,404].includes(e.status)){setJob(null);setItens([]);return;}}delay=Math.min(delay*2,30000);}
      if(!disposed)timer=setTimeout(poll,delay);
    }
    timer=setTimeout(poll,3000);return()=>{disposed=true;clearTimeout(timer);};
  },[jobId,jobStatus,request,load]); // polling não reinicia a cada contador
  async function start(){
    setErro('');setBusy(true);
    try{
      const parsed=parametrosSchema.safeParse(form);if(!parsed.success)throw new Error(parsed.error.issues[0].message);
      const entrada:EntradaPrecos=pending.current??{chave:key.current??crypto.randomUUID(),parametros:parsed.data,selecao:todos?{modo:'filtro',filtros}:{modo:'ids',ids}};
      key.current=entrada.chave;pending.current=entrada;
      const r=await request('/api/produtos/precificacao',{method:'POST',body:JSON.stringify(entrada)});
      const {id}=z.object({id:z.uuid()}).parse(await r.json());
      if(storageKey)localStorage.setItem(storageKey,id);setHistory([undefined]);await load(id);setOpen(false);pending.current=null;key.current=null;
    }catch(e){setErro(e instanceof Error?e.message:'Não foi possível iniciar.');}finally{setBusy(false);}
  }
  async function page(next:boolean){if(!job)return;setBusy(true);try{const h=next?[...history,cursor??undefined]:history.slice(0,-1);await load(job.id,h.at(-1));setHistory(h);}catch(e){setErro(e instanceof Error?e.message:'Erro ao consultar.');}finally{setBusy(false);}}
  async function download(){if(!job)return;setExporting(true);setErro('');try{const r=await request(`/api/produtos/precificacao/${job.id}/csv`);const blob=await r.blob();const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`precos-${job.id}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){setErro(e instanceof Error?e.message:'Erro ao exportar.');}finally{setExporting(false);}}
  const count=todos?total:ids.length,active=Boolean(job&&jobAtivo(job.status));
  function global(field:keyof Omit<ParametrosPrecos,'channels'>,value:string){setForm(f=>({...f,[field]:Number(value.replace(',','.'))}));pending.current=null;key.current=null;}
  return <section className="my-4 min-w-0 space-y-4 rounded-lg border border-slate-200 bg-white p-5" aria-label="Preços recomendados">
    <h3 className="font-semibold text-slate-900">Preços recomendados</h3>
    <p className="text-sm text-slate-600">{count} {count===1?'produto selecionado':'produtos selecionados'}{todos?' em todas as páginas do filtro':''}. Simulação e CSV; os preços dos anúncios permanecem inalterados.</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={btn} onClick={onTodos} disabled={!total||busy}>Selecionar todos os {total} resultados</button>
      <button type="button" className={btn} onClick={onLimpar} disabled={!count||busy}>Limpar seleção</button>
      <button type="button" className={btn} disabled={!count||active||busy} onClick={()=>setOpen(v=>!v)} aria-expanded={open}>Calcular preços</button>
    </div>
    {open&&<div className="space-y-4 border-t border-slate-200 pt-4">
      <p className="text-sm text-slate-600">Revise os parâmetros para {count} {count===1?'produto':'produtos'}. Frete e gastos extras fixos são por venda/kit. Gastos extras por metro são multiplicados pelo consumo total do SKU, incluindo kits; nos kits será usada a regra atual com custo médio por peça.</p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {([['taxesPercentage','Imposto (%)'],['laborPercentage','Trabalho (%)'],['profitPercentage','Lucro (%)'],['extraCosts','Gastos extras (R$)'],['extraCostsPerMeter','Gastos extras por metro (R$/m)']] as const).map(([field,label])=><label key={field} className="text-sm text-slate-700">{label}<input className="input mt-1 min-h-11" type="number" min="0" step="0.01" value={Number.isNaN(form[field])?'':form[field]} onChange={e=>global(field,e.target.value)} disabled={busy}/></label>)}
      </div>
      {channels.map(([id,label])=><fieldset key={id} className="min-w-0 rounded-md border border-slate-200 p-4"><legend className="px-1 text-sm font-medium">{label}</legend><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {id==='mercadoLivre'&&<p className="text-sm text-slate-600 sm:col-span-2 lg:col-span-4">Frete grátis estimado: R$ 6 por metro consumido, com piso de R$ 5 e teto de R$ 15 por venda/kit, usando a metragem total do SKU.</p>}
        {([['shipping','Frete por venda/kit (R$)'],['advertisingPercentage','Anúncios (%)'],...(id==='tiktokShop'?[['affiliatePercentage','Afiliados (%)'],['shippingPercentage','Programa de envio (%)']]:[])] as Array<[keyof ParametrosPrecos['channels']['shopee'],string]>).filter(([field])=>id!=='mercadoLivre'||field!=='shipping').map(([field,name])=><label key={field} className="text-sm text-slate-700">{name}<input className="input mt-1 min-h-11" type="number" min="0" step="0.01" value={Number.isNaN(form.channels[id][field])?'':form.channels[id][field]} disabled={busy} onChange={e=>{const n=Number(e.target.value);setForm(f=>({...f,channels:{...f.channels,[id]:{...f.channels[id],[field]:n}}}));pending.current=null;key.current=null;}}/></label>)}
      </div></fieldset>)}
      <button type="button" className={btn+' bg-slate-900 text-white'} onClick={start} disabled={busy||active||!count}>{busy?'Registrando…':pending.current?'Tentar novamente a mesma solicitação':'Confirmar cálculo'}</button>
      <button type="button" className={btn+' ml-2'} onClick={()=>setOpen(false)} disabled={busy}>Fechar parâmetros</button>
    </div>}
    {erro&&<p role="alert" className="text-sm text-red-700">{erro}</p>}
    {job&&<div className="space-y-3 border-t border-slate-200 pt-4">
      <p role="status" className="text-sm text-slate-700">{statuses[job.status]??job.status}: {job.processados}/{job.total} processados · {job.pendencias} pendências. {active?'Você pode sair e voltar para acompanhar.':'Resultados disponíveis por sete dias.'}</p>
      {job.erro&&<p role="alert" className="text-sm text-amber-800">{job.erro}</p>}
      <progress className="h-3 w-full" aria-label="Progresso do cálculo" value={job.processados} max={job.total||1}/>
      <button type="button" className={btn} onClick={download} disabled={active||exporting}>{exporting?'Exportando…':'Exportar CSV do lote completo'}</button>
      {!active&&<><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{['SKU','Custo','Peças / origem','Shopee','Mercado Livre Premium','TikTok Shop','Site próprio','Situação'].map(h=><th key={h} className="whitespace-nowrap p-3">{h}</th>)}</tr></thead><tbody>{itens.map(i=><tr key={i.produtoId} className="border-t border-slate-200"><td className="p-3">{i.sku}<span className="block text-xs text-slate-500">{i.idOlist}</span></td><td className="whitespace-nowrap p-3">{money(i.resultado?.custo)}</td><td className="p-3">{i.resultado?`${i.resultado.quantidade} / ${i.resultado.origem}`:'—'}</td>{(['shopee','mercadoLivre','tiktokShop','dominioProprio'] as const).map(c=><td key={c} className="whitespace-nowrap p-3">{money(i.resultado?.prices[c])}</td>)}<td className="min-w-48 p-3">{i.motivo??(i.resultado?'Calculado':'Não processado')}{i.resultado?.aviso&&<span className="block text-amber-800">{i.resultado.aviso}</span>}</td></tr>)}</tbody></table></div><div className="flex flex-wrap gap-2"><button type="button" className={btn} disabled={history.length<=1||busy} onClick={()=>page(false)}>Anterior</button><button type="button" className={btn} disabled={!cursor||busy} onClick={()=>page(true)}>Próxima</button></div></>}
    </div>}
  </section>;
}
