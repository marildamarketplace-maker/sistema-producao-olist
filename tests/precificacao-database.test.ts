import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { criarPostgresMemoria } from './helpers/postgres-memoria';
import { criarRepositorioPrecos } from '../src/repositories/precificacao-repository';
import { parametrosIniciais } from '../src/lib/precificacao/contrato';
import { resultadoPrecosSchema } from '../src/lib/precificacao/resultado';

test('precificação: migration, RLS, seleção, consumidor e recuperação em PostgreSQL isolado',async t=>{
 const require=createRequire(import.meta.url),prismaRequire=createRequire(require.resolve('prisma/package.json')),dev=createRequire(prismaRequire.resolve('@prisma/dev'));
 const {PGLiteSocketServer}=dev('@electric-sql/pglite-socket') as {PGLiteSocketServer:new(options:{db:unknown;path:string})=>{start():Promise<void>;stop():Promise<void>;addEventListener(type:string,callback:(e:Event)=>void):void}};
 const memory=criarPostgresMemoria(),dir=await mkdtemp('/private/tmp/precos-');
 const server=new PGLiteSocketServer({db:memory,path:join(dir,'.s.PGSQL.5432')});
 await memory.exec(`SET TIME ZONE 'UTC';CREATE ROLE anon;CREATE ROLE authenticated;
 CREATE TABLE aplicativo(id uuid PRIMARY KEY);
 CREATE TABLE usuario(id uuid PRIMARY KEY,aplicativo_id uuid,ativo boolean,pode_visualizar_estoque boolean,pode_editar_estoque boolean);
 CREATE TABLE produtos(id uuid PRIMARY KEY,aplicativo_id uuid,sku text,id_cadastro_olist text,ativo boolean DEFAULT true,meta_estoque integer,minimo_estoque integer);
 CREATE TABLE produtos_fornecedor(id uuid PRIMARY KEY,aplicativo_id uuid,preco_unitario_metro numeric);
 CREATE TABLE produto_olist_produto_fornecedor(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),produto_id uuid UNIQUE,produto_fornecedor_id uuid,quantidade_usada numeric);
 CREATE TABLE componentes_kit_estoque(aplicativo_id uuid,kit_sku text,sku text,quantidade integer,PRIMARY KEY(aplicativo_id,kit_sku,sku));`);
 await memory.exec(await readFile(new URL('../prisma/migrations/20261202210000_precificacao_produtos/migration.sql',import.meta.url),'utf8'));
 await Promise.race([server.start(),new Promise<never>((_,reject)=>server.addEventListener('error',()=>reject(new Error('Socket local indisponível.'))))]);
 const db=new PrismaClient({adapter:new PrismaPg({host:dir,port:5432,user:'postgres',database:'postgres',max:1,options:'-c timezone=UTC'}),log:[{emit:'event',level:'query'}]});
 const queries:string[]=[];db.$on('query',event=>queries.push(event.query));
 t.after(async()=>{await db.$disconnect();await server.stop();await memory.close();await rm(dir,{recursive:true,force:true});});
 const app=crypto.randomUUID(),other=crypto.randomUUID(),user=crypto.randomUUID(),p=crypto.randomUUID(),missing=crypto.randomUUID(),foreign=crypto.randomUUID(),supplier=crypto.randomUUID();
 await db.$executeRaw`INSERT INTO aplicativo(id) VALUES (${app}::uuid),(${other}::uuid)`;
 await db.$executeRaw`INSERT INTO usuario VALUES (${user}::uuid,${app}::uuid,true,true,false)`;
 await db.$executeRaw`INSERT INTO produtos(id,aplicativo_id,sku,id_cadastro_olist) VALUES (${p}::uuid,${app}::uuid,'KIT6-A','123'),(${missing}::uuid,${app}::uuid,'B',null),(${foreign}::uuid,${other}::uuid,'FOREIGN',null)`;
 await db.$executeRaw`INSERT INTO produtos_fornecedor VALUES (${supplier}::uuid,${app}::uuid,16.99)`;
 await db.$executeRaw`INSERT INTO produto_olist_produto_fornecedor(produto_id,produto_fornecedor_id,quantidade_usada) VALUES (${p}::uuid,${supplier}::uuid,3)`;
 await db.$executeRaw`INSERT INTO componentes_kit_estoque VALUES (${app}::uuid,'KIT6-A','A',2),(${app}::uuid,'KIT6-A','C',4)`;
 const repo=criarRepositorioPrecos(db),scope={id:user,aplicativoId:app};
 const entrada=()=>({chave:crypto.randomUUID(),parametros:structuredClone(parametrosIniciais),selecao:{modo:'filtro' as const,filtros:{sku:'',status:'ativos' as const,estoque:'todos' as const,produtoFornecido:'todos' as const,idOlist:'todos' as const}}});
 await t.test('RLS e privilégios não expõem custos',async()=>{
  const rows=await memory.query<{relrowsecurity:boolean}>("SELECT relrowsecurity FROM pg_class WHERE relname IN ('precificacao_jobs','precificacao_itens')");assert.equal(rows.rows.length,2);assert.ok(rows.rows.every(r=>r.relrowsecurity));
  for(const role of ['anon','authenticated']){const r=await memory.query<{ok:boolean}>("SELECT has_table_privilege($1,'precificacao_jobs','SELECT,INSERT,UPDATE,DELETE') AS ok",[role]);assert.equal(r.rows[0].ok,false);}
 });
 let id='';
 await t.test('aceite idempotente, filtro isolado e uma execução ativa',async()=>{
  const e=entrada();const ids=await Promise.all([repo.criar(scope,e),repo.criar(scope,e)]);assert.equal(ids[0],ids[1]);id=ids[0];
  assert.equal((await repo.obter(scope,id)).total,2);
  await assert.rejects(repo.criar(scope,{...e,parametros:{...e.parametros,extraCosts:1}}),/Chave/);
  await assert.rejects(repo.criar(scope,entrada()),/andamento/);
  await assert.rejects(repo.obter({...scope,aplicativoId:other},id),/permissão/);
 });
 await t.test('consumidor calcula válidos, persiste pendências e não duplica',async()=>{
  assert.equal(await repo.rodada(),true);assert.equal(await repo.rodada(),false);
  const page=await repo.pagina(scope,id);assert.equal(page.job.status,'COM_PENDENCIAS');assert.equal(page.job.processados,2);assert.equal(page.job.pendencias,1);
  const valid=page.itens.find(i=>i.produtoId===p)!;const r=resultadoPrecosSchema.parse(valid.resultado);assert.equal(r.custo,50.97);assert.equal(r.quantidade,6);assert.equal(r.origem,'cadastro');assert.match(page.itens.find(i=>i.produtoId===missing)!.motivo!,/vínculo/);
  // Mudar custo não altera os resultados exportáveis.
  await db.$executeRaw`UPDATE produtos_fornecedor SET preco_unitario_metro=99`;
  assert.equal(resultadoPrecosSchema.parse((await repo.pagina(scope,id)).itens.find(i=>i.produtoId===p)!.resultado).custo,50.97);
 });
 await t.test('seleção explícita externa falha atomicamente',async()=>{
  await assert.rejects(repo.criar(scope,{...entrada(),selecao:{modo:'ids',ids:[p,foreign]}}),/indisponíveis/);
  assert.equal((await repo.listar(scope)).length,1);
 });
 await t.test('retoma reserva expirada e respeita esgotamento',async()=>{
  const next=await repo.criar(scope,entrada());
  await db.$executeRaw`UPDATE precificacao_jobs SET status='PROCESSANDO',reserva_id=${crypto.randomUUID()}::uuid,reserva_ate=now()-interval '1 minute',tentativas=1 WHERE id=${next}::uuid`;
  assert.equal(await repo.rodada(),true);assert.equal((await repo.obter(scope,next)).processados,2);
  const failed=await repo.criar(scope,entrada());await db.$executeRaw`UPDATE precificacao_jobs SET status='PROCESSANDO',reserva_ate=now()-interval '1 minute',tentativas=5 WHERE id=${failed}::uuid`;
  await repo.rodada();assert.equal((await repo.obter(scope,failed)).status,'FALHOU');
 });
 await t.test('processamento limitado e seleção fixada, com retomada por itens',async()=>{
  await db.$executeRaw`INSERT INTO produtos(id,aplicativo_id,sku) SELECT gen_random_uuid(),${app}::uuid,'BATCH-'||n FROM generate_series(1,101) n`;
  const next=await repo.criar(scope,entrada());
  await db.$executeRaw`INSERT INTO produtos(id,aplicativo_id,sku) VALUES(gen_random_uuid(),${app}::uuid,'NOVO-DEPOIS')`;
  assert.equal((await repo.obter(scope,next)).total,103);
  const before=queries.length;await repo.rodada();const count=queries.length-before;assert.ok(count<=24,`Consultas do lote: ${count}`);const partial=await repo.obter(scope,next);assert.equal(partial.processados,100);assert.equal(partial.status,'PENDENTE');
  await repo.rodada();assert.equal((await repo.obter(scope,next)).processados,103);
  const first=await repo.pagina(scope,next);console.log(JSON.stringify({cenario:'precificacao_sintetica',itensPorLote:100,consultasPorLote:count,bytesPagina:Buffer.byteLength(JSON.stringify(first))}));assert.equal(first.itens.length,100);assert.ok(first.cursor);
  const last=await repo.pagina(scope,next,first.cursor!);assert.equal(last.itens.length,3);assert.equal(last.cursor,null);
  assert.ok(![...first.itens,...last.itens].some(i=>i.sku==='NOVO-DEPOIS'));
 });
 await t.test('consumidor que perdeu a reserva não grava resultados ou contadores',async()=>{
  const next=await repo.criar(scope,{...entrada(),selecao:{modo:'ids',ids:[p]}});
  let trocada=false;
  const extended=db.$extends({query:{produto:{async findMany({args,query}){
    const rows=await query(args);
    if(!trocada){trocada=true;await db.$executeRaw`UPDATE precificacao_jobs SET reserva_id=${crypto.randomUUID()}::uuid,reserva_ate=now()+interval '1 minute' WHERE id=${next}::uuid`;}
    return rows;
  }}}});
  await criarRepositorioPrecos(extended as unknown as PrismaClient).rodada();
  assert.equal((await repo.obter(scope,next)).processados,0);
  assert.ok((await repo.pagina(scope,next)).itens.every(i=>i.resultado===null));
  await db.$executeRaw`UPDATE precificacao_jobs SET reserva_ate=now()-interval '1 second' WHERE id=${next}::uuid`;
  await repo.rodada();assert.equal((await repo.obter(scope,next)).processados,1);
 });
 await t.test('versão incompatível falha explicitamente e libera novo cálculo',async()=>{
  const next=await repo.criar(scope,entrada());await db.$executeRaw`UPDATE precificacao_jobs SET versao='antiga' WHERE id=${next}::uuid`;
  assert.equal(await repo.rodada(),false);const failed=await repo.obter(scope,next);assert.equal(failed.status,'FALHOU');assert.match(failed.erro!,/regra/);
 });
 await t.test('permissão revogada bloqueia consumidor e leitura',async()=>{
  const next=await repo.criar(scope,entrada());await db.$executeRaw`UPDATE usuario SET pode_visualizar_estoque=false WHERE id=${user}::uuid`;
  await repo.rodada();await assert.rejects(repo.pagina(scope,next),/permissão/);
  const row=await db.precificacaoJob.findUniqueOrThrow({where:{id:next},select:{status:true,processados:true}});assert.equal(row.status,'FALHOU');assert.equal(row.processados,0);
 });
});
