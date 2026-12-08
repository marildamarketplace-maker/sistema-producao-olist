import { createHash } from "node:crypto";

const ferramentasBrowser = [
  "browser_navigate", "browser_navigate_back", "browser_snapshot", "browser_click",
  "browser_type", "browser_fill_form", "browser_press_key", "browser_select_option",
  "browser_wait_for", "browser_tabs", "browser_take_screenshot", "browser_handle_dialog",
  "browser_hover", "browser_drag", "browser_resize",
] as const;

export type EventoSeguroCodex = {
  tipo: "ferramenta_iniciada" | "ferramenta_concluida" | "ferramenta_falhou" | "turno_concluido" | "fluxo_invalido";
  ferramenta?: typeof ferramentasBrowser[number] | "desconhecida";
  // Identificador opaco: o valor emitido pelo provedor nunca sai do parser.
  itemId?: string;
  duracaoMs?: number;
};

function registro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

/** Projeta somente metadados permitidos; argumentos, resultados e texto são privados. */
export function criarObservadorSeguroCodex(
  informar: (evento: EventoSeguroCodex) => void,
  agora: () => number = () => performance.now(),
) {
  let pendente = "";
  let invalido = false;
  const iniciadas = new Map<string, number>();
  const invalidar = () => {
    if (invalido) return;
    invalido = true;
    informar({ tipo: "fluxo_invalido" });
  };
  const linha = (texto: string) => {
    if (!texto.trim()) return;
    let evento: unknown;
    try { evento = JSON.parse(texto); } catch { invalidar(); return; }
    if (!registro(evento) || typeof evento.type !== "string") { invalidar(); return; }
    if (evento.type === "turn.completed") { informar({ tipo: "turno_concluido" }); return; }
    if (!["item.started", "item.updated", "item.completed"].includes(evento.type)) return;
    const item = evento.item;
    if (!registro(item) || item.type !== "mcp_tool_call") return;
    if (typeof item.id !== "string" || !item.id || item.id.length > 256) { invalidar(); return; }
    const itemId = createHash("sha256").update(item.id).digest("hex");
    const ferramenta = item.server === "browser" && ferramentasBrowser.some(nome => nome === item.tool)
      ? ferramentasBrowser.find(nome => nome === item.tool)! : "desconhecida";
    if (evento.type === "item.started" || (evento.type === "item.updated" && item.status === "in_progress")) {
      if (iniciadas.has(itemId)) return;
      if (iniciadas.size >= 128) { invalidar(); return; }
      iniciadas.set(itemId, agora());
      informar({ tipo: "ferramenta_iniciada", itemId, ferramenta });
      return;
    }
    if (evento.type !== "item.completed") return;
    const inicio = iniciadas.get(itemId);
    if (inicio === undefined) invalidar();
    iniciadas.delete(itemId);
    informar({
      tipo: item.status === "failed" ? "ferramenta_falhou" : "ferramenta_concluida",
      itemId, ferramenta,
      ...(inicio === undefined ? {} : { duracaoMs: Math.max(0, Math.min(2_147_483_647, Math.floor(agora() - inicio))) }),
    });
  };
  return {
    escrever(chunk: string) {
      pendente += chunk;
      // O coletor do subprocesso também limita o total; este limite protege uso isolado.
      if (Buffer.byteLength(pendente) > 2 * 1024 * 1024) { pendente = ""; invalidar(); return; }
      let fim: number;
      while ((fim = pendente.indexOf("\n")) !== -1) {
        const texto = pendente.slice(0, fim);
        pendente = pendente.slice(fim + 1);
        linha(texto);
      }
    },
    finalizar() {
      if (pendente) linha(pendente);
      pendente = "";
    },
  };
}
