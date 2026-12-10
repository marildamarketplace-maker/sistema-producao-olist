import { createInterface } from "node:readline";
import { resultadoImpulsionamentoSchema, schemaResultadoImpulsionamento } from "../src/lib/automatizacao/resultado-impulsionamento";
import { resultadoOfertaSchema, schemaResultadoOferta } from "../src/lib/automatizacao/ofertas-anuncio-v2";

async function main() {
  const endpoint = process.env.ERP_PROGRESSO_ENDPOINT ?? "", token = process.env.ERP_PROGRESSO_TOKEN ?? "";
  const url = new URL(endpoint);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/resultado" || url.username || url.password || url.search || url.hash || !/^[a-f0-9]{64}$/.test(token)) throw new Error("CANAL_INVALIDO");
  const linhas = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const oferta = process.env.ERP_PROGRESSO_TIPO === "OFERTA";
  for await (const linha of linhas) {
    let id: string | number | null = null;
    try {
      if (Buffer.byteLength(linha) > (oferta ? 131_072 : 32_768)) throw new Error("LIMITE");
      const entrada: unknown = JSON.parse(linha);
      if (!entrada || typeof entrada !== "object" || !("method" in entrada)) throw new Error("RPC");
      if (!("id" in entrada)) continue;
      if (typeof entrada.id !== "string" && typeof entrada.id !== "number") throw new Error("ID");
      id = entrada.id;
      let result: unknown;
      if (entrada.method === "initialize") result = { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "progresso", version: "1.0.0" } };
      else if (entrada.method === "ping") result = {};
      else if (entrada.method === "tools/list") result = { tools: [{ name: "registrar_resultado", description: "Salva a observação da etapa autorizada. ok confirma persistência, não conclusão da rotina.", inputSchema: oferta ? schemaResultadoOferta() : schemaResultadoImpulsionamento() }] };
      else if (entrada.method === "tools/call" && "params" in entrada && entrada.params && typeof entrada.params === "object" && "name" in entrada.params && entrada.params.name === "registrar_resultado" && "arguments" in entrada.params) {
        const dado = oferta ? resultadoOfertaSchema.parse(entrada.params.arguments) : resultadoImpulsionamentoSchema.parse(entrada.params.arguments);
        const resposta = await fetch(endpoint, { method: "POST", headers: { authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(dado), signal: AbortSignal.timeout(20_000) });
        if (!resposta.ok) throw new Error("NAO_SALVO");
        result = { content: [{ type: "text", text: '{"ok":true}' }] };
      } else throw new Error("METODO");
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
    } catch { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: "Resultado não registrado; preserve o alvo e não repita a ação comercial." } }) + "\n"); }
  }
}
main().catch(() => { process.stderr.write("Canal de progresso indisponível.\n"); process.exitCode = 1; });
