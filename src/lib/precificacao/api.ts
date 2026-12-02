import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getUsuarioAutenticado } from '@/lib/usuario-autenticado';
import { ErroPrecos } from './contrato';
import { criarRepositorioPrecos } from '@/repositories/precificacao-repository';
export const repositorioPrecos = criarRepositorioPrecos(prisma);
export async function escopoPrecos(request: Request) {
  let auth;
  try { auth=await getUsuarioAutenticado(request); } catch { throw new ErroPrecos('Não autenticado.',401); }
  if (!auth.aplicativoId) throw new ErroPrecos('Aplicativo não configurado.',403);
  return {id:auth.id,aplicativoId:auth.aplicativoId};
}
export function erroPrecos(error: unknown) {
  return NextResponse.json({error:error instanceof ErroPrecos?error.message:'Não foi possível acessar o cálculo. Tente novamente.'},{status:error instanceof ErroPrecos?error.status:500,headers:{'Cache-Control':'private, no-store'}});
}
export async function corpoLimitado(request:Request) {
  const reader=request.body?.getReader(); if(!reader) throw new ErroPrecos('Informe os parâmetros.');
  let text='',bytes=0;const decoder=new TextDecoder();
  try { while(true) {const {done,value}=await reader.read();if(done) break;bytes+=value.byteLength;if(bytes>1_000_000) {await reader.cancel();throw new ErroPrecos('Solicitação muito grande.',413);}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();return JSON.parse(text) as unknown; }
  catch(error){if(error instanceof ErroPrecos) throw error;throw new ErroPrecos('JSON inválido.');}finally{reader.releaseLock();}
}
