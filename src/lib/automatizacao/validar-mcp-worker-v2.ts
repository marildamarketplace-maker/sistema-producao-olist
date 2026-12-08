const LIMITE_RESPOSTA = 256_000;
const VERSOES_PROTOCOLO = new Set(["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]);
const FERRAMENTAS_NECESSARIAS = [
  "browser_tabs", "browser_snapshot", "browser_click", "browser_type",
  "browser_fill_form", "browser_navigate",
];

export type CodigoErroMcpWorkerV2 = "MCP_CONEXAO" | "MCP_FERRAMENTAS" | "MCP_BROWSER";

export class ErroValidacaoMcpWorkerV2 extends Error {
  constructor(readonly codigo: CodigoErroMcpWorkerV2) {
    super(codigo);
    this.name = "ErroValidacaoMcpWorkerV2";
  }
}

const objeto = (valor: unknown): valor is Record<string, unknown> =>
  typeof valor === "object" && valor !== null && !Array.isArray(valor);

async function aguardar<T>(operacao: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void operacao.catch(() => {});
    signal.throwIfAborted();
  }
  let interromper: () => void = () => {};
  const abortada = new Promise<never>((_, reject) => {
    interromper = () => reject(new ErroValidacaoMcpWorkerV2("MCP_CONEXAO"));
    signal.addEventListener("abort", interromper, { once: true });
  });
  try { return await Promise.race([operacao, abortada]); }
  finally { signal.removeEventListener("abort", interromper); }
}

/** Consome somente a resposta deste RPC; não aguarda o encerramento de um SSE persistente. */
async function lerResposta(response: Response, id: number, signal: AbortSignal): Promise<unknown> {
  const tipo = response.headers.get("content-type")?.split(";", 1)[0].trim();
  if ((tipo !== "application/json" && tipo !== "text/event-stream") || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new ErroValidacaoMcpWorkerV2("MCP_CONEXAO");
  }
  const declarado = response.headers.get("content-length");
  if (declarado && (!/^\d+$/.test(declarado) || Number(declarado) > LIMITE_RESPOSTA)) {
    void response.body.cancel().catch(() => {});
    throw new ErroValidacaoMcpWorkerV2("MCP_CONEXAO");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, texto = "";
  const respostaRpc = (valor: unknown) => {
    const mensagens = Array.isArray(valor) ? valor : [valor];
    return mensagens.find((mensagem): mensagem is Record<string, unknown> =>
      objeto(mensagem) && mensagem.jsonrpc === "2.0" && mensagem.id === id);
  };
  const lerEvento = (evento: string) => {
    const dados = evento.split(/\r?\n/).filter(linha => linha.startsWith("data:"))
      .map(linha => linha.slice(5).replace(/^ /, "")).join("\n");
    return dados ? respostaRpc(JSON.parse(dados)) : undefined;
  };
  try {
    while (true) {
      const parte = await aguardar(reader.read(), signal);
      if (parte.value) {
        bytes += parte.value.byteLength;
        if (bytes > LIMITE_RESPOSTA) throw new ErroValidacaoMcpWorkerV2("MCP_CONEXAO");
        texto += decoder.decode(parte.value, { stream: true });
      }
      if (parte.done) texto += decoder.decode();
      if (tipo === "text/event-stream") {
        let separador: RegExpExecArray | null;
        while ((separador = /\r?\n\r?\n/.exec(texto))) {
          const evento = texto.slice(0, separador.index);
          texto = texto.slice(separador.index + separador[0].length);
          const rpc = lerEvento(evento);
          if (rpc) return rpc;
        }
        if (parte.done && texto) {
          const rpc = lerEvento(texto);
          if (rpc) return rpc;
        }
      } else if (parte.done) {
        const rpc = respostaRpc(JSON.parse(texto));
        if (rpc) return rpc;
      }
      if (parte.done) throw new ErroValidacaoMcpWorkerV2("MCP_CONEXAO");
    }
  } finally {
    // Fechar apenas o corpo HTTP deste RPC preserva o navegador independente.
    void reader.cancel().catch(() => {});
  }
}

/** Preflight local limitado: descobre ferramentas e lista abas sem abrir/navegar/fechar páginas. */
export async function validarMcpWorkerV2(opcoes: {
  url: string;
  requisitar?: typeof fetch;
  signal?: AbortSignal;
}): Promise<void> {
  const requisitar = opcoes.requisitar ?? fetch;
  const signal = opcoes.signal ? AbortSignal.any([opcoes.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
  let sessao: string | null = null, protocolo = "2024-11-05", id = 0;
  let inicializado = false;
  let etapa: CodigoErroMcpWorkerV2 = "MCP_CONEXAO";
  const headers = () => ({
    "Content-Type": "application/json", Accept: "application/json, text/event-stream",
    ...(sessao ? { "Mcp-Session-Id": sessao } : {}),
    ...(inicializado ? { "MCP-Protocol-Version": protocolo } : {}),
  });
  const rpc = async (method: string, params: object, notification = false): Promise<Record<string, unknown>> => {
    signal.throwIfAborted();
    const requestId = notification ? undefined : ++id;
    const response = await aguardar(requisitar(opcoes.url, {
      method: "POST", headers: headers(), redirect: "error", signal,
      body: JSON.stringify({ jsonrpc: "2.0", ...(requestId ? { id: requestId } : {}), method, params }),
    }), signal);
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new ErroValidacaoMcpWorkerV2(etapa);
    }
    if (method === "initialize") {
      const recebida = response.headers.get("mcp-session-id");
      if (recebida && !/^[\x21-\x7e]{1,1024}$/.test(recebida)) {
        void response.body?.cancel().catch(() => {});
        throw new ErroValidacaoMcpWorkerV2("MCP_CONEXAO");
      }
      sessao = recebida;
    }
    if (notification) {
      void response.body?.cancel().catch(() => {});
      return {};
    }
    const mensagem = await lerResposta(response, requestId!, signal);
    if (!objeto(mensagem) || "error" in mensagem || !objeto(mensagem.result)) throw new ErroValidacaoMcpWorkerV2(etapa);
    return mensagem.result;
  };
  try {
    const inicial = await rpc("initialize", {
      protocolVersion: protocolo, capabilities: {}, clientInfo: { name: "meury-worker-v2-preflight", version: "2" },
    });
    if (typeof inicial.protocolVersion !== "string" || !VERSOES_PROTOCOLO.has(inicial.protocolVersion) ||
      !objeto(inicial.capabilities) || !objeto(inicial.capabilities.tools)) throw new ErroValidacaoMcpWorkerV2("MCP_CONEXAO");
    protocolo = inicial.protocolVersion;
    inicializado = true;
    await rpc("notifications/initialized", {}, true);
    etapa = "MCP_FERRAMENTAS";
    const ferramentas = new Set<string>(), cursores = new Set<string>();
    let cursor: string | undefined;
    for (let pagina = 0; pagina < 5; pagina++) {
      const lista = await rpc("tools/list", cursor ? { cursor } : {});
      if (!Array.isArray(lista.tools)) {
        throw new ErroValidacaoMcpWorkerV2(etapa);
      }
      for (const tool of lista.tools) {
        if (!objeto(tool) || typeof tool.name !== "string") throw new ErroValidacaoMcpWorkerV2(etapa);
        ferramentas.add(tool.name);
      }
      if (FERRAMENTAS_NECESSARIAS.every(nome => ferramentas.has(nome))) break;
      if (lista.nextCursor === undefined) break;
      if (typeof lista.nextCursor !== "string" || !lista.nextCursor.length || lista.nextCursor.length > 4096 || cursores.has(lista.nextCursor)) {
        throw new ErroValidacaoMcpWorkerV2(etapa);
      }
      cursor = lista.nextCursor;
      cursores.add(cursor);
    }
    if (FERRAMENTAS_NECESSARIAS.some(nome => !ferramentas.has(nome))) throw new ErroValidacaoMcpWorkerV2(etapa);
    etapa = "MCP_BROWSER";
    const abas = await rpc("tools/call", { name: "browser_tabs", arguments: { action: "list" } });
    if ((abas.isError !== undefined && abas.isError !== false) || !Array.isArray(abas.content)) throw new ErroValidacaoMcpWorkerV2(etapa);
  } catch (erro) {
    if (erro instanceof ErroValidacaoMcpWorkerV2) throw erro;
    // Não propaga corpo do MCP, títulos/URLs de abas, headers ou mensagens de rede.
    throw new ErroValidacaoMcpWorkerV2(etapa);
  } finally {
    if (sessao && !signal.aborted) {
      // Termina apenas a sessão criada por este preflight; browser_close nunca é chamado.
      try {
        const response = await aguardar(requisitar(opcoes.url, { method: "DELETE", headers: headers(), redirect: "error", signal }), signal);
        void response.body?.cancel().catch(() => {});
      } catch { /* A falha de encerramento não invalida nem mascara a verificação. */ }
    }
  }
}
