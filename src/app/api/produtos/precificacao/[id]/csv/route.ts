import { z } from 'zod';
import { escopoPrecos,erroPrecos,repositorioPrecos } from '@/lib/precificacao/api';
import { ErroPrecos, jobAtivo } from '@/lib/precificacao/contrato';
import { CABECALHO_PRECOS,itemPrecosSchema,linhaPrecos } from '@/lib/precificacao/resultado';
export const dynamic='force-dynamic';
export const maxDuration=300;
export async function GET(request:Request,context:{params:Promise<{id:string}>}) {
  try {
    const s=await escopoPrecos(request),{id}=await context.params;
    if(!z.uuid().safeParse(id).success)throw new ErroPrecos('Identificador inválido.');
    const job=await repositorioPrecos.obter(s,id);
    if(jobAtivo(job.status))throw new ErroPrecos('Aguarde o término do cálculo.',409);
    let cursor:string|undefined,first=true,ended=false;
    const encoder=new TextEncoder();
    const stream=new ReadableStream<Uint8Array>({async pull(controller){
      try{
        if(first){controller.enqueue(encoder.encode(CABECALHO_PRECOS));first=false;return;}
        if(ended){controller.close();return;}
        const pagina=await repositorioPrecos.pagina(s,id,cursor);
        controller.enqueue(encoder.encode(pagina.itens.map(i=>linhaPrecos(itemPrecosSchema.parse(i))).join('')));
        cursor=pagina.cursor??undefined;ended=!pagina.cursor;
      }catch(error){controller.error(error);}
    }});
    return new Response(stream,{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="precos-${id}.csv"`,'Cache-Control':'private, no-store'}});
  }catch(error){return erroPrecos(error);}
}
