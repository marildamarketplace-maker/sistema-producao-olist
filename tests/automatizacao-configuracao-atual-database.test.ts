import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { criarPostgresMemoria } from "./helpers/postgres-memoria";
import { revisaoRotina } from "../src/lib/automatizacao/revisao-rotina";
import { iniciarConfiguracaoAtualSchema } from "../src/lib/automatizacao/teste-rotina-contrato";
import { CAPACIDADES_CONSUMIDOR_V2, respostaReservaConsumidorV2Schema } from "../src/lib/automatizacao/protocolo-fluxos-v2";

test("substituição explícita usa configuração atual sem converter o progresso anterior", { timeout: 45_000 }, async t => {
  const require = createRequire(import.meta.url);
  const dev = createRequire(createRequire(require.resolve("prisma/package.json")).resolve("@prisma/dev"));
  const { PGLiteSocketServer } = dev("@electric-sql/pglite-socket") as { PGLiteSocketServer: new (o: { db: unknown; path: string }) => {
    start(): Promise<void>; stop(): Promise<void>; addEventListener(type: string, f: (e: Event) => void): void;
  } };
  const memory = criarPostgresMemoria(), dir = await mkdtemp("/private/tmp/automatizacao-configuracao-atual-");
  await memory.exec(`SET TIME ZONE 'UTC'; CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE TABLE usuario(id uuid PRIMARY KEY);
    CREATE TYPE "NotificationType" AS ENUM ('WHATSAPP');
    CREATE TYPE "NotificationStatus" AS ENUM ('PENDENTE','SUCESSO','ERRO');
    CREATE TABLE notification(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tipo "NotificationType", "to" varchar(30),titulo text,mensagem text,
      data timestamptz DEFAULT now(),status "NotificationStatus" DEFAULT 'PENDENTE',tentativas integer DEFAULT 0,ultimo_erro text,processando_em timestamptz,worker_id uuid,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE TABLE aplicativo(id uuid PRIMARY KEY,whatsapp text NOT NULL DEFAULT '');`);
  for (const migration of ["20261110120000_automatizacao", "20261110130000_teste_rotina", "20261112204519_falha_automatizacao_por_ocorrencia", "20261114140000_bloqueio_automatizacao_por_ocorrencia", "20261204120000_automatizacao_v2", "20261209115441_automatizacao_v2_fluxos"]) {
    await memory.exec(await readFile(`prisma/migrations/${migration}/migration.sql`, "utf8"));
  }
  await memory.exec(await readFile("prisma/migrations/20261209160000_cancelamento_preparacao_v2/migration.sql", "utf8"));
  const server = new PGLiteSocketServer({ db: memory, path: join(dir, ".s.PGSQL.5432") });
  await Promise.race([server.start(), new Promise<never>((_, reject) => server.addEventListener("error", () => reject(new Error("Socket local indisponível."))))]);
  const db = new PrismaClient({ adapter: new PrismaPg({ host: dir, port: 5432, user: "postgres", database: "postgres", max: 1, options: "-c timezone=UTC" }) });
  const anterior = Object.getOwnPropertyDescriptor(globalThis, "prisma");
  Object.assign(globalThis, { prisma: db });
  t.after(async () => {
    if (anterior) Object.defineProperty(globalThis, "prisma", anterior); else Reflect.deleteProperty(globalThis, "prisma");
    await db.$disconnect(); await server.stop(); await memory.close(); await rm(dir, { recursive: true, force: true });
  });
  const { iniciarConfiguracaoAtual } = await import("../src/lib/automatizacao/iniciar-configuracao-atual");
  const { ConflitoAutomatizacao } = await import("../src/lib/automatizacao/recurso-browser");
  const { operarFilaV2 } = await import("../src/lib/automatizacao/fila-v2");
  async function fixture(o: { status?: string; motorOrigem?: "V1" | "V2"; fluxoOrigem?: string | null } = {}) {
    const aplicativoId = randomUUID();
    await db.$executeRaw`INSERT INTO aplicativo(id) VALUES (${aplicativoId}::uuid)`;
    const habilidade = await db.habilidadeAutomatizacao.create({ data: { aplicativoId, nome: "Impulsionamento isolado" }, select: { id: true } });
    const v1 = await db.versaoHabilidadeAutomatizacao.create({ data: { aplicativoId, habilidadeId: habilidade.id, numero: 1, markdown: "Versão antiga do cenário" }, select: { id: true } });
    const v2 = await db.versaoHabilidadeAutomatizacao.create({ data: { aplicativoId, habilidadeId: habilidade.id, numero: 2, markdown: "Versão atual do cenário; não executar ações reais" }, select: { id: true } });
    const rotina = await db.rotinaAutomatizacao.create({ data: { aplicativoId, habilidadeId: habilidade.id,
      nome: "Impulsionar", horarios: [{ dia: 1, hora: "08:00" }], ativa: false, motor: "V2", fluxo: "SHOPEE_IMPULSIONAMENTO" },
    select: { id: true, nome: true, habilidadeId: true, horarios: true, ativa: true, motor: true, fluxo: true } });
    const origem = await db.execucaoAutomatizacao.create({ data: {
      aplicativoId, rotinaId: rotina.id, versaoId: v1.id, previstoEm: new Date("2026-12-01T08:00:00Z"),
      disponivelEm: new Date(0), status: o.status ?? "PENDENTE", motor: o.motorOrigem ?? "V1", fluxo: o.fluxoOrigem ?? null,
      checkpointV2: { registro: "progresso anterior preservado" }, resumoV2: { registro: "resumo anterior" }, versoesV2: { registro: "versão anterior" },
      tentativa: 0, rodada: 2, falhasV2: 2, fasesV2: 3, semProgressoV2: 1,
    } });
    const tentativa = await db.tentativaAutomatizacao.create({ data: { id: randomUUID(), execucaoId: origem.id, worker: "worker-anterior-ficticio", rodada: 1,
      status: "FALHA_FINAL", encerradaEm: new Date("2026-12-01T08:01:00Z"), resultado: "Resultado anterior preservado" } });
    await db.recursoBrowserAutomatizacao.create({ data: { aplicativoId, modo: "V2", estado: "LIVRE" } });
    const entrada = iniciarConfiguracaoAtualSchema.parse({ execucaoAnteriorId: origem.id, revisaoRotina: revisaoRotina(rotina), confirmarEncerramento: true, confirmarEstadoRemoto: true });
    const iniciar = () => iniciarConfiguracaoAtual(aplicativoId, rotina.id, entrada, db);
    return { aplicativoId, habilidade, v1, v2, rotina, origem, tentativa, entrada, iniciar };
  }
  async function preservada(f: Awaited<ReturnType<typeof fixture>>) {
    const origem = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: f.origem.id } });
    assert.equal(origem.status, f.origem.status); assert.equal(origem.substituidaPorId, null);
    assert.equal(await db.execucaoAutomatizacao.count({ where: { aplicativoId: f.aplicativoId, rotinaId: f.rotina.id } }), 1);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { aplicativoId: f.aplicativoId } }), 0);
  }

  await t.test("POST autorizado preserva a origem V1 e a fila V2 reserva somente a sucessora de impulsionamento", async sub => {
    const f = await fixture();
    const variaveis = { NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY };
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-fixture.example.invalid";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "credencial-ficticia-nao-usada-em-rede";
    sub.after(() => {
      for (const [chave, valor] of Object.entries(variaveis)) {
        if (valor === undefined) delete process.env[chave]; else process.env[chave] = valor;
      }
    });
    const { supabaseAdmin } = await import("../src/lib/supabase-admin");
    sub.mock.method(supabaseAdmin.auth, "getUser", async () => ({ error: null, data: { user: { id: randomUUID() } } }));
    const metodo = Object.getOwnPropertyDescriptor(db.usuario, "findUnique");
    Object.defineProperty(db.usuario, "findUnique", { configurable: true, value: async () => ({ ativo: true, aplicativoId: f.aplicativoId,
      podeVisualizarAutomatizacao: true, podeIntervirAutomatizacao: true, podeEditarHabilidades: false, podeGerenciarRotinas: false }) });
    sub.after(() => { if (metodo) Object.defineProperty(db.usuario, "findUnique", metodo); else Reflect.deleteProperty(db.usuario, "findUnique"); });
    const { POST } = await import("../src/app/api/automatizacao/[recurso]/route");
    const resposta = await POST(new Request(`https://erp.test/api/automatizacao/testar-rotina?id=${f.rotina.id}&acao=usar_atual`, {
      method: "POST", headers: { Authorization: "Bearer ficticio", "Content-Type": "application/json" }, body: JSON.stringify(f.entrada),
    }), { params: Promise.resolve({ recurso: "testar-rotina" }) });
    assert.equal(resposta.status, 200);
    const r = await resposta.json();
    assert.equal(r.situacao, "CRIADA"); assert.equal(r.motor, "V2"); assert.equal(r.fluxo, "SHOPEE_IMPULSIONAMENTO");
    const antiga = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: f.origem.id } });
    const nova = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: r.id } });
    assert.equal(antiga.status, "SUBSTITUIDA"); assert.equal(antiga.substituidaPorId, r.id);
    assert.equal(antiga.motor, "V1"); assert.equal(antiga.fluxo, null); assert.equal(antiga.versaoId, f.v1.id);
    assert.deepEqual(antiga.checkpointV2, f.origem.checkpointV2); assert.deepEqual(antiga.versoesV2, f.origem.versoesV2);
    assert.deepEqual(await db.tentativaAutomatizacao.findUniqueOrThrow({ where: { id: f.tentativa.id } }), f.tentativa);
    assert.equal(nova.origemId, f.origem.id); assert.equal(nova.geracao, f.origem.geracao + 1);
    assert.equal(nova.previstoEm.toISOString(), f.origem.previstoEm.toISOString()); assert.equal(nova.versaoId, f.v2.id);
    for (const campo of ["checkpointV2", "resumoV2", "versoesV2", "intencaoV2", "reserva", "reservaAte", "worker", "iniciadaV2", "hashInicioV2"] as const) assert.equal(nova[campo], null);
    for (const campo of ["tentativa", "falhasV2", "fasesV2", "semProgressoV2", "revisaoCheckpoint"] as const) assert.equal(nova[campo], 0);
    assert.equal(nova.rodada, 1); assert.equal(nova.status, "PENDENTE");
    assert.deepEqual(await f.iniciar(), { id: r.id, motor: "V2", fluxo: "SHOPEE_IMPULSIONAMENTO", situacao: "EXISTENTE" });
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: r.id, tipo: "CONFIGURACAO_ATUAL_AGENDADA" } }), 1);
    const work = respostaReservaConsumidorV2Schema.parse(await operarFilaV2({ id: "worker-v2-fixture", aplicativoId: f.aplicativoId }, {
      protocolo: 2, acao: "reservar", capacidades: [...CAPACIDADES_CONSUMIDOR_V2], workerBuild: "fixture", cli: "0.1",
    }, db)).trabalho;
    assert.equal(work?.execucaoId, r.id); assert.equal(work?.checkpoint.versao, 2);
    assert.ok(work && "fluxo" in work); assert.equal(work.fluxo, "SHOPEE_IMPULSIONAMENTO");
    assert.equal(work.checkpoint.reconciliacaoObrigatoria, true);
    assert.deepEqual(await f.iniciar(), { id: r.id, motor: "V2", fluxo: "SHOPEE_IMPULSIONAMENTO", situacao: "EXISTENTE" });
    assert.equal(await db.execucaoAutomatizacao.count({ where: { aplicativoId: f.aplicativoId } }), 2);
  });
  await t.test("duas solicitações concorrentes produzem somente uma sucessora", async () => {
    const f = await fixture();
    const r = await Promise.all([f.iniciar(), f.iniciar()]);
    assert.equal(r[0].id, r[1].id); assert.deepEqual(r.map(i => i.situacao).sort(), ["CRIADA", "EXISTENTE"]);
    assert.equal(await db.execucaoAutomatizacao.count({ where: { aplicativoId: f.aplicativoId } }), 2);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { aplicativoId: f.aplicativoId, tipo: "CONFIGURACAO_ATUAL_AGENDADA" } }), 1);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { aplicativoId: f.aplicativoId, tipo: "SOLICITACAO_MANUAL_IMEDIATA" } }), 1);
  });
  await t.test("revisão obsoleta ou alvo de outro aplicativo não alteram a execução", async () => {
    const f = await fixture(), outro = await fixture();
    await assert.rejects(iniciarConfiguracaoAtual(f.aplicativoId, f.rotina.id, { ...f.entrada, revisaoRotina: "0".repeat(64) }, db), ConflitoAutomatizacao);
    await assert.rejects(iniciarConfiguracaoAtual(outro.aplicativoId, f.rotina.id, f.entrada, db), ConflitoAutomatizacao);
    await assert.rejects(iniciarConfiguracaoAtual(f.aplicativoId, f.rotina.id, { ...f.entrada, execucaoAnteriorId: outro.origem.id }, db), ConflitoAutomatizacao);
    await preservada(f); await preservada(outro);
  });
  for (const status of ["EM_EXECUCAO", "QUARENTENA", "CONCLUIDA", "SUBSTITUIDA"]) await t.test(`origem ${status} não pode ser substituída`, async () => {
    const f = await fixture({ status }); await assert.rejects(f.iniciar(), ConflitoAutomatizacao); await preservada(f);
  });
  for (const alteracao of [
    { reserva: randomUUID() }, { reservaAte: new Date(0) }, { worker: "worker-ainda-vinculado" },
    { intencaoV2: { tipo: "intencao-anterior" } },
  ]) await t.test(`resíduo de ${Object.keys(alteracao)[0]} não é prova de encerramento`, async () => {
    const f = await fixture();
    await db.execucaoAutomatizacao.update({ where: { id: f.origem.id }, data: alteracao });
    await assert.rejects(f.iniciar(), ConflitoAutomatizacao); await preservada(f);
  });
  for (const estado of ["OCUPADO", "QUARENTENA"]) await t.test(`navegador ${estado} não é liberado pelo relógio ou pela confirmação`, async () => {
    const f = await fixture();
    await db.recursoBrowserAutomatizacao.update({ where: { aplicativoId: f.aplicativoId }, data: { estado, reservaAte: new Date(0) } });
    await assert.rejects(f.iniciar(), ConflitoAutomatizacao); await preservada(f);
  });
  await t.test("tentativa aberta bloqueia e histórico encerrado não é apagado", async () => {
    const f = await fixture();
    await db.tentativaAutomatizacao.update({ where: { id: f.tentativa.id }, data: { encerradaEm: null } });
    await assert.rejects(f.iniciar(), ConflitoAutomatizacao); await preservada(f);
    await db.tentativaAutomatizacao.update({ where: { id: f.tentativa.id }, data: { encerradaEm: new Date() } });
    assert.equal((await f.iniciar()).situacao, "CRIADA");
    assert.equal(await db.tentativaAutomatizacao.count({ where: { execucaoId: f.origem.id } }), 1);
  });
  await t.test("outra execução em aberto da rotina ou do navegador bloqueia a nova execução", async () => {
    const f = await fixture({ status: "FALHA_FINAL" });
    await db.execucaoAutomatizacao.create({ data: { aplicativoId: f.aplicativoId, rotinaId: f.rotina.id, versaoId: f.v1.id,
      previstoEm: new Date(), motor: "V1", status: "PENDENTE" } });
    await assert.rejects(f.iniciar(), ConflitoAutomatizacao);
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: f.origem.id } })).status, "FALHA_FINAL");
    const g = await fixture();
    const outraRotina = await db.rotinaAutomatizacao.create({ data: { aplicativoId: g.aplicativoId, habilidadeId: g.habilidade.id, nome: "Outra rotina", horarios: [] } });
    await db.execucaoAutomatizacao.create({ data: { aplicativoId: g.aplicativoId, rotinaId: outraRotina.id, versaoId: g.v1.id,
      previstoEm: new Date(), motor: "V1", status: "EM_EXECUCAO" } });
    await assert.rejects(g.iniciar(), ConflitoAutomatizacao);
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: g.origem.id } })).status, "PENDENTE");
  });
  await t.test("modo incompatível, habilidade arquivada e configuração sem mudança não descartam progresso", async () => {
    const f = await fixture();
    await db.recursoBrowserAutomatizacao.update({ where: { aplicativoId: f.aplicativoId }, data: { modo: "V1" } });
    await assert.rejects(f.iniciar(), ConflitoAutomatizacao); await preservada(f);
    const g = await fixture();
    await db.habilidadeAutomatizacao.update({ where: { id: g.habilidade.id }, data: { arquivada: true } });
    await assert.rejects(g.iniciar(), ConflitoAutomatizacao); await preservada(g);
    const h = await fixture({ motorOrigem: "V2", fluxoOrigem: "SHOPEE_IMPULSIONAMENTO" });
    await assert.rejects(h.iniciar(), ConflitoAutomatizacao); await preservada(h);
  });
  await t.test("falha ao criar a sucessora desfaz a alteração de status e não cria auditoria parcial", async () => {
    const f = await fixture();
    await db.execucaoAutomatizacao.create({ data: { aplicativoId: f.aplicativoId, rotinaId: f.rotina.id, versaoId: f.v2.id,
      previstoEm: f.origem.previstoEm, geracao: 1, origemId: f.origem.id, motor: "V2", fluxo: "SHOPEE_IMPULSIONAMENTO", status: "SUBSTITUIDA" } });
    await assert.rejects(f.iniciar(), e => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002");
    const origem = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: f.origem.id } });
    assert.equal(origem.status, "PENDENTE"); assert.equal(origem.substituidaPorId, null);
    assert.equal(await db.execucaoAutomatizacao.count({ where: { aplicativoId: f.aplicativoId } }), 2);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { aplicativoId: f.aplicativoId } }), 0);
  });
  await t.test("confirmações são obrigatórias e o corpo não admite campos privilegiados", () => {
    const entrada = { execucaoAnteriorId: randomUUID(), revisaoRotina: "a".repeat(64), confirmarEncerramento: true, confirmarEstadoRemoto: true };
    assert.equal(iniciarConfiguracaoAtualSchema.safeParse({ ...entrada, confirmarEncerramento: false }).success, false);
    assert.equal(iniciarConfiguracaoAtualSchema.safeParse({ ...entrada, confirmarEstadoRemoto: false }).success, false);
    assert.equal(iniciarConfiguracaoAtualSchema.safeParse({ ...entrada, aplicativoId: randomUUID() }).success, false);
  });
});
