import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

test("preflight V2 consulta somente o recurso do aplicativo sem transação ou mutação", async (t) => {
  // O adapter nunca conecta: a única consulta permitida é substituída pelo mock.
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: "postgresql://fixture:fixture@127.0.0.1:1/preflight_nao_conectar" }) });
  Object.assign(globalThis, { prisma: db });
  t.after(async () => { Reflect.deleteProperty(globalThis, "prisma"); await db.$disconnect(); });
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
});
