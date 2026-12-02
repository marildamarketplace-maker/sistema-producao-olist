// Fixture sintética para revisão visual, sem autenticação ou banco reais.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PrecificacaoProdutos } from '../../src/components/precificacao-produtos';
const id='00000000-0000-4000-8000-000000000001';
const job={id,status:'COM_PENDENCIAS',total:2,processados:2,pendencias:1,erro:null,createdAt:new Date().toISOString(),finalizadoEm:new Date().toISOString()};
window.fetch=async(input,init)=>{
 const url=String(input);
 if(init?.method==='POST')return Response.json({id});
 if(url.includes('?resultados'))return Response.json({job,itens:[{produtoId:id,sku:'KIT6-LENCO-COM-NOME-LONGO-CONSCIENTIZACAO-MIX001',idOlist:'389998639',resultado:{custo:50.97,consumo:3,precoFornecedor:16.99,quantidade:6,origem:'cadastro',aviso:'',prices:{shopee:155.9,mercadoLivre:125.9,tiktokShop:105.9,dominioProprio:105.9}},motivo:null},{produtoId:'2',sku:'SEM-VINCULO',idOlist:null,resultado:null,motivo:'Produto sem vínculo de fornecedor válido.'}],cursor:null});
 return Response.json({jobs:[job]});
};
function App(){const [todos,setTodos]=useState(false);return <main className="min-h-screen bg-slate-100 p-4 sm:p-8"><h1 className="text-2xl font-semibold text-slate-900">Produtos</h1><button className="min-h-11 rounded-md border p-2" onClick={()=>document.documentElement.classList.toggle('dark')}>Alternar tema</button><PrecificacaoProdutos ids={[id]} todos={todos} filtros={{sku:'',status:'ativos',estoque:'todos',produtoFornecido:'todos',idOlist:'todos'}} total={3613} onTodos={()=>setTodos(true)} onLimpar={()=>setTodos(false)}/></main>;}
createRoot(document.getElementById('root')!).render(<App/>);
