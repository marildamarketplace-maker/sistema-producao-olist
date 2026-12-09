import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { CAPACIDADES_CONSUMIDOR_V2, operacaoConsumidorV2Schema, respostaConfiguracaoConsumidorV2Schema } from "../src/lib/automatizacao/protocolo-fluxos-v2";

test("preflight negocia capacidades sem quebrar a operação legada de validação", () => {
  assert.deepEqual(operacaoConsumidorV2Schema.parse({ protocolo: 2, acao: "validar" }), { protocolo: 2, acao: "validar" });
  assert.deepEqual(operacaoConsumidorV2Schema.parse({ protocolo: 2, acao: "validar", capacidades: [...CAPACIDADES_CONSUMIDOR_V2] }),
    { protocolo: 2, acao: "validar", capacidades: [...CAPACIDADES_CONSUMIDOR_V2] });
  for (const capacidades of [[], ["nao-suportada"], [CAPACIDADES_CONSUMIDOR_V2[0], CAPACIDADES_CONSUMIDOR_V2[0]]]) {
    assert.equal(operacaoConsumidorV2Schema.safeParse({ protocolo: 2, acao: "validar", capacidades }).success, false);
    assert.equal(respostaConfiguracaoConsumidorV2Schema.safeParse({ ok: true, protocolo: 2, modo: "V2", estado: "LIVRE", capacidades }).success, false);
  }
  assert.equal(respostaConfiguracaoConsumidorV2Schema.safeParse({ ok: true, protocolo: 2, modo: "V2", estado: "LIVRE" }).success, false);
});

test("preflight V2 consulta somente o recurso do aplicativo sem transação ou mutação", async (t) => {
  // O adapter nunca conecta: a única consulta permitida é substituída pelo mock.
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: "postgresql://fixture:fixture@127.0.0.1:1/preflight_nao_conectar" }) });
  const prismaAnterior = Object.getOwnPropertyDescriptor(globalThis, "prisma");
  const credenciaisAnteriores = process.env.AUTOMATIZACAO_WORKERS;
  Object.assign(globalThis, { prisma: db });
  t.after(async () => {
    if (prismaAnterior) Object.defineProperty(globalThis, "prisma", prismaAnterior);
    else Reflect.deleteProperty(globalThis, "prisma");
    if (credenciaisAnteriores === undefined) delete process.env.AUTOMATIZACAO_WORKERS;
    else process.env.AUTOMATIZACAO_WORKERS = credenciaisAnteriores;
    await db.$disconnect();
  });
  const { operarFilaV2 } = await import("../src/lib/automatizacao/fila-v2");
  const transacao = t.mock.fn(() => { throw new Error("Preflight não pode alterar a fila."); });
  Object.defineProperty(db, "$transaction", { value: transacao, configurable: true });
  const escopo = { id: "worker-fixture", aplicativoId: "app-isolado" };
  const base = { modo: "V2", estado: "LIVRE", revisao: 4, motivo: "privado", execucaoId: "execucao-privada", reservaAte: null };
  const cenarios = [
    { nome: "sem recurso mantém opt-in V1", row: null, modo: "V1", estado: "LIVRE" },
    { nome: "V2 livre", row: base, modo: "V2", estado: "LIVRE" },
    { nome: "reserva ativa", row: { ...base, estado: "OCUPADO", reservaAte: new Date(Date.now() + 60_000) }, modo: "V2", estado: "OCUPADO" },
    { nome: "quarentena explícita", row: { ...base, estado: "QUARENTENA" }, modo: "V2", estado: "QUARENTENA" },
    { nome: "lease vencida é projetada como quarentena sem atualizar banco", row: { ...base, estado: "OCUPADO", reservaAte: new Date(0) }, modo: "V2", estado: "QUARENTENA" },
    { nome: "ocupado sem prazo é projetado como quarentena", row: { ...base, estado: "OCUPADO" }, modo: "V2", estado: "QUARENTENA" },
  ];
  for (const cenario of cenarios) await t.test(cenario.nome, async (sub) => {
    const consulta = sub.mock.fn(async (args: Prisma.RecursoBrowserAutomatizacaoFindUniqueArgs) => {
      assert.deepEqual(args, {
        where: { aplicativoId: escopo.aplicativoId },
        select: { modo: true, estado: true, revisao: true, motivo: true, execucaoId: true, reservaAte: true },
      });
      return cenario.row;
    });
    Object.defineProperty(db.recursoBrowserAutomatizacao, "findUnique", { value: consulta, configurable: true });
    const antes = structuredClone(cenario.row);
    const resposta = await operarFilaV2(escopo, { protocolo: 2, acao: "validar" }, db);
    assert.deepEqual(resposta, { ok: true, protocolo: 2, modo: cenario.modo, estado: cenario.estado });
    assert.deepEqual(cenario.row, antes);
    assert.equal(consulta.mock.callCount(), 1);
    assert.equal(transacao.mock.callCount(), 0);
  });

  await t.test("capacidade anunciada é respondida com somente uma leitura e sem mutações", async sub => {
    const consulta = sub.mock.fn(async () => base);
    Object.defineProperty(db.recursoBrowserAutomatizacao, "findUnique", { value: consulta, configurable: true });
    const resposta = await operarFilaV2(escopo, { protocolo: 2, acao: "validar", capacidades: [...CAPACIDADES_CONSUMIDOR_V2] }, db);
    assert.deepEqual(resposta, { ok: true, protocolo: 2, modo: "V2", estado: "LIVRE", capacidades: [...CAPACIDADES_CONSUMIDOR_V2] });
    assert.equal(consulta.mock.callCount(), 1); assert.equal(transacao.mock.callCount(), 0);
  });

  await t.test("rota POST validar preserva autenticação, escopo e privacidade", async (sub) => {
    const { POST } = await import("../src/app/api/interno/automatizacao-v2/route");
    const credenciais = [
      { token: "token-v1-ficticio", aplicativoId: "11111111-1111-4111-8111-111111111111" },
      { token: "token-outro-app-ficticio", aplicativoId: "22222222-2222-4222-8222-222222222222" },
    ];
    process.env.AUTOMATIZACAO_WORKERS = JSON.stringify(credenciais.map(({ token, aplicativoId }, indice) => ({
      id: `vm-legada-${indice}`, aplicativoId, tokenSha256: createHash("sha256").update(token).digest("hex"),
    })));
    const consultas: Prisma.RecursoBrowserAutomatizacaoFindUniqueArgs[] = [];
    let falhar = false;
    Object.defineProperty(db.recursoBrowserAutomatizacao, "findUnique", { configurable: true, value: sub.mock.fn(async (args: Prisma.RecursoBrowserAutomatizacaoFindUniqueArgs) => {
      consultas.push(args);
      if (falhar) throw new Error("SECRET_BACKEND_SQL_CREDENTIAL");
      return base;
    }) });
    const requisicao = (corpo: unknown = { protocolo: 2, acao: "validar" }, token?: string) => new Request("https://erp.test/api/interno/automatizacao-v2", {
      method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(corpo),
    });

    for (const token of [undefined, "token-incorreto-ficticio"]) {
      const resposta = await POST(requisicao(undefined, token));
      assert.equal(resposta.status, 401);
      assert.equal(await resposta.text(), "");
      assert.equal(consultas.length, 0);
    }
    for (const { token, aplicativoId } of credenciais) {
      const antes = consultas.length;
      const resposta = await POST(requisicao(undefined, token));
      assert.equal(resposta.status, 200);
      assert.deepEqual(await resposta.json(), { ok: true, protocolo: 2, modo: "V2", estado: "LIVRE" });
      assert.equal(consultas.length, antes + 1);
      assert.deepEqual(consultas.at(-1)?.where, { aplicativoId });
    }
    const antesCapacidades = consultas.length;
    const comCapacidades = await POST(requisicao({ protocolo: 2, acao: "validar", capacidades: [...CAPACIDADES_CONSUMIDOR_V2] }, credenciais[0].token));
    assert.equal(comCapacidades.status, 200);
    assert.deepEqual(await comCapacidades.json(), { ok: true, protocolo: 2, modo: "V2", estado: "LIVRE", capacidades: [...CAPACIDADES_CONSUMIDOR_V2] });
    assert.equal(consultas.length, antesCapacidades + 1);
    assert.deepEqual(consultas.at(-1)?.where, { aplicativoId: credenciais[0].aplicativoId });
    const antesInvalida = consultas.length;
    const invalida = await POST(requisicao({ protocolo: 2, acao: "validar", aplicativoId: credenciais[1].aplicativoId }, credenciais[0].token));
    assert.equal(invalida.status, 400);
    assert.equal(await invalida.text(), "");
    assert.equal(consultas.length, antesInvalida);
    const capacidadeInvalida = await POST(requisicao({ protocolo: 2, acao: "validar", capacidades: ["nao-suportada"] }, credenciais[0].token));
    assert.equal(capacidadeInvalida.status, 400); assert.equal(consultas.length, antesInvalida);

    falhar = true;
    const falha = await POST(requisicao(undefined, credenciais[0].token));
    assert.equal(falha.status, 500);
    assert.equal(await falha.text(), "");
    assert.equal(consultas.length, antesInvalida + 1);
    assert.equal(transacao.mock.callCount(), 0);
  });
});
