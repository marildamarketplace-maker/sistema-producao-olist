import assert from "node:assert/strict";
import test from "node:test";

test("cancelamento exige autenticação, permissão e aplicativo; pedido repetido não cria outro evento", async t => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "ficticia";
  const id = "11111111-1111-4111-8111-111111111111", app = "22222222-2222-4222-8222-222222222222";
  let permitido = false, outroApp = false, eventos = 0, pedido: Date | null = null;
  const tx = {
    $queryRaw: async () => [],
    execucaoAutomatizacao: {
      findFirst: async ({ where }: { where: { id: string; aplicativoId: string } }) => {
        assert.equal(where.aplicativoId, app);
        return outroApp ? null : { id, motor: "V2", status: "EM_EXECUCAO", reserva: id, worker: "worker", reservaAte: new Date(), intencaoV2: null, cancelamentoSolicitadoEm: pedido };
      },
      update: async ({ data }: { data: { cancelamentoSolicitadoEm: Date } }) => { pedido = data.cancelamentoSolicitadoEm; },
    },
    recursoBrowserAutomatizacao: { findUnique: async () => ({ estado: "OCUPADO", execucaoId: id }) },
    eventoAutomatizacaoV2: { create: async () => { eventos++; } },
  };
  Object.assign(globalThis, { prisma: {
    usuario: { findUnique: async () => ({ ativo: true, aplicativoId: app, podeVisualizarAutomatizacao: true, podeIntervirAutomatizacao: permitido }) },
    $transaction: async (fn: (db: typeof tx) => Promise<unknown>) => fn(tx),
  } });
  t.after(() => Reflect.deleteProperty(globalThis, "prisma"));
  const { supabaseAdmin } = await import("../src/lib/supabase-admin");
  t.mock.method(supabaseAdmin.auth, "getUser", async () => ({ error: null, data: { user: { id: "usuario" } } }));
  const { POST } = await import("../src/app/api/automatizacao/[recurso]/route");
  const request = (token = true, alvo = id) => POST(new Request(`https://erp.test/api/automatizacao/historico?id=${alvo}&acao=cancelar`, { method: "POST", headers: token ? { Authorization: "Bearer ficticio" } : {} }), { params: Promise.resolve({ recurso: "historico" }) });
  assert.equal((await request(false)).status, 401);
  assert.equal((await request()).status, 403);
  permitido = true;
  assert.equal((await request(true, "invalido")).status, 400);
  outroApp = true;
  assert.equal((await request()).status, 409); assert.equal(eventos, 0);
  outroApp = false;
  const resposta = await request();
  assert.equal(resposta.status, 202); assert.deepEqual(await resposta.json(), { situacao: "CANCELAMENTO_SOLICITADO" });
  assert.equal((await request()).status, 202); assert.equal(eventos, 1);
});
