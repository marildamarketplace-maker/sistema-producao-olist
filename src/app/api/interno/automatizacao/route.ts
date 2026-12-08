import { lerCorpoLimitado } from "@/lib/ler-corpo-limitado";
import { operacaoWorker, operarFila } from "@/lib/automatizacao/fila";
import { autenticarWorker } from "@/lib/automatizacao/autenticar-worker";

export async function POST(request: Request) {
  try {
    const escopo = autenticarWorker(request, "V1");
    if (!escopo) return new Response(null, { status: 401 });
    const corpo = await lerCorpoLimitado(request, 3_000_000);
    if (corpo === null) return new Response(null, { status: 413 });
    const operacao = operacaoWorker.safeParse(JSON.parse(corpo));
    if (!operacao.success) return new Response(null, { status: 400 });
    const resultado = await operarFila(escopo, operacao.data);
    return resultado ? Response.json(resultado) : new Response(null, { status: 409 });
  } catch (error) {
    return new Response(null, { status: error instanceof SyntaxError ? 400 : 500 });
  }
}
