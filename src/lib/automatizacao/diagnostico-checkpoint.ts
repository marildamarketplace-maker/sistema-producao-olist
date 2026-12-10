import type { ZodError } from "zod";
import { jsonSchemaRespostaEtapasV2 } from "./etapas-v2";

function registro(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Nomes vêm apenas do schema controlado pelo servidor, nunca das chaves da resposta.
const propriedades = new Set<string>();
function coletar(v: unknown) {
  if (Array.isArray(v)) { v.forEach(coletar); return; }
  if (!registro(v)) return;
  if (registro(v.properties)) Object.keys(v.properties).forEach(k => propriedades.add(k));
  Object.values(v).forEach(coletar);
}
coletar(jsonSchemaRespostaEtapasV2());
const codigos = ["invalid_type", "too_big", "too_small", "invalid_format", "invalid_value", "unrecognized_keys", "invalid_union", "custom"] as const;

export function diagnosticarCheckpoint(erro: ZodError) {
  const saida: { caminho: string; codigo: typeof codigos[number] | "outro" }[] = [];
  function visitar(issues: unknown, prefixo: unknown[] = [], profundidade = 0) {
    if (!Array.isArray(issues) || profundidade > 8) return;
    for (const issue of issues.slice(0, 10)) {
      if (!registro(issue) || saida.length >= 10) break;
      const path = Array.isArray(issue.path) ? issue.path : [];
      const completo = prefixo.length && path[0] !== prefixo[0] ? [...prefixo, ...path] : path;
      if (issue.code === "invalid_union" && Array.isArray(issue.errors)) {
        for (const ramo of issue.errors.slice(0, 4)) visitar(ramo, completo, profundidade + 1);
        if (saida.length) continue;
      }
      const caminho = completo.slice(0, 16).map(p => typeof p === "number" && Number.isInteger(p) && p >= 0 && p <= 999
        ? `[${p}]` : typeof p === "string" && propriedades.has(p) ? p : "*").join(".").slice(0, 240) || "resposta";
      const codigo = codigos.find(c => c === issue.code) ?? "outro";
      if (!saida.some(s => s.caminho === caminho && s.codigo === codigo)) saida.push({ caminho, codigo });
    }
  }
  visitar(erro.issues);
  return saida;
}
