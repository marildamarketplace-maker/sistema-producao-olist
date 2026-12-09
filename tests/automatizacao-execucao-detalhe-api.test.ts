import assert from "node:assert/strict";
import { test } from "node:test";

test("detalhes de uma execução validam acesso e consultam somente os dados paginados do aplicativo", async (t) => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-ficticia";
  const aplicativoId = "11111111-1111-4111-8111-111111111111";
  const execucaoId = "22222222-2222-4222-8222-222222222222";
  const rotinaId = "33333333-3333-4333-8333-333333333333";
  const outroAplicativoId = "44444444-4444-4444-8444-444444444444";
  const outroId = "55555555-5555-4555-8555-555555555555";
  let permitido = true;
  let ativo = true;
  let sessaoValida = true;
  let falhaBanco = false;
  let motor: "V1" | "V2" = "V2";
  let consulta: Record<string, unknown> = {};
  let chamadas = 0;
  const tentativas = Array.from({ length: 10 }, (_, indice) => ({
    id: `tentativa-${12 - indice}`, iniciadaEm: new Date(Date.UTC(2026, 11, 9, 12, 12 - indice)),
    encerradaEm: indice === 0 ? null : new Date(Date.UTC(2026, 11, 9, 12, 13 - indice)),
    status: indice === 0 ? "EM_EXECUCAO" : "FALHA_FINAL", resultado: indice === 0 ? null : `Resultado ${indice}`,
    avisos: [{ notification: { id: `aviso-${indice}`, status: "PENDENTE" } }],
  }));
  Object.assign(globalThis, { prisma: {
    usuario: { findUnique: async () => ({ ativo, podeVisualizarAutomatizacao: permitido, aplicativoId }) },
    execucaoAutomatizacao: { findFirst: async (entrada: { where: { id: string; aplicativoId: string }; select: Record<string, unknown> }) => {
      chamadas++; consulta = entrada;
      if (falhaBanco) throw new Error("detalhe privado da conexão");
      // A execução de outro aplicativo existe, mas não pode ser encontrada neste escopo.
      const aplicativoDoRegistro = entrada.where.id === outroId ? outroAplicativoId : aplicativoId;
      if (entrada.where.aplicativoId !== aplicativoDoRegistro || ![execucaoId, outroId].includes(entrada.where.id)) return null;
      return {
        id: execucaoId, rotinaId, status: "EM_EXECUCAO", tipo: "EXECUTAR_PROMPT", previstoEm: new Date("2026-12-09T12:00:00Z"),
        motor, fluxo: motor === "V2" ? "SHOPEE_IMPULSIONAMENTO" : null,
        resumoV2: motor === "V2" ? { fase: "PREPARAR", habilitados: 0, candidatos: 8, capacidade: 4 } : null,
        revisaoCheckpoint: motor === "V2" ? 1 : 0, origemId: outroId, substituidaPorId: null,
        rotina: { nome: "Impulsionamento" }, versao: { numero: 11 }, _count: { tentativas: 12 }, tentativas,
      };
    } },
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, "prisma"); });
  const { supabaseAdmin } = await import("../src/lib/supabase-admin");
  t.mock.method(supabaseAdmin.auth, "getUser", async () => ({ error: null, data: { user: sessaoValida ? { id: "usuario" } : null } }));
  const { GET } = await import("../src/app/api/automatizacao/[recurso]/route");
  const consultar = (id: string | null = execucaoId, autenticado = true) => GET(new Request(
    `https://erp.test/api/automatizacao/execucao${id === null ? "" : `?id=${encodeURIComponent(id)}`}`, {
      headers: autenticado ? { Authorization: "Bearer token-ficticio" } : {},
    }), { params: Promise.resolve({ recurso: "execucao" }) });

  await t.test("V2 retorna uma execução com resumo, contagem total e dez tentativas", async () => {
    const resposta = await consultar();
    assert.equal(resposta.status, 200);
    assert.equal(resposta.headers.get("Cache-Control"), "no-store");
    const dados = await resposta.json();
    assert.equal(dados.id, execucaoId);
    assert.equal(dados.rotinaId, rotinaId);
    assert.equal(dados.protocolo, 2);
    assert.equal(dados.motor, "V2");
    assert.equal(dados.fluxo, "SHOPEE_IMPULSIONAMENTO");
    assert.deepEqual(dados.rotina, { nome: "Impulsionamento" });
    assert.deepEqual(dados.versao, { numero: 11 });
    assert.equal(dados.totalTentativas, 12);
    assert.equal(dados.tentativas.length, 10);
    assert.equal(dados.tentativas[0].id, "tentativa-12");
    assert.equal(dados._count, undefined);
    assert.equal(dados.previstoEm, "2026-12-09T12:00:00.000Z");
    assert.equal(chamadas, 1);
  });

  await t.test("projeção busca somente os campos exibidos e usa isolamento e ordem estável no banco", () => {
    assert.deepEqual(consulta.where, { id: execucaoId, aplicativoId });
    const select = consulta.select as Record<string, unknown>;
    assert.deepEqual(Object.keys(select).sort(), ["id", "status", "tipo", "previstoEm", "motor", "fluxo", "resumoV2",
      "revisaoCheckpoint", "cancelamentoSolicitadoEm", "origemId", "substituidaPorId", "_count", "rotina", "versao", "tentativas", "rotinaId"].sort());
    assert.deepEqual(select._count, { select: { tentativas: true } });
    assert.deepEqual(select.rotina, { select: { nome: true } });
    assert.deepEqual(select.versao, { select: { numero: true } });
    assert.deepEqual(select.tentativas, {
      take: 10, orderBy: [{ iniciadaEm: "desc" }, { id: "desc" }],
      select: { id: true, iniciadaEm: true, encerradaEm: true, status: true, resultado: true,
        avisos: { select: { notification: { select: { id: true, status: true } } } } },
    });
    for (const campo of ["checkpointV2", "intencaoV2", "reserva", "reservaAte", "worker", "aplicativoId"])
      assert.equal(select[campo], undefined);
    assert.equal(consulta.include, undefined);
  });

  await t.test("V1 preserva o contrato e indica que o protocolo V2 não se aplica", async () => {
    motor = "V1";
    const resposta = await consultar();
    assert.equal(resposta.status, 200);
    const dados = await resposta.json();
    assert.equal(dados.motor, "V1");
    assert.equal(dados.protocolo, null);
    assert.equal(dados.fluxo, null);
    assert.equal(dados.resumoV2, null);
    assert.equal(dados.totalTentativas, 12);
  });

  await t.test("ID ausente ou inválido não inicia a consulta da execução", async () => {
    const antes = chamadas;
    for (const id of [null, "", "invalido", "' OR 1=1 --", `${execucaoId}/outro`]) assert.equal((await consultar(id)).status, 400);
    assert.equal(chamadas, antes);
  });

  await t.test("sessão ausente ou inválida não consulta a execução", async () => {
    const antes = chamadas;
    assert.equal((await consultar(execucaoId, false)).status, 401);
    sessaoValida = false;
    assert.equal((await consultar()).status, 401);
    sessaoValida = true;
    assert.equal(chamadas, antes);
  });

  await t.test("permissão de visualização e usuário ativo são obrigatórios", async () => {
    const antes = chamadas;
    permitido = false;
    assert.equal((await consultar()).status, 403);
    permitido = true; ativo = false;
    assert.equal((await consultar()).status, 403);
    ativo = true;
    assert.equal(chamadas, antes);
  });

  await t.test("registro inexistente e registro de outro aplicativo têm o mesmo 404", async () => {
    const inexistente = await consultar("66666666-6666-4666-8666-666666666666");
    const deOutroAplicativo = await consultar(outroId);
    assert.equal(inexistente.status, 404);
    assert.equal(deOutroAplicativo.status, 404);
    assert.deepEqual(await inexistente.json(), { error: "Execução indisponível." });
    assert.deepEqual(await deOutroAplicativo.json(), { error: "Execução indisponível." });
    assert.deepEqual(consulta.where, { id: outroId, aplicativoId });
  });

  await t.test("falhas internas retornam erro genérico sem detalhe da conexão", async () => {
    falhaBanco = true;
    const resposta = await consultar();
    assert.equal(resposta.status, 500);
    assert.deepEqual(await resposta.json(), { error: "Falha na operação de automatização." });
  });
});
