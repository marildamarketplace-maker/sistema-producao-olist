import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { autenticarWorker } from "../src/lib/automatizacao/autenticar-worker";
import { resolverTokenWorkerV2 } from "../src/lib/automatizacao/worker-v2";

const token = "credencial-ficticia-v1";
const aplicativoId = "11111111-1111-4111-8111-111111111111";
const credencial = { id: "vm-existente", aplicativoId, tokenSha256: createHash("sha256").update(token).digest("hex") };
const request = (valor = token) => new Request("https://erp.test/api/interno/automatizacao-v2", { headers: { authorization: `Bearer ${valor}` } });

test("credencial V1 existente autoriza V2 sem alterar a configuração do servidor", t => {
  const anterior = process.env.AUTOMATIZACAO_WORKERS;
  t.after(() => { if (anterior === undefined) delete process.env.AUTOMATIZACAO_WORKERS; else process.env.AUTOMATIZACAO_WORKERS = anterior; });
  for (const entrada of [credencial, { ...credencial, motores: ["V1"] }, { ...credencial, motores: ["V1", "V2"] }]) {
    const configurado = JSON.stringify([entrada]);
    process.env.AUTOMATIZACAO_WORKERS = configurado;
    assert.equal(autenticarWorker(request(), "V1")?.aplicativoId, aplicativoId);
    assert.equal(autenticarWorker(request(), "V2")?.aplicativoId, aplicativoId);
    assert.equal(process.env.AUTOMATIZACAO_WORKERS, configurado);
  }
});

test("credencial exclusiva V2 continua sem autorizar o endpoint V1", t => {
  const anterior = process.env.AUTOMATIZACAO_WORKERS;
  t.after(() => { if (anterior === undefined) delete process.env.AUTOMATIZACAO_WORKERS; else process.env.AUTOMATIZACAO_WORKERS = anterior; });
  process.env.AUTOMATIZACAO_WORKERS = JSON.stringify([{ ...credencial, motores: ["V2"] }]);
  assert.equal(autenticarWorker(request(), "V2")?.id, credencial.id);
  assert.equal(autenticarWorker(request(), "V1"), null);
});

test("reuso mantém autenticação obrigatória e o aplicativo vinculado ao hash", t => {
  const anterior = process.env.AUTOMATIZACAO_WORKERS;
  t.after(() => { if (anterior === undefined) delete process.env.AUTOMATIZACAO_WORKERS; else process.env.AUTOMATIZACAO_WORKERS = anterior; });
  const outroToken = "credencial-ficticia-outro-app";
  const outroApp = "22222222-2222-4222-8222-222222222222";
  process.env.AUTOMATIZACAO_WORKERS = JSON.stringify([credencial, { ...credencial, id: "outra-vm", aplicativoId: outroApp, tokenSha256: createHash("sha256").update(outroToken).digest("hex") }]);
  assert.equal(autenticarWorker(request(), "V2")?.aplicativoId, aplicativoId);
  assert.equal(autenticarWorker(request(outroToken), "V2")?.aplicativoId, outroApp);
  for (const invalida of [new Request("https://erp.test"), request("incorreta"), request(""), request("x".repeat(300)),
    new Request("https://erp.test", { headers: { authorization: `Basic ${token}` } })]) {
    assert.equal(autenticarWorker(invalida, "V1"), null);
    assert.equal(autenticarWorker(invalida, "V2"), null);
  }
  process.env.AUTOMATIZACAO_WORKERS = "[]";
  assert.equal(autenticarWorker(request(), "V2"), null);
});

test("consumidor V2 reutiliza token V1 e preserva precedência do token próprio opcional", () => {
  assert.equal(resolverTokenWorkerV2({ NODE_ENV: "test", AUTOMATIZACAO_WORKER_TOKEN: token }), token);
  assert.equal(resolverTokenWorkerV2({ NODE_ENV: "test", AUTOMATIZACAO_WORKER_TOKEN: token, AUTOMATIZACAO_V2_WORKER_TOKEN: "token-v2-ficticio" }), "token-v2-ficticio");
  for (const vazio of [undefined, "", "   "]) assert.equal(resolverTokenWorkerV2({ NODE_ENV: "test", AUTOMATIZACAO_WORKER_TOKEN: token, AUTOMATIZACAO_V2_WORKER_TOKEN: vazio }), token);
  assert.equal(resolverTokenWorkerV2({ NODE_ENV: "test", AUTOMATIZACAO_V2_WORKER_TOKEN: "token-v2-ficticio" }), "token-v2-ficticio");
  assert.equal(resolverTokenWorkerV2({ NODE_ENV: "test" }), undefined);
});

test("serviço V2 carrega worker.env existente e deixa arquivo de overrides opcional", async () => {
  const unidade = await readFile(new URL("../docs/systemd/meury-worker-v2.service", import.meta.url), "utf8");
  const arquivos = unidade.split(/\r?\n/).filter(linha => linha.startsWith("EnvironmentFile="));
  assert.deepEqual(arquivos, ["EnvironmentFile=/home/operador/.config/meury-worker/worker.env", "EnvironmentFile=-/home/operador/.config/meury-worker/worker-v2.env"]);
});
