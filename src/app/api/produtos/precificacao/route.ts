import { NextResponse } from 'next/server';
import { corpoLimitado, escopoPrecos, erroPrecos, repositorioPrecos } from '@/lib/precificacao/api';
export const dynamic='force-dynamic';
export async function GET(request:Request) {
  try{return NextResponse.json({jobs:await repositorioPrecos.listar(await escopoPrecos(request))},{headers:{'Cache-Control':'private, no-store'}});}catch(error){return erroPrecos(error);}
}
export async function POST(request:Request) {
  try{const s=await escopoPrecos(request);const id=await repositorioPrecos.criar(s,await corpoLimitado(request));return NextResponse.json({id,statusUrl:`/api/produtos/precificacao/${id}`},{status:202,headers:{'Cache-Control':'private, no-store'}});}catch(error){return erroPrecos(error);}
}
