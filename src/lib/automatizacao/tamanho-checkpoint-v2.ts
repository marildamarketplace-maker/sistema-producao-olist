const utf8 = new TextEncoder();

function tamanhoTexto(valor: string) {
  // jsonb/text não aceita NUL nem unidades UTF-16 sem um par Unicode válido.
  if (/[\u0000\uD800-\uDFFF]/u.test(valor)) return Infinity;
  return utf8.encode(JSON.stringify(valor)).byteLength;
}

function tamanhoNumero(valor: number) {
  if (!Number.isFinite(valor)) return Infinity;
  const representacao = JSON.stringify(valor);
  const [mantissa, expoente] = representacao.split("e");
  if (expoente === undefined) return representacao.length;
  // PostgreSQL imprime o numeric recebido no JSON sem notação científica.
  const sinal = mantissa.startsWith("-") ? 1 : 0;
  const ponto = mantissa.indexOf(".");
  const digitos = mantissa.length - sinal - (ponto < 0 ? 0 : 1);
  const posicaoDecimal = (ponto < 0 ? mantissa.length : ponto) - sinal + Number(expoente);
  if (posicaoDecimal <= 0) return sinal + 2 - posicaoDecimal + digitos;
  return sinal + (posicaoDecimal >= digitos ? posicaoDecimal : digitos + 1);
}

/**
 * Bytes de `JSON.stringify(valor)::jsonb::text` em um banco UTF-8, incluindo
 * os espaços de jsonb. A ordem das chaves não altera o tamanho.
 *
 * Recebe os dados JSON normalizados pelo contrato, sem executar toJSON.
 * Propriedades undefined são omitidas; posições undefined/lacunas em arrays
 * são null, como no wire. Dados não JSON, ciclos e Unicode inválido retornam
 * Infinity, permitindo rejeição por Zod.safeParse sem lançar exceções.
 */
export function tamanhoCheckpointJsonbV2(valor: unknown): number {
  const ancestrais = new Set<object>();
  const medir = (atual: unknown): number => {
    if (atual === null) return 4;
    if (typeof atual === "string") return tamanhoTexto(atual);
    if (typeof atual === "number") return tamanhoNumero(atual);
    if (typeof atual === "boolean") return atual ? 4 : 5;
    if (typeof atual !== "object" || ancestrais.has(atual)) return Infinity;
    const array = Array.isArray(atual);
    const prototipo: unknown = Object.getPrototypeOf(atual);
    if (!array && prototipo !== Object.prototype && prototipo !== null) return Infinity;
    ancestrais.add(atual);
    try {
      if (array) {
        let bytes = 2 + Math.max(0, atual.length - 1) * 2; // [ ] e ', '
        for (let i = 0; i < atual.length; i++) bytes += atual[i] === undefined ? 4 : medir(atual[i]);
        return bytes;
      }
      let bytes = 2, quantidade = 0;
      for (const [chave, conteudo] of Object.entries(atual as Record<string, unknown>)) {
        if (conteudo === undefined) continue;
        bytes += tamanhoTexto(chave) + 2 + medir(conteudo); // ': '
        quantidade++;
      }
      return bytes + Math.max(0, quantidade - 1) * 2; // ', '
    } finally { ancestrais.delete(atual); }
  };
  try { return medir(valor); }
  catch { return Infinity; }
}
