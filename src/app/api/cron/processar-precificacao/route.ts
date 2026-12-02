import { NextResponse } from 'next/server';
export const dynamic='force-dynamic';
export const maxDuration=300;
export async function GET(request:Request) {
  const secret=process.env.CRON_SECRET?.trim();
  if(!secret||request.headers.get('authorization')!==`Bearer ${secret}`) return NextResponse.json({error:'Não autorizado.'},{status:401});
  try {
    const {repositorioPrecos}=await import('@/lib/precificacao/api');
    const prazo=Date.now()+240_000;let lotes=0;
    while(Date.now()<prazo && lotes<50 && await repositorioPrecos.rodada()) lotes++;
    return NextResponse.json({lotes});
  }catch{return NextResponse.json({error:'Falha no processamento de preços.'},{status:500});}
}
