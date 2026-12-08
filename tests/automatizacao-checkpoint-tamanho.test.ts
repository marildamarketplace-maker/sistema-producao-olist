import assert from "node:assert/strict";
import { test } from "node:test";
import { tamanhoCheckpointJsonbV2 } from "../src/lib/automatizacao/tamanho-checkpoint-v2";
import { criarPostgresMemoria } from "./helpers/postgres-memoria";

test("tamanho JSONB inclui somente espaços estruturais e conta bytes UTF-8", () => {
  assert.equal(tamanhoCheckpointJsonbV2({ a: 1, b: [true, null] }), Buffer.byteLength('{"a": 1, "b": [true, null]}'));
  assert.equal(tamanhoCheckpointJsonbV2({}), 2);
  assert.equal(tamanhoCheckpointJsonbV2([]), 2);
  assert.equal(tamanhoCheckpointJsonbV2("ação 😀:  A, B"), Buffer.byteLength(JSON.stringify("ação 😀:  A, B")));
  assert.equal(tamanhoCheckpointJsonbV2({ aa: 1, b: 2 }), tamanhoCheckpointJsonbV2({ b: 2, aa: 1 }));
});

test("undefined segue o wire de objetos e arrays sem invalidar referências compartilhadas", () => {
  assert.equal(tamanhoCheckpointJsonbV2({ a: undefined, b: 1 }), tamanhoCheckpointJsonbV2({ b: 1 }));
  assert.equal(tamanhoCheckpointJsonbV2([undefined, , 1]), tamanhoCheckpointJsonbV2([null, null, 1]));
  const compartilhado = { sku: "SKU: 1, A" };
  assert.equal(tamanhoCheckpointJsonbV2([compartilhado, compartilhado]), tamanhoCheckpointJsonbV2([{ ...compartilhado }, { ...compartilhado }]));
});

test("dados não JSON e Unicode inválido retornam Infinity em vez de lançar", () => {
  const circular: Record<string, unknown> = {};
  circular.proprio = circular;
  const array: unknown[] = [];
  array.push(array);
  const getterInvalido = Object.defineProperty({}, "a", { enumerable: true, get: () => { throw new Error("Dado privado."); } });
  for (const valor of [undefined, NaN, Infinity, -Infinity, BigInt(1), Symbol("privado"), () => 1, new Date(), new Map(), new Set(), circular, array, getterInvalido,
    "\u0000", "\ud800", "\udc00", "A\ud800B", { "\ud800": 1 }, { a: "\udc00" }]) {
    assert.doesNotThrow(() => tamanhoCheckpointJsonbV2(valor));
    assert.equal(tamanhoCheckpointJsonbV2(valor), Infinity);
  }
});

test("medição coincide com jsonb::text para Unicode, escapes, espaços internos e expoentes", { timeout: 15_000 }, async (t) => {
  const db = criarPostgresMemoria();
  t.after(() => db.close());
  const casos: unknown[] = [
    null, true, false, {}, [], [null], 0, -0, 1, -1, 999_999_999, Number.MAX_SAFE_INTEGER,
    Number.MIN_VALUE, Number.MAX_VALUE, -Number.MIN_VALUE, -Number.MAX_VALUE,
    1e-7, 1e-6, 1e20, 1e21, 1.2345678901234567, 1.234e-100, -1.234e100,
    "ação 😀:  A, B", "\b\f\n\r\t\u0001\"\\/", { sku: 'SKU: texto,  "com" \\ espaço 😀', b: ["ação", true, null, 5e-324] },
    { definido: 1, omitido: undefined }, [undefined, , 1],
    Object.assign(Object.create(null) as Record<string, unknown>, { a: 1, b: [2, 3] }),
  ];
  for (const expoente of [-324, -323, -308, -100, -7, -6, -5, 0, 6, 20, 21, 100, 308]) {
    for (const mantissa of [1, 1.23, 9.99999]) {
      const numero = Number(`${mantissa}e${expoente}`);
      if (Number.isFinite(numero)) for (const sinal of [1, -1]) casos.push({ saldoFisico: sinal * numero, sku: "SKU:  A, B 😀" });
    }
  }
  for (const valor of casos) {
    const wire = JSON.stringify(valor);
    assert.equal(typeof wire, "string");
    const { rows } = await db.query<{ bytes: number }>("SELECT octet_length($1::jsonb::text) AS bytes", [wire]);
    assert.equal(tamanhoCheckpointJsonbV2(valor), rows[0].bytes, `Divergência de representação: ${wire}`);
  }
  for (const valor of ["\u0000", "\ud800", "\udc00"]) {
    assert.equal(tamanhoCheckpointJsonbV2(valor), Infinity);
    await assert.rejects(db.query("SELECT $1::jsonb", [JSON.stringify(valor)]));
  }
});
