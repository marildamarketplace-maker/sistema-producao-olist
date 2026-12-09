import { z } from "zod";
import { autenticarWorker } from "@/lib/automatizacao/autenticar-worker";
import { operarFilaV2 } from "@/lib/automatizacao/fila-v2";
import { operacaoConsumidorV2Schema } from "@/lib/automatizacao/protocolo-fluxos-v2";
import { ConflitoAutomatizacao } from "@/lib/automatizacao/recurso-browser";
import { lerCorpoLimitado } from "@/lib/ler-corpo-limitado";

export async function POST(request: Request) {
  try {
    const escopo = autenticarWorker(request, "V2");
    if (!escopo) return new Response(null, { status: 401 });
    const corpo = await lerCorpoLimitado(request, 300_000);
    if (corpo === null) return new Response(null, { status: 413 });
    const op = operacaoConsumidorV2Schema.safeParse(JSON.parse(corpo));
    if (!op.success) return new Response(null, { status: 400 });
    const resultado = await operarFilaV2(escopo, op.data);
    return resultado ? Response.json(resultado) : new Response(null, { status: 409 });
  } catch (error) {
    if (error instanceof ConflitoAutomatizacao) return Response.json({ error: error.message }, { status: 409 });
    return new Response(null, { status: error instanceof SyntaxError || error instanceof z.ZodError ? 400 : 500 });
  }
}
