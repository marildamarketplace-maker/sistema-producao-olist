import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const credenciais = z.array(z.object({
  id: z.string().min(1).max(80), aplicativoId: z.guid(),
  tokenSha256: z.string().regex(/^[a-f0-9]{64}$/),
  motores: z.array(z.enum(["V1", "V2"])).min(1).default(["V1"]),
}));

export function autenticarWorker(request: Request, motor: "V1" | "V2") {
  const token = request.headers.get("authorization");
  if (!token?.startsWith("Bearer ") || token.length > 300) return null;
  const hash = createHash("sha256").update(token.slice(7)).digest();
  return credenciais.parse(JSON.parse(process.env.AUTOMATIZACAO_WORKERS ?? "[]"))
    // A credencial existente de rotinas V1 também autentica seu consumidor V2.
    // Credenciais exclusivas V2 continuam sem acesso ao endpoint legado.
    .find(({ tokenSha256, motores }) => (motores.includes(motor) || motor === "V2" && motores.includes("V1")) && timingSafeEqual(hash, Buffer.from(tokenSha256, "hex"))) ?? null;
}
