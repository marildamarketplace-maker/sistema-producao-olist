import assert from "node:assert/strict";
import { test } from "node:test";
import { corrigirInstrucaoOfertasVazias } from "../src/lib/automatizacao/ofertas-relampago";

test("correção preserva as regras existentes e é idempotente", () => {
  const original = "---\nname: criar-ofertas-relampago-shopee-tiktok\n---\n## Shopee\n15%, calendário, D+2\n## TikTok Shop\nPreservar\n";
  const corrigida = corrigirInstrucaoOfertasVazias(original);
  assert.ok(corrigida.startsWith(original));
  assert.equal(corrigirInstrucaoOfertasVazias(corrigida), corrigida);
  assert.match(corrigida, /Confirmar o horário pode CRIAR/);
  assert.match(corrigida, /Total disponível 20.*capacidade/);
  assert.match(corrigida, /Oferta criada vazia é pendência obrigatória/);
  assert.match(corrigida, /retorne concluida=false/);
  assert.match(corrigida, /Preserve ofertas em andamento/);
});

test("não altera habilidade de outro fluxo", () => {
  assert.throws(() => corrigirInstrucaoOfertasVazias("## Shopee\nResponder avaliações"), /incompatível/);
});
