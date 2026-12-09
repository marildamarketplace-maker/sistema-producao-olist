import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { checkpointEtapasV2Schema, checkpointInicialEtapasV2, intencaoEtapaV2Schema } from "../src/lib/automatizacao/etapas-v2";
import { checkpointV2Schema } from "../src/lib/automatizacao/protocolo-v2";
import { checkpointTesteV2 } from "./helpers/automatizacao-v2";

const app = "11111111-1111-4111-8111-111111111111", id = "22222222-2222-4222-8222-222222222222";
const rotinaId = "33333333-3333-4333-8333-333333333333", versaoId = "44444444-4444-4444-8444-444444444444";
const agora = new Date("2026-12-08T12:00:00Z");
function preparado(fluxo: "HABILIDADE_ETAPAS" | "SHOPEE_IMPULSIONAMENTO") {
  const cp = checkpointInicialEtapasV2(fluxo, agora);
  cp.fase = "EXECUTAR"; cp.reconciliacaoObrigatoria = false; cp.ultimaVerificacaoEm = agora.toISOString();
  cp.objetivo = "Executar a habilidade autorizada"; cp.criteriosConclusao = ["Resultado salvo e reaberto"];
  cp.plano = [{ id: "etapa-1", alvo: "12345", descricao: "Uma ação autorizada", tipo: "MUTACAO", obrigatoria: true, estado: "PENDENTE", motivo: null, evidencia: null, confirmadoEm: null }];
  if (cp.fluxo === "SHOPEE_IMPULSIONAMENTO") cp.impulsionamento.candidatos = [{ sku: "6629-F", estampa: "6629", saldoERP: 20, ordemERP: 0, anuncioId: "12345", estado: "PENDENTE", motivo: null, cronometroSegundos: null, verificadoEm: null }];
  return cp;
}

async function fixture(t: TestContext) {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: "postgresql://fixture:fixture@127.0.0.1:1/recuperacao_nao_conectar" }) });
  const anterior = Object.getOwnPropertyDescriptor(globalThis, "prisma");
  Object.assign(globalThis, { prisma: db });
  t.after(async () => { if (anterior) Object.defineProperty(globalThis, "prisma", anterior); else Reflect.deleteProperty(globalThis, "prisma"); await db.$disconnect(); });
  const definir = (alvo: object, nome: string, valor: unknown) => Object.defineProperty(alvo, nome, { value: valor, configurable: true });
  definir(db, "$transaction", <T,>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => fn(db));
  const updates: { where: Prisma.ExecucaoAutomatizacaoWhereUniqueInput; data: Prisma.ExecucaoAutomatizacaoUpdateInput }[] = [];
  const criadas: Prisma.ExecucaoAutomatizacaoCreateArgs[] = [];
  const eventos: Prisma.EventoAutomatizacaoV2CreateArgs[] = [];
  const chamadas: string[] = [];
  definir(db.execucaoAutomatizacao, "update", async (args: typeof updates[number]) => { updates.push(args); chamadas.push("update"); return { id: args.where.id }; });
  definir(db.execucaoAutomatizacao, "create", async (args: Prisma.ExecucaoAutomatizacaoCreateArgs) => { criadas.push(args); chamadas.push("create"); return { id: "55555555-5555-4555-8555-555555555555" }; });
  definir(db.eventoAutomatizacaoV2, "create", async (args: Prisma.EventoAutomatizacaoV2CreateArgs) => { eventos.push(args); return { id: "evento-fixture" }; });
  return { db, definir, updates, criadas, eventos, chamadas };
}

test("retomada original roteia checkpoints de etapas sem trocar fluxo ou apagar a intenção já arquivada", async t => {
  const f = await fixture(t), { retomarExecucao } = await import("../src/lib/automatizacao/retomada-execucao");
  for (const fluxo of ["HABILIDADE_ETAPAS", "SHOPEE_IMPULSIONAMENTO"] as const) await t.test(fluxo, async () => {
    f.updates.length = 0; f.eventos.length = 0;
    const cp = preparado(fluxo);
    const intencao = intencaoEtapaV2Schema.parse({ idOperacao: "66666666-6666-4666-8666-666666666666", tipo: "EXECUTAR_ETAPA", recurso: { fluxo, etapaId: "etapa-1", chaveAlvo: "12345" } });
    cp.ultimaOperacaoIncerta = intencao;
    f.definir(f.db, "$queryRaw", async (_sql: TemplateStringsArray, ...values: unknown[]) => {
      if (values.length === 1) { assert.equal(values[0], `automatizacao-browser:${app}`); return []; }
      assert.deepEqual(values, [id, app]); return [{ id }];
    });
    f.definir(f.db.execucaoAutomatizacao, "findUniqueOrThrow", async (args: Prisma.ExecucaoAutomatizacaoFindUniqueOrThrowArgs) => {
      assert.deepEqual(args.where, { id }); assert.equal(args.select?.fluxo, true); assert.equal(args.select?.versoesV2, undefined);
      return { id, status: "BLOQUEADA", substituidaPorId: null, motor: "V2", fluxo, checkpointV2: cp, intencaoV2: null,
        rodada: 3, fasesV2: 9, falhasV2: 2, semProgressoV2: 1, iniciadaV2: agora, rotinaId, tipo: "EXECUTAR_PROMPT", previstoEm: agora, geracao: 0, resumoV2: null };
    });
    f.definir(f.db.recursoBrowserAutomatizacao, "findUnique", async (args: Prisma.RecursoBrowserAutomatizacaoFindUniqueArgs) => { assert.deepEqual(args, { where: { aplicativoId: app }, select: { estado: true } }); return { estado: "LIVRE" }; });
    assert.deepEqual(await retomarExecucao(app, id, false, f.db), { id, situacao: "REENFILEIRADA" });
    assert.equal(f.updates.length, 1);
    const alteracao = f.updates[0].data, salvo = checkpointEtapasV2Schema.parse(alteracao.checkpointV2);
    assert.equal(salvo.fluxo, fluxo); assert.equal(salvo.fase, "PREPARAR"); assert.equal(salvo.reconciliacaoObrigatoria, true);
    assert.deepEqual(salvo.ultimaOperacaoIncerta, intencao); assert.deepEqual(salvo.plano, cp.plano);
    assert.equal(alteracao.motor, undefined); assert.equal(alteracao.fluxo, undefined); assert.ok(!("versaoId" in alteracao));
    assert.equal(alteracao.fasesV2, 0); assert.equal(alteracao.iniciadaV2, null); assert.equal(alteracao.hashInicioV2, null);
    assert.deepEqual(alteracao.rodada, { increment: 1 });
    assert.equal(f.eventos[0].data.tipo, "RODADA_MANUAL");
  });
});

test("aplicar versão atual preserva fluxo/checkpoint e continua proibindo conversão entre motores", async t => {
  const f = await fixture(t), { retomarExecucao } = await import("../src/lib/automatizacao/retomada-execucao");
  const cp = preparado("SHOPEE_IMPULSIONAMENTO");
  let motorAtual = "V2", fluxoAtual = cp.fluxo;
  f.definir(f.db, "$queryRaw", async (_sql: TemplateStringsArray, ...values: unknown[]) => values.length === 1 ? [] : [{ id }]);
  f.definir(f.db.execucaoAutomatizacao, "findUniqueOrThrow", async () => ({ id, status: "FALHA_FINAL", substituidaPorId: null, motor: "V2", fluxo: cp.fluxo, checkpointV2: cp, intencaoV2: null,
    rodada: 1, fasesV2: 1, falhasV2: 1, semProgressoV2: 0, iniciadaV2: agora, rotinaId, tipo: "EXECUTAR_PROMPT", previstoEm: agora, geracao: 2, resumoV2: null }));
  f.definir(f.db.recursoBrowserAutomatizacao, "findUnique", async () => ({ estado: "LIVRE" }));
  f.definir(f.db.rotinaAutomatizacao, "findFirstOrThrow", async (args: Prisma.RotinaAutomatizacaoFindFirstOrThrowArgs) => { assert.deepEqual(args.where, { id: rotinaId, aplicativoId: app, arquivada: false }); return { habilidadeId: "habilidade", motor: motorAtual, fluxo: fluxoAtual }; });
  f.definir(f.db.versaoHabilidadeAutomatizacao, "findFirstOrThrow", async (args: Prisma.VersaoHabilidadeAutomatizacaoFindFirstOrThrowArgs) => { assert.equal(args.where?.aplicativoId, app); return { id: versaoId }; });
  const resultado = await retomarExecucao(app, id, true, f.db);
  assert.equal(resultado.situacao, "CRIADA"); assert.equal(f.criadas.length, 1);
  const salvo = f.criadas[0].data;
  assert.equal(salvo.motor, "V2"); assert.equal(salvo.fluxo, cp.fluxo); assert.equal(salvo.origemId, id); assert.equal(salvo.geracao, 3); assert.equal(salvo.previstoEm, agora);
  assert.equal(checkpointEtapasV2Schema.parse(salvo.checkpointV2).reconciliacaoObrigatoria, true);
  f.chamadas.length = 0;
  motorAtual = "V1";
  await assert.rejects(retomarExecucao(app, id, true, f.db), /motor/); assert.deepEqual(f.chamadas, []);
  motorAtual = "V2"; fluxoAtual = "HABILIDADE_ETAPAS";
  await assert.rejects(retomarExecucao(app, id, true, f.db), /motor/); assert.deepEqual(f.chamadas, []);
});

test("liberação do navegador arquiva intenção do fluxo correto e estaciona as etapas para reconciliação", async t => {
  const f = await fixture(t), { trocarModoBrowser } = await import("../src/lib/automatizacao/recurso-browser");
  const cp = preparado("SHOPEE_IMPULSIONAMENTO"), intencao = intencaoEtapaV2Schema.parse({ idOperacao: "66666666-6666-4666-8666-666666666666", tipo: "EXECUTAR_ETAPA", recurso: { fluxo: cp.fluxo, etapaId: "etapa-1", chaveAlvo: "12345" } });
  f.definir(f.db, "$queryRaw", async (_sql: TemplateStringsArray, ...values: unknown[]) => { assert.deepEqual(values, [`automatizacao-browser:${app}`]); return []; });
  f.definir(f.db.recursoBrowserAutomatizacao, "upsert", async (args: Prisma.RecursoBrowserAutomatizacaoUpsertArgs) => { assert.deepEqual(args.where, { aplicativoId: app }); return { revisao: 5, estado: "QUARENTENA", reservaAte: null }; });
  f.definir(f.db.execucaoAutomatizacao, "findFirst", async (args: Prisma.ExecucaoAutomatizacaoFindFirstArgs) => { assert.equal(args.where?.aplicativoId, app); return null; });
  f.definir(f.db.execucaoAutomatizacao, "findMany", async (args: Prisma.ExecucaoAutomatizacaoFindManyArgs) => {
    assert.equal(args.where?.aplicativoId, app); assert.equal(args.take, 100); assert.equal(args.select?.fluxo, true); assert.equal(args.select?.versoesV2, undefined);
    return [{ id, fluxo: cp.fluxo, checkpointV2: cp, intencaoV2: intencao, revisaoCheckpoint: 7 }];
  });
  f.definir(f.db.tentativaAutomatizacao, "updateMany", async (args: Prisma.TentativaAutomatizacaoUpdateManyArgs) => { assert.deepEqual(args.where, { execucaoId: id, encerradaEm: null }); return { count: 1 }; });
  f.definir(f.db.execucaoAutomatizacao, "updateMany", async (args: Prisma.ExecucaoAutomatizacaoUpdateManyArgs) => { assert.equal(args.where?.aplicativoId, app); assert.equal(args.data.status, "BLOQUEADA"); return { count: 1 }; });
  f.definir(f.db.recursoBrowserAutomatizacao, "update", async (args: Prisma.RecursoBrowserAutomatizacaoUpdateArgs) => { assert.deepEqual(args.where, { aplicativoId: app }); assert.equal(args.data.modo, "V2"); return { modo: "V2", estado: "LIVRE", revisao: 6, motivo: "ENCERRAMENTO_CONFIRMADO_POR_OPERADOR", execucaoId: null }; });
  const resultado = await trocarModoBrowser(app, { modo: "V2", revisao: 5, confirmarSemChamadaAtiva: true }, f.db);
  assert.equal(resultado.estado, "LIVRE");
  const salvo = checkpointEtapasV2Schema.parse(f.updates[0].data.checkpointV2);
  assert.equal(salvo.fase, "PREPARAR"); assert.equal(salvo.reconciliacaoObrigatoria, true); assert.deepEqual(salvo.ultimaOperacaoIncerta, intencao); assert.deepEqual(salvo.plano, cp.plano);
  assert.deepEqual(f.updates[0].data.intencaoV2, Prisma.DbNull);
  assert.equal(f.eventos[0].data.tipo, "INTENCAO_ARQUIVADA_POR_OPERADOR");
  const resumo = f.updates[0].data.resumoV2;
  assert.ok(resumo && typeof resumo === "object" && "fluxo" in resumo); assert.equal(resumo.fluxo, cp.fluxo);
});

test("checkpoint de ofertas continua rejeitando retomada depois de iniciar o período", async t => {
  const f = await fixture(t), { retomarExecucao } = await import("../src/lib/automatizacao/retomada-execucao");
  const cp = checkpointV2Schema.parse({ ...checkpointTesteV2(), campanha: { ...checkpointTesteV2().campanha, inicio: "2026-12-05T03:00:00Z", fim: "2026-12-06T03:00:00Z" } });
  f.definir(f.db, "$queryRaw", async (_sql: TemplateStringsArray, ...values: unknown[]) => values.length === 1 ? [] : [{ id }]);
  f.definir(f.db.execucaoAutomatizacao, "findUniqueOrThrow", async () => ({ id, status: "BLOQUEADA", substituidaPorId: null, motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO", checkpointV2: cp, intencaoV2: null }));
  f.definir(f.db.recursoBrowserAutomatizacao, "findUnique", async () => ({ estado: "LIVRE" }));
  await assert.rejects(retomarExecucao(app, id, false, f.db), /período ancorado/); assert.deepEqual(f.chamadas, []);
});

test("retomada recusa intenção não arquivada, checkpoint de outro fluxo e outro aplicativo sem mutações", async t => {
  const f = await fixture(t), { retomarExecucao } = await import("../src/lib/automatizacao/retomada-execucao");
  const cp = preparado("HABILIDADE_ETAPAS");
  const origem = { id, status: "BLOQUEADA", substituidaPorId: null, motor: "V2", fluxo: cp.fluxo,
    checkpointV2: cp, intencaoV2: null as unknown, rodada: 1, fasesV2: 1, falhasV2: 1, semProgressoV2: 0,
    iniciadaV2: agora, rotinaId, tipo: "EXECUTAR_PROMPT", previstoEm: agora, geracao: 0, resumoV2: null };
  f.definir(f.db, "$queryRaw", async (_sql: TemplateStringsArray, ...values: unknown[]) => values.length === 1 ? [] : values[1] === app ? [{ id }] : []);
  f.definir(f.db.execucaoAutomatizacao, "findUniqueOrThrow", async () => origem);
  f.definir(f.db.recursoBrowserAutomatizacao, "findUnique", async () => ({ estado: "LIVRE" }));
  origem.intencaoV2 = intencaoEtapaV2Schema.parse({ idOperacao: "66666666-6666-4666-8666-666666666666", tipo: "EXECUTAR_ETAPA", recurso: { fluxo: cp.fluxo, etapaId: "etapa-1", chaveAlvo: "12345" } });
  await assert.rejects(retomarExecucao(app, id, false, f.db), /intenção em aberto/);
  assert.deepEqual(f.chamadas, []);
  origem.intencaoV2 = null; origem.fluxo = "SHOPEE_IMPULSIONAMENTO";
  await assert.rejects(retomarExecucao(app, id, false, f.db), /checkpoint não é compatível/);
  assert.deepEqual(f.chamadas, []);
  await assert.rejects(retomarExecucao("77777777-7777-4777-8777-777777777777", id, false, f.db), /indisponível/);
  assert.deepEqual(f.chamadas, []);
});

test("liberação recusa intenção incompatível sem apagar checkpoint, progresso ou intenção", async t => {
  const f = await fixture(t), { trocarModoBrowser } = await import("../src/lib/automatizacao/recurso-browser");
  const cp = preparado("SHOPEE_IMPULSIONAMENTO");
  f.definir(f.db, "$queryRaw", async () => []);
  f.definir(f.db.recursoBrowserAutomatizacao, "upsert", async () => ({ revisao: 5, estado: "QUARENTENA", reservaAte: null }));
  f.definir(f.db.execucaoAutomatizacao, "findFirst", async () => null);
  f.definir(f.db.execucaoAutomatizacao, "findMany", async () => [{ id, fluxo: cp.fluxo, checkpointV2: cp,
    intencaoV2: { idOperacao: "66666666-6666-4666-8666-666666666666", tipo: "EXECUTAR_ETAPA", recurso: { fluxo: "HABILIDADE_ETAPAS", etapaId: "etapa-1", chaveAlvo: "12345" } }, revisaoCheckpoint: 7 }]);
  await assert.rejects(trocarModoBrowser(app, { modo: "V2", revisao: 5, confirmarSemChamadaAtiva: true }, f.db), /incompatível com o fluxo original/);
  assert.deepEqual(f.chamadas, []); assert.deepEqual(f.eventos, []);
});
