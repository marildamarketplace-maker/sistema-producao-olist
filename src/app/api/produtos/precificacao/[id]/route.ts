import { NextResponse } from 'next/server';
import { z } from 'zod';
import { escopoPrecos, erroPrecos, repositorioPrecos } from '@/lib/precificacao/api';
import { ErroPrecos } from '@/lib/precificacao/contrato';
export const dynamic='force-dynamic';
export async function GET(request:Request,context:{params:Promise<{id:string}>}) {
  try {
    const s=await escopoPrecos(request),{id}=await context.params;
    const params=new URL(request.url).searchParams,cursor=params.get('cursor')??undefined;
    if(!z.uuid().safeParse(id).success || (cursor&&!z.uuid().safeParse(cursor).success)) throw new ErroPrecos('Identificador inválido.');
    const dados=params.get('resultados')==='1'?await repositorioPrecos.pagina(s,id,cursor):{job:await repositorioPrecos.obter(s,id)};
    return NextResponse.json(dados,{headers:{'Cache-Control':'private, no-store'}});
  }catch(error){return erroPrecos(error);}
}
