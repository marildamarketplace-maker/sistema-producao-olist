import { Prisma } from '@prisma/client';
import type { EntradaPrecos, FiltrosPrecos } from './contrato';
// Mesmos filtros da listagem; valores sempre parametrizados, incluindo o padrão ILIKE.
export function filtroSelecao(app: string, selecao: EntradaPrecos['selecao']) {
  const clauses = [Prisma.sql`p.aplicativo_id = ${app}::uuid`];
  if (selecao.modo === 'ids') clauses.push(Prisma.sql`p.id IN (${Prisma.join([...new Set(selecao.ids)].map(id => Prisma.sql`${id}::uuid`))})`);
  else clauses.push(...filtroProdutos(selecao.filtros));
  return Prisma.join(clauses, ' AND ');
}
function filtroProdutos(f: FiltrosPrecos) {
  const a: Prisma.Sql[] = [];
  if (f.sku) a.push(Prisma.sql`p.sku ILIKE ${'%'+f.sku+'%'}`);
  if (f.status !== 'todos') a.push(Prisma.sql`p.ativo = ${f.status === 'ativos'}`);
  if (f.estoque === 'com-meta') a.push(Prisma.sql`p.meta_estoque IS NOT NULL`);
  if (f.estoque === 'sem-meta') a.push(Prisma.sql`p.meta_estoque IS NULL`);
  if (f.estoque === 'com-minimo') a.push(Prisma.sql`p.minimo_estoque IS NOT NULL`);
  if (f.estoque === 'sem-minimo') a.push(Prisma.sql`p.minimo_estoque IS NULL`);
  if (f.idOlist === 'com') a.push(Prisma.sql`p.id_cadastro_olist IS NOT NULL AND p.id_cadastro_olist <> ''`);
  if (f.idOlist === 'sem') a.push(Prisma.sql`(p.id_cadastro_olist IS NULL OR p.id_cadastro_olist = '')`);
  const exists = Prisma.sql`EXISTS (SELECT 1 FROM produto_olist_produto_fornecedor r WHERE r.produto_id=p.id)`;
  if (f.produtoFornecido === 'com') a.push(exists);
  if (f.produtoFornecido === 'sem') a.push(Prisma.sql`NOT ${exists}`);
  return a;
}
