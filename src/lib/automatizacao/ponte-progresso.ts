import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";

/** Canal local exclusivo da fase; não expõe credenciais do ERP ao subprocesso MCP. */
export async function abrirPonteProgresso(registrar: (entrada: unknown) => Promise<{ ok: true }>, limiteBytes: 16_384 | 131_072 = 16_384) {
  const token = randomBytes(32).toString("hex");
  const servidor = createServer(async (req, res) => {
    const recebido = Buffer.from(req.headers.authorization ?? "");
    const esperado = Buffer.from(`Bearer ${token}`);
    if (req.method !== "POST" || req.url !== "/resultado" || recebido.length !== esperado.length || !timingSafeEqual(recebido, esperado)) {
      res.writeHead(403).end(); return;
    }
    try {
      let bytes = 0; const partes: Buffer[] = [];
      for await (const parte of req) {
        const buffer = Buffer.from(parte); bytes += buffer.length;
        if (bytes > limiteBytes) throw new Error("LIMITE");
        partes.push(buffer);
      }
      const resultado = await registrar(JSON.parse(Buffer.concat(partes).toString("utf8")));
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(resultado));
    } catch { res.writeHead(409, { "Content-Type": "application/json" }).end('{"ok":false}'); }
  });
  servidor.requestTimeout = 20_000;
  await new Promise<void>((resolve, reject) => {
    servidor.once("error", reject); servidor.listen(0, "127.0.0.1", resolve);
  });
  const endereco = servidor.address();
  if (!endereco || typeof endereco === "string") throw new Error("PONTE_INDISPONIVEL");
  return { endpoint: `http://127.0.0.1:${endereco.port}/resultado`, token,
    fechar: () => new Promise<void>(resolve => { servidor.close(() => resolve()); servidor.closeAllConnections(); }) };
}
