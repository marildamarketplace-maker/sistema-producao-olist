import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

test("disparo manual executa habilidade real com bloqueio e autorização", async (t) => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "ficticia";
  const aplicativoId = randomUUID(), rotinaId = randomUUID(), habilidadeId = randomUUID(), versaoId = randomUUID();
  const usuario = { ativo: true, aplicativoId, podeVisualizarAutomatizacao: true, podeIntervirAutomatizacao: true };
  let encontrada = true, disponivel = true, criadas = 0, locks = 0, conflito = false;
  let motorRotina: "V1" | "V2" = "V1", fluxoRotina: string | null = null;
  type Execucao = { id: string; status: string; motor: string; fluxo: string | null };
  let existente: Execucao | null = null;
  let ultimaEncerrada: Execucao | null = null;
  const atualizacoes: Record<string, unknown>[] = [];
  const marcadores: unknown[] = [];
  const tx = {
    eventoAutomatizacaoV2: { upsert: async (entrada: unknown) => { marcadores.push(entrada); return {}; } },
    rotinaAutomatizacao: { findUniqueOrThrow: async () => ({ motor: "V1", fluxo: null }) },
    $queryRaw: async (_sql: TemplateStringsArray, ...values: string[]) => {
      locks++;
      assert.deepEqual(values, [rotinaId, aplicativoId]);
      return encontrada ? [{ habilidadeId, motor: motorRotina, fluxo: fluxoRotina,
        nome: "Rotina de teste", ativa: false, horarios: [{ dia: 1, hora: "08:00" }] }] : [];
    },
    execucaoAutomatizacao: {
      updateMany: async ({ where, data }: { where: { id: string; aplicativoId: string }; data: Record<string, unknown> }) => {
        assert.equal(where.id, existente?.id);
        assert.equal(where.aplicativoId, aplicativoId);
        assert.ok(data.disponivelEm instanceof Date);
        assert.ok(!("versaoId" in data));
        atualizacoes.push(data);
        if (data.status) existente!.status = String(data.status);
        return { count: 1 };
      },
      findFirst: async ({ where, orderBy }: { where: unknown; orderBy?: unknown }) => {
        const filtro = where as { status?: { notIn?: string[] } };
        assert.deepEqual(where, { aplicativoId, rotinaId, tipo: { not: "TESTE_ROTINA" },
          ...(filtro.status ? { status: { notIn: ["CONCLUIDA", "FALHA_FINAL", "BLOQUEADA", "SUBSTITUIDA", "CANCELADA"] } } : {}) });
        if (!filtro.status) {
          assert.deepEqual(orderBy, [{ previstoEm: "desc" }, { geracao: "desc" }, { id: "desc" }]);
          return ultimaEncerrada ?? existente;
        }
        return filtro.status.notIn?.includes(existente?.status ?? "") ? null : existente;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        criadas++;
        assert.equal(data.tipo, "EXECUTAR_PROMPT");
        assert.equal(data.versaoId, versaoId);
        assert.equal(data.aplicativoId, aplicativoId);
        assert.equal(data.rotinaId, rotinaId);
        assert.equal(data.motor, motorRotina);
        assert.equal(data.fluxo, fluxoRotina);
        assert.ok(data.previstoEm instanceof Date);
        existente = { id: randomUUID(), status: "PENDENTE", motor: motorRotina, fluxo: fluxoRotina };
        return { id: existente.id, motor: motorRotina, fluxo: fluxoRotina };
      },
    },
    versaoHabilidadeAutomatizacao: { findFirst: async (query: { where: unknown; orderBy: unknown }) => {
      assert.deepEqual(query.where, { aplicativoId, habilidadeId, habilidade: { arquivada: false } });
      assert.deepEqual(query.orderBy, { numero: "desc" });
      return disponivel ? { id: versaoId } : null;
    } },
  };
  Object.assign(globalThis, { prisma: {
    usuario: { findUnique: async () => usuario },
    $transaction: async (fn: (db: typeof tx) => Promise<unknown>) => {
      if (conflito) throw { code: "P2002" };
      return fn(tx);
    },
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, "prisma"); });
  const { supabaseAdmin } = await import("../src/lib/supabase-admin");
  t.mock.method(supabaseAdmin.auth, "getUser", async () => ({ error: null, data: { user: { id: randomUUID() } } }));
  const { POST } = await import("../src/app/api/automatizacao/[recurso]/route");
  const executar = () => POST(new Request(`https://erp.test/api/automatizacao/testar-rotina?id=${rotinaId}`, {
    method: "POST", headers: { Authorization: "Bearer ficticio" },
  }), { params: Promise.resolve({ recurso: "testar-rotina" }) });
  const primeira = await executar();
  assert.equal(primeira.status, 200);
  const resposta = await primeira.json();
  assert.equal(resposta.situacao, "CRIADA");
  assert.deepEqual(await (await executar()).json(), { id: resposta.id, situacao: "NA_FILA", motor: "V1", fluxo: null });
  assert.equal(criadas, 1);
  existente = { id: resposta.id, status: "FALHA_FINAL", motor: "V1", fluxo: null };
  assert.deepEqual(await (await executar()).json(), { id: resposta.id, situacao: "REENFILEIRADA", motor: "V1", fluxo: null });
  assert.deepEqual(atualizacoes.at(-1)?.rodada, { increment: 1 });
  assert.equal(atualizacoes.at(-1)?.tentativa, 0);
  assert.equal(existente.status, "PENDENTE");
  existente.status = "BLOQUEADA";
  assert.deepEqual(await (await executar()).json(), { id: resposta.id, situacao: "REENFILEIRADA", motor: "V1", fluxo: null });
  assert.equal(existente.status, "PENDENTE");
  existente.status = "AGUARDANDO_RETRY";
  assert.deepEqual(await (await executar()).json(), { id: resposta.id, situacao: "NA_FILA", motor: "V1", fluxo: null });
  existente.status = "EM_EXECUCAO";
  const alteradas = atualizacoes.length;
  assert.deepEqual(await (await executar()).json(), { id: resposta.id, situacao: "EM_EXECUCAO", motor: "V1", fluxo: null });
  assert.equal(atualizacoes.length, alteradas);
  assert.equal(criadas, 1);
  // Concluir uma execução no mesmo dia não impede uma nova solicitação manual.
  existente = null;
  assert.equal((await (await executar()).json()).situacao, "CRIADA");
  assert.equal(criadas, 2);
  motorRotina = "V2";
  fluxoRotina = "SHOPEE_IMPULSIONAMENTO";
  for (const status of ["PENDENTE", "AGUARDANDO_RETRY", "EM_EXECUCAO", "FALHA_FINAL", "BLOQUEADA", "QUARENTENA"]) {
    existente = { id: randomUUID(), status, motor: "V1", fluxo: null };
    const antes = atualizacoes.length, total: number = criadas;
    const r = await executar();
    assert.equal(r.status, 409);
    const retorno = await r.json();
    assert.match(retorno.error, /execução V1.*preservada/);
    assert.equal(retorno.codigo, "CONFIGURACAO_DIVERGENTE");
    assert.deepEqual(retorno.conflito.execucaoAnterior, existente);
    assert.deepEqual(retorno.conflito.configuracaoAtual, { motor: motorRotina, fluxo: fluxoRotina, habilidadeId });
    assert.match(retorno.conflito.revisaoRotina, /^[a-f0-9]{64}$/);
    assert.equal(atualizacoes.length, antes); assert.equal(criadas, total);
    assert.equal(existente.motor, "V1"); assert.equal(existente.status, status);
  }
  existente = { id: randomUUID(), status: "PENDENTE", motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO" };
  assert.equal((await executar()).status, 409);
  existente = null;
  const criadaV2 = await (await executar()).json();
  assert.equal(criadaV2.motor, "V2"); assert.equal(criadaV2.fluxo, "SHOPEE_IMPULSIONAMENTO");
  assert.deepEqual(await (await executar()).json(), { id: criadaV2.id, situacao: "NA_FILA", motor: "V2", fluxo: fluxoRotina });
  assert.equal(marcadores.length, 2, "criação e novo clique registram a solicitação manual no servidor");
  for (const status of ["BLOQUEADA", "FALHA_FINAL"]) {
    existente = { id: criadaV2.id, status, motor: "V2", fluxo: fluxoRotina };
    assert.equal((await executar()).status, 409);
    assert.equal(existente.status, status);
  }
  for (const status of ["CANCELADA", "CONCLUIDA", "SUBSTITUIDA"]) {
    existente = { id: randomUUID(), status: "FALHA_FINAL", motor: "V2", fluxo: fluxoRotina };
    const antiga = existente.id;
    ultimaEncerrada = { id: randomUUID(), status, motor: "V2", fluxo: fluxoRotina };
    const nova = await executar();
    assert.equal(nova.status, 200);
    const retorno = await nova.json();
    assert.equal(retorno.situacao, "CRIADA");
    assert.notEqual(retorno.id, antiga);
  }
  ultimaEncerrada = null;
  existente = null;
  disponivel = false;
  assert.equal((await executar()).status, 409);
  conflito = true;
  assert.equal((await executar()).status, 409);
  conflito = false;
  encontrada = false;
  assert.equal((await executar()).status, 404);
  const antes = locks;
  usuario.podeIntervirAutomatizacao = false;
  assert.equal((await executar()).status, 403);
  assert.equal(locks, antes);
  const usarAtual = (corpo: unknown, acao = "usar_atual") => POST(new Request(
    `https://erp.test/api/automatizacao/testar-rotina?id=${rotinaId}&acao=${acao}`, {
      method: "POST", headers: { Authorization: "Bearer ficticio" }, body: JSON.stringify(corpo),
    }), { params: Promise.resolve({ recurso: "testar-rotina" }) });
  const entrada = { execucaoAnteriorId: resposta.id, revisaoRotina: "a".repeat(64), confirmarEncerramento: true, confirmarEstadoRemoto: true };
  assert.equal((await usarAtual(entrada)).status, 403);
  usuario.podeIntervirAutomatizacao = true;
  for (const corpo of [
    { ...entrada, confirmarEncerramento: false }, { ...entrada, confirmarEstadoRemoto: false },
    { ...entrada, revisaoRotina: "inválida" }, { ...entrada, aplicativoId: randomUUID() },
    { ...entrada, motor: "V2" }, { ...entrada, fluxo: "SHOPEE_IMPULSIONAMENTO" },
  ]) assert.equal((await usarAtual(corpo)).status, 400);
  assert.equal((await usarAtual(entrada, "inexistente")).status, 400);
  assert.equal((await usarAtual({ ...entrada, texto: "x".repeat(2100) })).status, 413);
  assert.equal(locks, antes);
});
