import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { criarPrecosSchema, ErroPrecos } from '@/lib/precificacao/contrato';
import { filtroSelecao } from '@/lib/precificacao/filtros';
import { resultadoPrecosSchema } from '@/lib/precificacao/resultado';
import { calcularSku } from '@/lib/precificacao/calculo';

export const VERSAO_PRECOS = '2026-12-02.v1';
export type EscopoPrecos = { id: string; aplicativoId: string };
const active = ['PENDENTE','PROCESSANDO'];
const summary = { id:true, status:true, total:true, processados:true, pendencias:true, erro:true, createdAt:true, finalizadoEm:true } as const;
export function criarRepositorioPrecos(db: PrismaClient) {
  async function autorizado(s: EscopoPrecos) {
    return Boolean(await db.usuario.findFirst({ where:{id:s.id, aplicativoId:s.aplicativoId, ativo:true, OR:[{podeVisualizarEstoque:true},{podeEditarEstoque:true}]}, select:{id:true} }));
  }
  async function exigir(s: EscopoPrecos) { if (!await autorizado(s)) throw new ErroPrecos('Sem permissão para calcular preços.',403); }
  async function obter(s: EscopoPrecos, id: string) {
    await exigir(s);
    const job = await db.precificacaoJob.findFirst({where:{id,aplicativoId:s.aplicativoId,solicitadoPor:s.id},select:summary});
    if (!job) throw new ErroPrecos('Cálculo não encontrado ou expirado.',404);
    return job;
  }
  return {
    obter,
    async listar(s: EscopoPrecos) { await exigir(s); return db.precificacaoJob.findMany({where:{aplicativoId:s.aplicativoId,solicitadoPor:s.id},select:summary,orderBy:{createdAt:'desc'},take:10}); },
    async criar(s: EscopoPrecos, raw: unknown) {
      await exigir(s);
      const parsed = criarPrecosSchema.safeParse(raw);
      if (!parsed.success) throw new ErroPrecos(parsed.error.issues[0]?.message ?? 'Parâmetros inválidos.');
      const entrada = parsed.data;
      if (entrada.selecao.modo === 'ids') entrada.selecao.ids = [...new Set(entrada.selecao.ids)].sort();
      return db.$transaction(async tx => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'precos:'+s.aplicativoId+':'+s.id},0))::text`;
        const previous = await tx.precificacaoJob.findUnique({where:{aplicativoId_solicitadoPor_chave:{aplicativoId:s.aplicativoId,solicitadoPor:s.id,chave:entrada.chave}},select:{id:true,entrada:true}});
        if (previous) {
          if (!isDeepStrictEqual(previous.entrada, JSON.parse(JSON.stringify(entrada)))) throw new ErroPrecos('Chave já utilizada com outros parâmetros.',409);
          return previous.id;
        }
        if (await tx.precificacaoJob.count({where:{aplicativoId:s.aplicativoId,solicitadoPor:s.id,status:{in:active}}})) throw new ErroPrecos('Já existe um cálculo em andamento.',409);
        const id = randomUUID();
        await tx.precificacaoJob.create({data:{id,aplicativoId:s.aplicativoId,solicitadoPor:s.id,chave:entrada.chave,entrada:entrada as Prisma.InputJsonValue,versao:VERSAO_PRECOS}});
        const where = filtroSelecao(s.aplicativoId,entrada.selecao);
        const total = await tx.$executeRaw`INSERT INTO precificacao_itens(job_id,produto_id,sku,id_olist) SELECT ${id}::uuid,p.id,p.sku,p.id_cadastro_olist FROM produtos p WHERE ${where}`;
        if (!total) throw new ErroPrecos('Nenhum produto selecionado.');
        if (entrada.selecao.modo === 'ids' && total !== entrada.selecao.ids.length) throw new ErroPrecos('Seleção contém produtos indisponíveis.',403);
        await tx.precificacaoJob.update({where:{id},data:{total}});
        return id;
      },{timeout:20_000});
    },
    async pagina(s: EscopoPrecos,id:string,cursor?:string) {
      const job = await obter(s,id);
      const rows = await db.precificacaoItem.findMany({where:{jobId:id,...(cursor?{produtoId:{gt:cursor}}:{})},orderBy:{produtoId:'asc'},take:101,select:{produtoId:true,sku:true,idOlist:true,resultado:true,motivo:true}});
      return {job,itens:rows.slice(0,100),cursor:rows.length>100?rows[99].produtoId:null};
    },
    async rodada() {
      // Limpeza limitada, nunca remove execuções ativas.
      await db.$executeRaw`DELETE FROM precificacao_jobs WHERE id IN (SELECT id FROM precificacao_jobs WHERE finalizado_em < now()-interval '7 days' LIMIT 20)`;
      await db.$executeRaw`UPDATE precificacao_jobs SET status='FALHOU',erro='Tentativas esgotadas.',finalizado_em=now(),reserva_id=NULL,reserva_ate=NULL WHERE status IN ('PENDENTE','PROCESSANDO') AND tentativas>=5 AND (reserva_ate IS NULL OR reserva_ate<now())`;
      await db.$executeRaw`UPDATE precificacao_jobs SET status='FALHOU',erro='A regra de preços mudou. Inicie um novo cálculo.',finalizado_em=now() WHERE versao<>${VERSAO_PRECOS} AND status IN ('PENDENTE','PROCESSANDO') AND (reserva_ate IS NULL OR reserva_ate<now())`;
      const token = randomUUID();
      const rows = await db.$queryRaw<{id:string}[]>`WITH candidato AS (
        SELECT id FROM precificacao_jobs WHERE versao=${VERSAO_PRECOS} AND tentativas<5 AND
        ((status='PENDENTE' AND proxima_tentativa_em<=now()) OR (status='PROCESSANDO' AND reserva_ate<now()))
        ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
      ) UPDATE precificacao_jobs j SET status='PROCESSANDO',reserva_id=${token}::uuid,reserva_ate=now()+interval '60 seconds',tentativas=tentativas+1 FROM candidato c WHERE j.id=c.id RETURNING j.id`;
      if (!rows[0]) return false;
      const id=rows[0].id;
      try {
        const job=await db.precificacaoJob.findUniqueOrThrow({where:{id},select:{entrada:true,aplicativoId:true,solicitadoPor:true}});
        if (!await autorizado({id:job.solicitadoPor,aplicativoId:job.aplicativoId})) throw new ErroPrecos('Permissão revogada.',403);
        const entrada=criarPrecosSchema.parse(job.entrada);
        const itens=await db.precificacaoItem.findMany({where:{jobId:id,resultado:{equals:Prisma.DbNull},motivo:null},take:100,orderBy:{produtoId:'asc'},select:{produtoId:true,sku:true}});
        const produtos=await db.produto.findMany({where:{aplicativoId:job.aplicativoId,id:{in:itens.map(i=>i.produtoId)}},select:{id:true,produtoFornecedorOlist:{select:{quantidadeUsada:true,produtoFornecedor:{select:{precoUnitarioMetro:true,aplicativoId:true}}}}}});
        const componentes=await db.componenteKitEstoque.findMany({where:{aplicativoId:job.aplicativoId,kitSku:{in:itens.map(i=>i.sku)}},select:{kitSku:true,quantidade:true}});
        const byId=new Map(produtos.map(p=>[p.id,p]));
        const bySku=new Map<string,number[]>(); for (const c of componentes) bySku.set(c.kitSku,[...(bySku.get(c.kitSku)??[]),c.quantidade]);
        const results=itens.map(i=>{
          try {
            const produto=byId.get(i.produtoId);
            if (!produto) throw new Error('Produto removido ou indisponível.');
            const r=produto.produtoFornecedorOlist;
            const valid=r?.produtoFornecedor.aplicativoId===job.aplicativoId;
            const resultado=calcularSku(i.sku,valid?Number(r.produtoFornecedor.precoUnitarioMetro):null,valid?Number(r.quantidadeUsada):null,bySku.get(i.sku)??[],entrada.parametros);
            return { ...i,resultado:resultadoPrecosSchema.parse(resultado),motivo:resultado.motivo||null };
          } catch(error) { return {...i,resultado:null,motivo:error instanceof Error?error.message:'Dados inválidos.'}; }
        });
        await db.$transaction(async tx=>{
          const lock=await tx.$queryRaw<{id:string}[]>`SELECT id FROM precificacao_jobs WHERE id=${id}::uuid AND reserva_id=${token}::uuid AND reserva_ate>now() AND status='PROCESSANDO' FOR UPDATE`;
          if (!lock.length) return;
          // Um UPDATE por lote, sem viagem de banco por SKU.
          if (results.length) await tx.$executeRaw`UPDATE precificacao_itens i SET resultado=v.resultado,motivo=v.motivo FROM (VALUES ${Prisma.join(results.map(r=>Prisma.sql`(${r.produtoId}::uuid,${r.resultado?JSON.stringify(r.resultado):null}::jsonb,${r.motivo}::text)`))}) AS v(produto_id,resultado,motivo) WHERE i.job_id=${id}::uuid AND i.produto_id=v.produto_id`;
          const pendencias=results.filter(r=>r.motivo).length;
          const atual=await tx.precificacaoJob.update({where:{id},data:{processados:{increment:results.length},pendencias:{increment:pendencias},tentativas:0,erro:null,reservaId:null,reservaAte:null,status:'PENDENTE',proximaTentativaEm:new Date()}});
          if(atual.processados>=atual.total) await tx.precificacaoJob.update({where:{id},data:{status:atual.pendencias?'COM_PENDENCIAS':'CONCLUIDO',finalizadoEm:new Date()}});
        },{timeout:20_000});
      } catch(error) {
        await db.precificacaoJob.updateMany({where:{id,reservaId:token,status:'PROCESSANDO'},data:{status:error instanceof ErroPrecos?'FALHOU':'PENDENTE',erro:error instanceof ErroPrecos?error.message:'Falha temporária; nova tentativa programada.',reservaId:null,reservaAte:null,proximaTentativaEm:new Date(Date.now()+30_000),...(error instanceof ErroPrecos?{finalizadoEm:new Date()}:{})}});
      }
      return true;
    },
  };
}
