import { respostaFonteOfertasSchema } from "../src/lib/automatizacao/fonte-ofertas";
import { eventosParaDivulgar } from "../src/lib/calendario-comercial/divulgacao";
import { FLUXO_OFERTAS_ANUNCIO, CAPACIDADE_OFERTAS_ANUNCIO, inicialOfertas, alvoOferta, aplicarOferta, resultadoOfertaSchema, checkpointOfertasSchema, type CheckpointOfertas } from "../src/lib/automatizacao/ofertas-anuncio-v2";
import { consumirOfertaAnuncio } from "../src/lib/automatizacao/worker-ofertas-anuncio";
import { periodoCalendario } from "../src/lib/automatizacao/preparacao-impulsionamento";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { criarPostgresMemoria } from "./helpers/postgres-memoria";
import { checkpointEtapasV2Schema, checkpointInicialEtapasV2, hashProgressoEtapasV2, type CheckpointEtapasV2, type EtapaPlanoV2 } from "../src/lib/automatizacao/etapas-v2";
import { CAPACIDADE_WORKER_V2, checkpointV2Schema, respostaMutacaoV2Schema, trabalhoV2Schema, type CheckpointV2 } from "../src/lib/automatizacao/protocolo-v2";
import { CAPACIDADES_CONSUMIDOR_V2, CAPACIDADE_IMPULSIONAMENTO_LEGADA, respostaReservaConsumidorV2Schema, trabalhoEtapasV2Schema, type OperacaoConsumidorV2, type TrabalhoEtapasV2 } from "../src/lib/automatizacao/protocolo-fluxos-v2";

const migrationFluxos = "20261209115441_automatizacao_v2_fluxos";
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const etapa = (tipo: EtapaPlanoV2["tipo"] = "LEITURA"): EtapaPlanoV2 => ({
  id: "conferir-alvo", alvo: "12345", descricao: "Conferir somente o alvo autorizado", tipo, obrigatoria: true,
  estado: "PENDENTE", motivo: null, evidencia: null, confirmadoEm: null,
});

test("migration de fluxos aborta com dado legado inválido sem converter linhas ou perder os CHECKs antigos", async t => {
  const db = criarPostgresMemoria();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE automatizacao_rotina (id integer PRIMARY KEY, motor text NOT NULL, fluxo text,
      CONSTRAINT automatizacao_rotina_motor CHECK ((motor = 'V1' AND fluxo IS NULL) OR (motor = 'V2' AND fluxo = 'SHOPEE_OFERTA_RELAMPAGO')));
    CREATE TABLE automatizacao_execucao (id integer PRIMARY KEY, motor text NOT NULL, fluxo text,
      CONSTRAINT automatizacao_execucao_motor CHECK ((motor = 'V1' AND fluxo IS NULL) OR (motor = 'V2' AND fluxo = 'SHOPEE_OFERTA_RELAMPAGO')));
    INSERT INTO automatizacao_rotina VALUES (1, 'V2', 'SHOPEE_OFERTA_RELAMPAGO');
    INSERT INTO automatizacao_execucao VALUES (1, 'V2', NULL);
  `);
  // O CHECK antigo aceitava NULL por semântica SQL. O contrato novo exige fluxo.
  await assert.rejects(db.exec(await readFile(`prisma/migrations/${migrationFluxos}/migration.sql`, "utf8")), { code: "23514" });
  await db.exec("ROLLBACK");
  assert.deepEqual((await db.query("SELECT id,motor,fluxo FROM automatizacao_execucao")).rows, [{ id: 1, motor: "V2", fluxo: null }]);
  assert.deepEqual((await db.query("SELECT id,motor,fluxo FROM automatizacao_rotina")).rows, [{ id: 1, motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO" }]);
  await assert.rejects(db.exec("INSERT INTO automatizacao_rotina VALUES (2, 'V2', 'HABILIDADE_ETAPAS')"), { code: "23514" });
  await assert.rejects(db.exec("INSERT INTO automatizacao_execucao VALUES (2, 'V2', 'SHOPEE_IMPULSIONAMENTO')"), { code: "23514" });
});

test("novos fluxos V2 preservam contratos, claims negociados e recuperação no PostgreSQL isolado", { timeout: 40_000 }, async t => {
  const require = createRequire(import.meta.url);
  const dev = createRequire(createRequire(require.resolve("prisma/package.json")).resolve("@prisma/dev"));
  const { PGLiteSocketServer } = dev("@electric-sql/pglite-socket") as { PGLiteSocketServer: new (o: { db: unknown; path: string }) => { start(): Promise<void>; stop(): Promise<void>; addEventListener(type: string, f: (e: Event) => void): void } };
  const memory = criarPostgresMemoria(), dir = await mkdtemp("/private/tmp/automatizacao-fluxos-v2-");
  await memory.exec(`SET TIME ZONE 'UTC'; CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE TABLE usuario(id uuid PRIMARY KEY);
    CREATE TYPE "NotificationType" AS ENUM ('WHATSAPP');
    CREATE TYPE "NotificationStatus" AS ENUM ('PENDENTE','SUCESSO','ERRO');
    CREATE TABLE notification(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tipo "NotificationType", "to" varchar(30), titulo text,mensagem text,
      data timestamptz DEFAULT now(),status "NotificationStatus" DEFAULT 'PENDENTE',tentativas integer DEFAULT 0,ultimo_erro text,processando_em timestamptz,worker_id uuid,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE TABLE aplicativo(id uuid PRIMARY KEY,whatsapp text NOT NULL DEFAULT '');`);
  for (const migration of ["20261110120000_automatizacao", "20261110130000_teste_rotina", "20261112204519_falha_automatizacao_por_ocorrencia", "20261114140000_bloqueio_automatizacao_por_ocorrencia", "20261204120000_automatizacao_v2"]) {
    await memory.exec(await readFile(`prisma/migrations/${migration}/migration.sql`, "utf8"));
  }
  const appLegado = randomUUID();
  await memory.query('INSERT INTO aplicativo (id) VALUES ($1)', [appLegado]);
  const habLegada = (await memory.query<{ id: string }>('INSERT INTO automatizacao_habilidade ("aplicativoId",nome) VALUES ($1,$2) RETURNING id', [appLegado, "Habilidade preservada"])).rows[0].id;
  const versaoLegada = (await memory.query<{ id: string }>('INSERT INTO automatizacao_habilidade_versao ("aplicativoId","habilidadeId",numero,markdown) VALUES ($1,$2,1,$3) RETURNING id', [appLegado, habLegada, "Versão preservada"])).rows[0].id;
  for (const [motor, fluxo] of [["V1", null], ["V2", "SHOPEE_OFERTA_RELAMPAGO"]] as const) {
    const rotina = (await memory.query<{ id: string }>('INSERT INTO automatizacao_rotina ("aplicativoId","habilidadeId",nome,horarios,motor,fluxo) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [appLegado, habLegada, `Legada ${motor}`, "[]", motor, fluxo])).rows[0].id;
    await memory.query('INSERT INTO automatizacao_execucao ("aplicativoId","rotinaId","versaoId","previstoEm",motor,fluxo) VALUES ($1,$2,$3,now(),$4,$5)', [appLegado, rotina, versaoLegada, motor, fluxo]);
  }
  const antesMigration = await memory.query('SELECT id,motor,fluxo,"versaoId",status,"checkpointV2" FROM automatizacao_execucao WHERE "aplicativoId" = $1 ORDER BY id', [appLegado]);
  await memory.exec(await readFile(`prisma/migrations/${migrationFluxos}/migration.sql`, "utf8"));
  assert.deepEqual(await memory.query('SELECT id,motor,fluxo,"versaoId",status,"checkpointV2" FROM automatizacao_execucao WHERE "aplicativoId" = $1 ORDER BY id', [appLegado]), antesMigration);
  await memory.exec(await readFile("prisma/migrations/20261209160000_cancelamento_preparacao_v2/migration.sql", "utf8"));
  await memory.exec(await readFile("prisma/migrations/20261210150000_ofertas_shopee_por_anuncio/migration.sql", "utf8"));
  const server = new PGLiteSocketServer({ db: memory, path: join(dir, ".s.PGSQL.5432") });
  await Promise.race([server.start(), new Promise<never>((_, reject) => server.addEventListener("error", () => reject(new Error("Socket local indisponível."))))]);
  const db = new PrismaClient({ adapter: new PrismaPg({ host: dir, port: 5432, user: "postgres", database: "postgres", max: 1, options: "-c timezone=UTC" }) });
  const anteriorPrisma = Object.getOwnPropertyDescriptor(globalThis, "prisma");
  Object.assign(globalThis, { prisma: db });
  t.after(async () => {
    if (anteriorPrisma) Object.defineProperty(globalThis, "prisma", anteriorPrisma); else Reflect.deleteProperty(globalThis, "prisma");
    await db.$disconnect(); await server.stop(); await memory.close(); await rm(dir, { recursive: true, force: true });
  });
  const { operarFilaV2, checkpointInicialV2 } = await import("../src/lib/automatizacao/fila-v2");
  const { retomarExecucao } = await import("../src/lib/automatizacao/retomada-execucao");
  const { ConflitoAutomatizacao, lerRecursoBrowser, trocarModoBrowser } = await import("../src/lib/automatizacao/recurso-browser");

  async function cenario() {
    const aplicativoId = randomUUID(), escopo = { id: "worker-isolado-fluxos", aplicativoId };
    await db.$executeRaw`INSERT INTO aplicativo(id) VALUES (${aplicativoId}::uuid)`;
    const habilidade = await db.habilidadeAutomatizacao.create({ data: { aplicativoId, nome: "Habilidade do cenário isolado" }, select: { id: true } });
    const versao = await db.versaoHabilidadeAutomatizacao.create({ data: { aplicativoId, habilidadeId: habilidade.id, numero: 1, markdown: "# Habilidade de teste; não executar no marketplace" }, select: { id: true } });
    await db.recursoBrowserAutomatizacao.create({ data: { aplicativoId, modo: "V2" } });
    const criar = async (fluxo: string | null, opcoes: { id?: string; cp?: CheckpointEtapasV2 | CheckpointV2 | CheckpointOfertas; disponivelEm?: Date } = {}) => {
      const motor = fluxo ? "V2" : "V1";
      const rotina = await db.rotinaAutomatizacao.create({ data: { aplicativoId, habilidadeId: habilidade.id, nome: `Rotina ${fluxo ?? "V1"}`, horarios: [], motor, fluxo }, select: { id: true } });
      return db.execucaoAutomatizacao.create({ data: { id: opcoes.id, aplicativoId, rotinaId: rotina.id, versaoId: versao.id,
        previstoEm: new Date(0), disponivelEm: opcoes.disponivelEm ?? new Date(0), motor, fluxo, checkpointV2: opcoes.cp ? json(opcoes.cp) : undefined } });
    };
    const reservar = async (capacidades: Extract<OperacaoConsumidorV2, { acao: "reservar" }>["capacidades"] = [CAPACIDADES_CONSUMIDOR_V2[0], CAPACIDADES_CONSUMIDOR_V2[1], CAPACIDADE_IMPULSIONAMENTO_LEGADA]) => respostaReservaConsumidorV2Schema.parse(await operarFilaV2(escopo, {
      protocolo: 2, acao: "reservar", capacidades, workerBuild: "teste.fluxos", cli: "0.1",
    }, db));
    const enviar = async (op: OperacaoConsumidorV2) => respostaMutacaoV2Schema.parse(await operarFilaV2(escopo, op, db));
    const finalizar = (work: TrabalhoEtapasV2, cp: CheckpointEtapasV2 | null, desfecho: "CONTINUAR" | "SUCESSO" | "INCERTA", revisao = work.revisao, idOperacao: string | null = null) => enviar({
      protocolo: 2, acao: "finalizar", reserva: work.reserva, revisaoEsperada: revisao, checkpoint: cp, desfecho,
      resultado: "Resultado isolado observado", resumoWhatsapp: "Resultado isolado", encerramentoComprovado: true, idOperacao,
    });
    const observar = async (work: TrabalhoEtapasV2) => {
      const itemId = createHash("sha256").update(work.reserva).digest("hex");
      await enviar({ protocolo: 2, acao: "eventos", reserva: work.reserva, eventos: [
        { tipo: "fase_preparada", fase: work.checkpoint.fase, hashPromptFase: "a".repeat(64) },
        { tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId },
        { tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId },
        { tipo: "turno_concluido" },
      ] });
    };
    return { aplicativoId, escopo, habilidade, versao, criar, reservar, enviar, finalizar, observar };
  }

  const { cancelarExecucao } = await import("../src/lib/automatizacao/cancelamento");
  await t.test("lote confirmado reconcilia e verifica mesmo após esgotar orçamento de seleção", async () => {
    const c = await cenario(), data = new Date().toISOString();
    const cp = checkpointEtapasV2Schema.parse({ ...checkpointInicialEtapasV2("SHOPEE_IMPULSIONAMENTO", new Date()),
      objetivo: "Conferir lote já impulsionado", criteriosConclusao: ["Cronômetro final"], ultimaVerificacaoEm: data,
      plano: [{ ...etapa("MUTACAO"), estado: "CONFIRMADA", confirmadoEm: data, evidencia: "Impulsionamento observado" }],
      impulsionamento: { limite: 1, fonte: { pagina: 1, paginasLidas: [], coberturaCompleta: false, esgotada: false }, vagasEsgotadas: false, vagasVerificadasEm: null,
        candidatos: [{ sku: "sku", estampa: "123", saldoERP: 5, ordemERP: 1, anuncioId: "12345", estado: "CONFIRMADO", motivo: null, cronometroSegundos: 14_000, verificadoEm: data }] } });
    const ex = await c.criar("SHOPEE_IMPULSIONAMENTO", { cp });
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { preparacaoInicioEm: new Date(Date.now()-600_000), preparacaoFases: 3 } });
    const w = trabalhoEtapasV2Schema.parse((await c.reservar()).trabalho);
    assert.equal(w.timeoutMs, 300_000);
    await c.observar(w);
    const reconciliado = checkpointEtapasV2Schema.parse({ ...w.checkpoint, fase: "VERIFICAR", reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString() });
    assert.equal((await c.finalizar(w, reconciliado, "CONTINUAR")).status, "AGUARDANDO_RETRY");
    const salva = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
    assert.equal(salva.preparacaoFases, 3);
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
    const final = trabalhoEtapasV2Schema.parse((await c.reservar()).trabalho);
    assert.equal(final.checkpoint.fase, "VERIFICAR");
    assert.deepEqual(final.checkpoint.impulsionamento?.candidatos, cp.impulsionamento?.candidatos);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "INTENCAO" } }), 0);
  });
  await t.test("verificação final persiste leitura entre reservas e conclui sem novas intenções", async () => {
    const c = await cenario(), now = new Date().toISOString();
    const cp = checkpointEtapasV2Schema.parse({ ...checkpointInicialEtapasV2("SHOPEE_IMPULSIONAMENTO", new Date()), fase: "VERIFICAR",
      objetivo: "Impulsionar dois anúncios", criteriosConclusao: ["Cronômetros ativos"], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: now,
      plano: ["12345", "67890"].map((id, i) => ({ ...etapa("MUTACAO"), id: `acao-${i}`, alvo: id, estado: "CONFIRMADA", evidencia: "Cronômetro observado", confirmadoEm: now })),
      impulsionamento: { limite: 2, fonte: { pagina: 1, paginasLidas: [], coberturaCompleta: false, esgotada: false }, vagasEsgotadas: false, vagasVerificadasEm: null,
        candidatos: ["12345", "67890"].map((anuncioId, i) => ({ sku: `sku-${i}`, estampa: `${100+i}`, saldoERP: 10-i, ordemERP: i, anuncioId, estado: "CONFIRMADO", motivo: null, cronometroSegundos: 14_000, verificadoEm: now })) } });
    const ex = await c.criar("SHOPEE_IMPULSIONAMENTO", { cp });
    for (const [i, anuncioId] of ["12345", "67890"].entries()) {
      await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
      const w = trabalhoEtapasV2Schema.parse((await c.reservar()).trabalho);
      assert.equal(w.checkpoint.impulsionamento?.verificacaoFinal?.anuncios.length, i);
      await c.observar(w);
      const proximo = structuredClone(w.checkpoint), leitura = new Date().toISOString();
      assert.ok(proximo.impulsionamento?.verificacaoFinal);
      proximo.impulsionamento.verificacaoFinal.anuncios.push({ anuncioId, verificadoEm: leitura, cronometroSegundos: 13_900 });
      proximo.ultimaVerificacaoEm = leitura;
      await c.finalizar(w, proximo, i === 0 ? "CONTINUAR" : "SUCESSO");
    }
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } })).status, "CONCLUIDA");
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "INTENCAO" } }), 0);
  });
  await t.test("teste manual dispensa intervalo apenas na execução autorizada e mantém evento idempotente", async () => {
    const { registrarSolicitacaoManual, SOLICITACAO_MANUAL_IMEDIATA } = await import("../src/lib/automatizacao/solicitacao-manual");
    const c = await cenario(), ex = await c.criar("SHOPEE_IMPULSIONAMENTO");
    const liberadoEm = new Date(Date.now() + 14_400_000);
    await db.rotinaAutomatizacao.update({ where: { id: ex.rotinaId }, data: { impulsionamentoLiberadoEm: liberadoEm } });
    assert.equal((await c.reservar()).trabalho, null, "agendamento preserva intervalo");
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } })).disponivelEm.getTime(), liberadoEm.getTime());
    await db.$transaction(async tx => {
      await registrarSolicitacaoManual(tx, c.aplicativoId, ex);
      await registrarSolicitacaoManual(tx, c.aplicativoId, ex);
      await tx.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
    });
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: SOLICITACAO_MANUAL_IMEDIATA } }), 1);
    const w = trabalhoEtapasV2Schema.parse((await c.reservar()).trabalho);
    assert.equal(w.execucaoId, ex.id);
    assert.equal((await db.rotinaAutomatizacao.findUniqueOrThrow({ where: { id: ex.rotinaId } })).impulsionamentoLiberadoEm?.getTime(), liberadoEm.getTime());
    const outro = await cenario(), agendada = await outro.criar("SHOPEE_IMPULSIONAMENTO");
    await db.rotinaAutomatizacao.update({ where: { id: agendada.rotinaId }, data: { impulsionamentoLiberadoEm: liberadoEm } });
    assert.equal((await outro.reservar()).trabalho, null, "marcador não libera outro aplicativo ou execução");
  });
  await t.test("cancelar pendente é idempotente, isolado por aplicativo e libera a unicidade da rotina", async () => {
    const c = await cenario(), ex = await c.criar("HABILIDADE_ETAPAS");
    await assert.rejects(cancelarExecucao(randomUUID(), ex.id, db), /indisponível/);
    assert.deepEqual(await cancelarExecucao(c.aplicativoId, ex.id, db), { situacao: "CANCELADA" });
    assert.deepEqual(await cancelarExecucao(c.aplicativoId, ex.id, db), { situacao: "CANCELADA" });
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "CANCELADA" } }), 1);
    assert.equal((await c.reservar()).trabalho, null);
    await db.execucaoAutomatizacao.create({ data: { aplicativoId: c.aplicativoId, rotinaId: ex.rotinaId, versaoId: c.versao.id, previstoEm: new Date(), motor: "V2", fluxo: "HABILIDADE_ETAPAS" } });
  });
  await t.test("cancelamento em voo aparece na renovação e resultado sem prova mantém quarentena", async () => {
    const c = await cenario(); await c.criar("HABILIDADE_ETAPAS");
    const w = trabalhoEtapasV2Schema.parse((await c.reservar()).trabalho);
    assert.equal((await cancelarExecucao(c.aplicativoId, w.execucaoId, db)).situacao, "CANCELAMENTO_SOLICITADO");
    const ack = await operarFilaV2(c.escopo, { protocolo: 2, acao: "renovar", reserva: w.reserva }, db);
    assert.equal(ack && "cancelar" in ack && ack.cancelar, true);
    const encerrada = await c.enviar({ protocolo: 2, acao: "finalizar", reserva: w.reserva, revisaoEsperada: w.revisao, checkpoint: null, desfecho: "INCERTA", encerramentoComprovado: false, idOperacao: null, resultado: "Chamada interrompida", resumoWhatsapp: "Conferência pendente" });
    assert.equal(encerrada.status, "QUARENTENA");
    const recurso = await db.recursoBrowserAutomatizacao.findUniqueOrThrow({ where: { aplicativoId: c.aplicativoId } });
    assert.equal(recurso.estado, "QUARENTENA");
    await trocarModoBrowser(c.aplicativoId, { modo: "V2", revisao: recurso.revisao, confirmarSemChamadaAtiva: true }, db);
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: w.execucaoId } })).status, "CANCELADA");
  });
  await t.test("cancelamento vence a finalização sem apagar checkpoint comprovado", async () => {
    const c = await cenario(); await c.criar("HABILIDADE_ETAPAS");
    const w = trabalhoEtapasV2Schema.parse((await c.reservar()).trabalho);
    await c.observar(w);
    const cp = checkpointEtapasV2Schema.parse({ ...w.checkpoint, objetivo: "Conferir alvo", criteriosConclusao: ["Leitura confirmada"], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString() });
    await cancelarExecucao(c.aplicativoId, w.execucaoId, db);
    assert.equal((await c.finalizar(w, cp, "CONTINUAR")).status, "CANCELADA");
    const ex = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: w.execucaoId } });
    assert.equal((ex.checkpointV2 as { objetivo: string }).objetivo, cp.objetivo);
    assert.equal((await c.finalizar(w, cp, "CONTINUAR")).status, "CANCELADA");
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "FASE_ENCERRADA" } }), 1);
  });
  await t.test("três fases com páginas novas atingem limite Shopee e não afetam fluxo genérico", async () => {
    const c = await cenario(), ex = await c.criar("SHOPEE_IMPULSIONAMENTO");
    for (let i = 1; i <= 3; i++) {
      const w = trabalhoEtapasV2Schema.parse((await c.reservar()).trabalho);
      assert.equal(w.fluxo, "SHOPEE_IMPULSIONAMENTO");
      if (!w.checkpoint.impulsionamento) throw new Error("Fixture");
      const cp = checkpointEtapasV2Schema.parse({ ...w.checkpoint, objetivo: "Preparar calendário", criteriosConclusao: ["Cronômetro observado"], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString(), impulsionamento: { ...w.checkpoint.impulsionamento, fonte: { ...w.checkpoint.impulsionamento.fonte, calendario: { origem: "CALENDARIO_DIVULGACAO", mes: new Date().getUTCMonth()+1, ano: new Date().getUTCFullYear(), atualizadoEm: new Date().toISOString() }, pagina: i+1, paginasLidas: Array.from({ length: i }, (_, n) => n+1) } } });
      await c.observar(w);
      assert.equal((await c.finalizar(w, cp, "CONTINUAR")).status, i === 3 ? "FALHA_FINAL" : "AGUARDANDO_RETRY");
      await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
    }
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } })).preparacaoFases, 3);
    assert.equal((await c.reservar()).trabalho, null);
  });
  await t.test("tempo restante restringe fase e orçamento vencido não despacha novo processo", async () => {
    const c = await cenario(), ex = await c.criar("SHOPEE_IMPULSIONAMENTO");
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { preparacaoInicioEm: new Date(Date.now() - 220_000) } });
    const w = trabalhoEtapasV2Schema.parse((await c.reservar()).trabalho);
    assert.ok(w.timeoutMs <= 80_000 && w.timeoutMs >= 60_000);
    const c2 = await cenario(), ex2 = await c2.criar("SHOPEE_IMPULSIONAMENTO");
    await db.execucaoAutomatizacao.update({ where: { id: ex2.id }, data: { preparacaoInicioEm: new Date(Date.now() - 280_000) } });
    assert.equal((await c2.reservar()).trabalho, null);
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex2.id } })).status, "FALHA_FINAL");
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex2.id, tipo: "FASE_INICIADA" } }), 0);
  });

  const { limparHistoricoRotinas, revisaoHistorico } = await import("../src/lib/automatizacao/limpeza-historico");
  await t.test("limpeza preserva outros aplicativos, cursor, cooldown e notificações; revisão impede replay destrutivo", async () => {
    const c = await cenario(), ex = await c.criar("SHOPEE_IMPULSIONAMENTO"), outro = await cenario();
    const outroEx = await outro.criar("HABILIDADE_ETAPAS");
    const tentativaId = randomUUID();
    await db.tentativaAutomatizacao.create({ data: { id: tentativaId, execucaoId: ex.id, worker: c.escopo.id, rodada: 1, status: "CONCLUIDA", encerradaEm: new Date() } });
    const notification = await db.notification.create({ data: { tipo: "WHATSAPP", to: "destino-ficticio", titulo: "Resultado", mensagem: "Teste isolado", status: "SUCESSO", tentativas: 1 } });
    await db.avisoAutomatizacao.create({ data: { tentativaId, notificationId: notification.id, destinatario: "destino-ficticio" } });
    await db.eventoAutomatizacaoV2.create({ data: { aplicativoId: c.aplicativoId, execucaoId: ex.id, tipo: "TESTE", dados: {} } });
    const corte = new Date();
    const op = { confirmarChamadasEncerradas: true, corte, revisaoEsperada: revisaoHistorico([ex.id]) };
    await assert.rejects(limparHistoricoRotinas(c.aplicativoId, { ...op, confirmarChamadasEncerradas: false }, db));
    const totais = await limparHistoricoRotinas(c.aplicativoId, op, db);
    assert.equal(totais.execucoes, 1); assert.equal(totais.eventos, 1); assert.equal(totais.tentativas, 1); assert.equal(totais.avisos, 1);
    assert.equal(await db.execucaoAutomatizacao.count({ where: { aplicativoId: c.aplicativoId } }), 0);
    assert.equal(await db.execucaoAutomatizacao.count({ where: { id: outroEx.id } }), 1);
    assert.equal(await db.notification.count({ where: { id: notification.id } }), 1);
    const rotina = await db.rotinaAutomatizacao.findUniqueOrThrow({ where: { id: ex.rotinaId } });
    assert.ok(rotina.cursor >= corte); assert.equal(rotina.ativa, false);
    assert.ok(rotina.impulsionamentoLiberadoEm && rotina.impulsionamentoLiberadoEm > corte);
    assert.equal(await db.versaoHabilidadeAutomatizacao.count({ where: { id: c.versao.id } }), 1);
    await c.criar("HABILIDADE_ETAPAS");
    await assert.rejects(limparHistoricoRotinas(c.aplicativoId, op, db), /histórico mudou/);
  });
  await t.test("limpeza rejeita consumidor ativo e preserva todos os dados na falha", async () => {
    const c = await cenario(), ex = await c.criar("HABILIDADE_ETAPAS");
    await c.reservar();
    await assert.rejects(limparHistoricoRotinas(c.aplicativoId, { confirmarChamadasEncerradas: true, corte: new Date(), revisaoEsperada: revisaoHistorico([ex.id]) }, db), /chamada, reserva ou intenção/);
    assert.equal(await db.execucaoAutomatizacao.count({ where: { id: ex.id } }), 1);
  });

  await t.test("leitura EXECUTAR preserva e esgota orçamento sem resolver vínculo", async () => {
    const f = await cenario();
    const inicial = checkpointInicialEtapasV2("SHOPEE_IMPULSIONAMENTO", new Date());
    const cp = checkpointEtapasV2Schema.parse({ ...inicial, fase: "EXECUTAR", objetivo: "Conferir fonte", criteriosConclusao: ["Cronômetro"], plano: [etapa("LEITURA")], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString() });
    const ex = await f.criar("SHOPEE_IMPULSIONAMENTO", { cp });
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { preparacaoInicioEm: new Date(Date.now()-120_000), preparacaoFases: 2 } });
    const w = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
    assert.ok(w.timeoutMs <= 180_000 && w.timeoutMs > 170_000);
    assert.ok(salvo.preparacaoInicioEm);
    assert.equal(salvo.preparacaoFases, 2);
    await f.observar(w);
    const now = new Date().toISOString();
    const lido = checkpointEtapasV2Schema.parse({ ...w.checkpoint, fase: "PREPARAR", ultimaVerificacaoEm: now, plano: [{ ...w.checkpoint.plano[0], estado: "CONFIRMADA", evidencia: "Fonte lida sem vínculo", confirmadoEm: now }] });
    assert.equal((await f.finalizar(w, lido, "CONTINUAR")).status, "FALHA_FINAL");
    assert.equal(w.checkpoint.impulsionamento?.candidatos.length, 0);
  });
  await t.test("checkpoint confirma intervalo atomicamente e finalizar não o prorroga novamente", async () => {
    const f = await cenario();
    const inicial = checkpointInicialEtapasV2("SHOPEE_IMPULSIONAMENTO", new Date());
    const cp = checkpointEtapasV2Schema.parse({ ...inicial, fase: "EXECUTAR", objetivo: "Impulsionar com prova", criteriosConclusao: ["Cronômetro"], plano: [etapa("MUTACAO")], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString(), impulsionamento: { limite: 4, fonte: { calendario: { origem: "CALENDARIO_DIVULGACAO", ...periodoCalendario(new Date()), atualizadoEm: new Date().toISOString() }, pagina: 1, paginasLidas: [1], coberturaCompleta: false, esgotada: false }, candidatos: [{ sku: "6629-F", estampa: "6629", saldoERP: 30, ordemERP: 0, anuncioId: "12345", estado: "PENDENTE", motivo: null, cronometroSegundos: null, verificadoEm: null }], vagasEsgotadas: false, vagasVerificadasEm: null } });
    const ex = await f.criar("SHOPEE_IMPULSIONAMENTO", { cp });
    const w = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    const idOperacao = randomUUID();
    await f.enviar({ protocolo: 2, acao: "intencao", reserva: w.reserva, revisaoEsperada: w.revisao, idOperacao, tipo: "EXECUTAR_ETAPA", recurso: { fluxo: "SHOPEE_IMPULSIONAMENTO", etapaId: cp.plano[0].id, chaveAlvo: "12345" } });
    await f.observar(w);
    const now = new Date().toISOString();
    if (!cp.impulsionamento) throw Error("fixture");
    const confirmado = checkpointEtapasV2Schema.parse({ ...cp, fase: "VERIFICAR", ultimaVerificacaoEm: now, plano: [{ ...cp.plano[0], estado: "CONFIRMADA", evidencia: "Cronômetro observado", confirmadoEm: now }], impulsionamento: { ...cp.impulsionamento, candidatos: [{ ...cp.impulsionamento.candidatos[0], estado: "CONFIRMADO", cronometroSegundos: 14390, verificadoEm: now }] } });
    const ack = await f.enviar({ protocolo: 2, acao: "checkpoint", reserva: w.reserva, revisaoEsperada: w.revisao, checkpoint: confirmado });
    const primeiro = await db.rotinaAutomatizacao.findUniqueOrThrow({ where: { id: ex.rotinaId } });
    assert.ok(primeiro.impulsionamentoLiberadoEm && primeiro.impulsionamentoLiberadoEm > new Date(Date.now()+14_390_000));
    await f.finalizar(w, null, "CONTINUAR", ack.revisao, idOperacao);
    const r = await db.rotinaAutomatizacao.findUniqueOrThrow({ where: { id: ex.rotinaId } });
    assert.deepEqual(r.impulsionamentoLiberadoEm, primeiro.impulsionamentoLiberadoEm);
    const salvo = checkpointEtapasV2Schema.parse((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } })).checkpointV2);
    assert.equal(salvo.impulsionamento?.candidatos[0].estado, "CONFIRMADO");
  });

  function checkpointPiloto() {
    const data = new Date().toISOString();
    return checkpointEtapasV2Schema.parse({ ...checkpointInicialEtapasV2("SHOPEE_IMPULSIONAMENTO", new Date()),
      fase: "EXECUTAR", objetivo: "Impulsionar um anúncio", criteriosConclusao: ["Cronômetro após ação"],
      plano: [etapa("MUTACAO")], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: data,
      impulsionamento: { limite: 1, fonte: { calendario: { origem: "CALENDARIO_DIVULGACAO", ...periodoCalendario(new Date()), atualizadoEm: data },
        pagina: 1, paginasLidas: [1], coberturaCompleta: false, esgotada: false }, vagasEsgotadas: false, vagasVerificadasEm: null,
        candidatos: [{ sku: "6629-F", estampa: "6629", saldoERP: 30, ordemERP: 0, anuncioId: "12345", estado: "PENDENTE", motivo: null, cronometroSegundos: null, verificadoEm: null }] } });
  }
  async function trilhaPiloto(c: Awaited<ReturnType<typeof cenario>>, w: TrabalhoEtapasV2, clique = false) {
    await c.enviar({ protocolo: 2, acao: "eventos", reserva: w.reserva, eventos: [
      { tipo: "fase_preparada", fase: w.checkpoint.fase, hashPromptFase: "a".repeat(64) },
      ...(clique ? [
        { tipo: "ferramenta_iniciada" as const, ferramenta: "browser_click" as const, itemId: "b".repeat(64), sequencia: 1 },
        { tipo: "ferramenta_concluida" as const, ferramenta: "browser_click" as const, itemId: "b".repeat(64), sequencia: 2 },
      ] : []),
      { tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "c".repeat(64), sequencia: 3 },
      { tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "c".repeat(64), sequencia: 4 },
      { tipo: "turno_concluido", sequencia: 5 },
    ] });
  }
  await t.test("piloto persiste antes do fim, aceita replay idêntico e conclui sem auditoria extra", async () => {
    const c = await cenario(), ex = await c.criar("SHOPEE_IMPULSIONAMENTO", { cp: checkpointPiloto() });
    let w = trabalhoEtapasV2Schema.parse((await c.reservar([...CAPACIDADES_CONSUMIDOR_V2])).trabalho);
    assert.equal(w.alvoImpulsionamento?.tipo, "CONFERIR");
    await trilhaPiloto(c, w);
    const observacao = { etapaId: "conferir-alvo", anuncioId: "12345", situacao: "DISPONIVEL" as const, observadoEm: new Date().toISOString(), cronometroSegundos: null, motivo: "NENHUM" as const };
    const op = { protocolo: 2 as const, acao: "resultado_etapa" as const, reserva: w.reserva, revisaoEsperada: w.revisao, observacao, idOperacao: null };
    const ack = await c.enviar(op);
    assert.deepEqual(await c.enviar(op), ack);
    await assert.rejects(c.enviar({ ...op, observacao: { ...observacao, situacao: "FALHA_LEITURA", motivo: "TIMEOUT" } }));
    await assert.rejects(c.finalizar(w, w.checkpoint, "CONTINUAR", ack.revisao));
    await c.finalizar(w, null, "CONTINUAR", ack.revisao);
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
    w = trabalhoEtapasV2Schema.parse((await c.reservar([...CAPACIDADES_CONSUMIDOR_V2])).trabalho);
    assert.equal(w.alvoImpulsionamento?.tipo, "IMPULSIONAR");
    const idOperacao = randomUUID();
    const intencao = await c.enviar({ protocolo: 2, acao: "intencao", reserva: w.reserva, revisaoEsperada: w.revisao, idOperacao,
      tipo: "EXECUTAR_ETAPA", recurso: { fluxo: w.fluxo, etapaId: "conferir-alvo", chaveAlvo: "12345" } });
    const salvar = { ...op, reserva: w.reserva, revisaoEsperada: intencao.revisao, idOperacao,
      observacao: { ...observacao, situacao: "IMPULSIONADO" as const, observadoEm: new Date().toISOString(), cronometroSegundos: 14_390 } };
    await assert.rejects(c.enviar(salvar));
    await trilhaPiloto(c, w, true);
    const salvo = await c.enviar(salvar);
    assert.equal(checkpointEtapasV2Schema.parse((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } })).checkpointV2).impulsionamento?.candidatos[0].estado, "CONFIRMADO");
    assert.equal((await c.finalizar(w, null, "CONTINUAR", salvo.revisao, idOperacao)).status, "CONCLUIDA");
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "FASE_INICIADA" } }), 2);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "INTENCAO" } }), 1);
  });
  await t.test("piloto limita duas falhas por anúncio e preserva a fase sem voltar à seleção", async () => {
    const c = await cenario(), ex = await c.criar("SHOPEE_IMPULSIONAMENTO", { cp: checkpointPiloto() });
    for (let i = 0; i < 2; i++) {
      const w = trabalhoEtapasV2Schema.parse((await c.reservar([...CAPACIDADES_CONSUMIDOR_V2])).trabalho);
      assert.equal(w.alvoImpulsionamento?.tipo, "CONFERIR");
      await trilhaPiloto(c, w);
      const ack = await c.enviar({ protocolo: 2, acao: "resultado_etapa", reserva: w.reserva, revisaoEsperada: w.revisao, idOperacao: null,
        observacao: { etapaId: "conferir-alvo", anuncioId: "12345", situacao: "FALHA_LEITURA", observadoEm: new Date().toISOString(), cronometroSegundos: null, motivo: "TIMEOUT" } });
      // Mesmo que o cliente peça CONTINUAR, o resultado durável determina a falha.
      assert.equal((await c.finalizar(w, null, "CONTINUAR", ack.revisao)).status, i ? "BLOQUEADA" : "AGUARDANDO_RETRY");
      const e = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
      assert.equal(checkpointEtapasV2Schema.parse(e.checkpointV2).fase, "EXECUTAR");
      assert.equal(e.preparacaoFases, 0);
      await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
    }
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "INTENCAO" } }), 0);
  });

  await t.test("piloto distingue cronômetro preexistente de submissão incerta e preserva confirmação interrompida", async () => {
    for (const situacao of ["JA_ATIVO", "INCERTO", "IMPULSIONADO"] as const) {
      const c = await cenario(), ex = await c.criar("SHOPEE_IMPULSIONAMENTO", { cp: checkpointPiloto() });
      let w = trabalhoEtapasV2Schema.parse((await c.reservar([...CAPACIDADES_CONSUMIDOR_V2])).trabalho);
      await trilhaPiloto(c, w);
      const observacao = { etapaId: "conferir-alvo", anuncioId: "12345", observadoEm: new Date().toISOString(), cronometroSegundos: null, motivo: "NENHUM" as const };
      if (situacao === "JA_ATIVO") {
        const ack = await c.enviar({ protocolo: 2, acao: "resultado_etapa", reserva: w.reserva, revisaoEsperada: w.revisao, idOperacao: null,
          observacao: { ...observacao, situacao, cronometroSegundos: 14000 } });
        await c.finalizar(w, null, "CONTINUAR", ack.revisao);
        const cp = checkpointEtapasV2Schema.parse((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } })).checkpointV2);
        assert.equal(cp.fase, "PREPARAR");
        assert.equal(cp.impulsionamento?.candidatos[0].estado, "JA_ATIVO");
        assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "INTENCAO" } }), 0);
        continue;
      }
      const pronta = await c.enviar({ protocolo: 2, acao: "resultado_etapa", reserva: w.reserva, revisaoEsperada: w.revisao, idOperacao: null, observacao: { ...observacao, situacao: "DISPONIVEL" } });
      await c.finalizar(w, null, "CONTINUAR", pronta.revisao);
      w = trabalhoEtapasV2Schema.parse((await c.reservar([...CAPACIDADES_CONSUMIDOR_V2])).trabalho);
      assert.equal(w.alvoImpulsionamento?.tipo, "IMPULSIONAR");
      const idOperacao = randomUUID();
      const i = await c.enviar({ protocolo: 2, acao: "intencao", reserva: w.reserva, revisaoEsperada: w.revisao, idOperacao, tipo: "EXECUTAR_ETAPA", recurso: { fluxo: w.fluxo, etapaId: "conferir-alvo", chaveAlvo: "12345" } });
      await trilhaPiloto(c, w, true);
      const ack = await c.enviar({ protocolo: 2, acao: "resultado_etapa", reserva: w.reserva, revisaoEsperada: i.revisao, idOperacao,
        observacao: { ...observacao, observadoEm: new Date().toISOString(), situacao, cronometroSegundos: situacao === "IMPULSIONADO" ? 14000 : null, motivo: situacao === "INCERTO" ? "TIMEOUT" : "NENHUM" } });
      const fim = await c.enviar({ protocolo: 2, acao: "finalizar", reserva: w.reserva, revisaoEsperada: ack.revisao, idOperacao,
        desfecho: "CONTINUAR", checkpoint: null, encerramentoComprovado: situacao === "INCERTO", resultado: "Fim da fixture", resumoWhatsapp: "Fixture" });
      assert.equal(fim.status, "QUARENTENA");
      const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
      assert.ok(salvo.intencaoV2);
      assert.equal(checkpointEtapasV2Schema.parse(salvo.checkpointV2).impulsionamento?.candidatos[0].estado, situacao === "IMPULSIONADO" ? "CONFIRMADO" : "PENDENTE");
    }
  });

  await t.test("CHECK aceita os três fluxos e V1; rejeita motor/fluxo incompatível e conserva JSONB e exclusividade", async () => {
    const f = await cenario();
    const v1 = await f.criar(null);
    const oferta = await f.criar("SHOPEE_OFERTA_RELAMPAGO");
    const generica = await f.criar("HABILIDADE_ETAPAS");
    await f.criar("SHOPEE_IMPULSIONAMENTO");
    const atualizarRotina = (motor: string, fluxo: string | null) => memory.query('UPDATE automatizacao_rotina SET motor = $1, fluxo = $2 WHERE id = $3', [motor, fluxo, v1.rotinaId]);
    const atualizarExecucao = (motor: string, fluxo: string | null) => memory.query('UPDATE automatizacao_execucao SET motor = $1, fluxo = $2 WHERE id = $3', [motor, fluxo, v1.id]);
    for (const [motor, fluxo] of [["V2", null], ["V1", "HABILIDADE_ETAPAS"], ["V2", "NAO_SUPORTADO"], ["V3", null]] as const) {
      await assert.rejects(atualizarRotina(motor, fluxo), { code: "23514" });
      await assert.rejects(atualizarExecucao(motor, fluxo), { code: "23514" });
    }
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: v1.id } })).motor, "V1");
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: oferta.id } })).fluxo, "SHOPEE_OFERTA_RELAMPAGO");
    await assert.rejects(memory.query('UPDATE automatizacao_execucao SET "checkpointV2" = $1::jsonb WHERE id = $2', [JSON.stringify({ valor: "x".repeat(256_001) }), generica.id]), { code: "23514" });
    await assert.rejects(memory.query('INSERT INTO automatizacao_execucao ("aplicativoId","rotinaId","versaoId","previstoEm",motor,fluxo) VALUES ($1,$2,$3,now(),$4,$5)', [f.aplicativoId, generica.rotinaId, f.versao.id, "V2", "HABILIDADE_ETAPAS"]), { code: "23505" });
    const recurso = await memory.query<{ relrowsecurity: boolean }>("SELECT relrowsecurity FROM pg_class WHERE oid = 'public.automatizacao_recurso_browser'::regclass");
    assert.equal(recurso.rows[0].relrowsecurity, true);
  });

  await t.test("worker legado só recebe ofertas e consumidor novo respeita disponibilidade e ordenação", async () => {
    const f = await cenario();
    const generica = await f.criar("HABILIDADE_ETAPAS", { id: "00000000-0000-4000-8000-000000000011" });
    const boost = await f.criar("SHOPEE_IMPULSIONAMENTO", { id: "00000000-0000-4000-8000-000000000012" });
    const oferta = await f.criar("SHOPEE_OFERTA_RELAMPAGO", { id: "00000000-0000-4000-8000-000000000013" });
    await f.criar("HABILIDADE_ETAPAS", { id: "00000000-0000-4000-8000-000000000010", disponivelEm: new Date(Date.now() + 60_000) });
    const legado = await f.reservar([CAPACIDADE_WORKER_V2]);
    assert.equal(legado.trabalho?.execucaoId, oferta.id);
    assert.equal(legado.trabalho?.checkpoint.versao, 1);
    assert.equal(legado.trabalho && "fluxo" in legado.trabalho, false);
    assert.equal((await f.reservar()).trabalho, null);
    assert.ok(legado.trabalho);
    await f.enviar({ protocolo: 2, acao: "finalizar", reserva: legado.trabalho.reserva, revisaoEsperada: legado.trabalho.revisao,
      desfecho: "BLOQUEADA", checkpoint: null, resultado: "Fim do cenário legado", resumoWhatsapp: "Cenário isolado", encerramentoComprovado: true, idOperacao: null });
    const nova = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    assert.equal(nova.execucaoId, generica.id); assert.equal(nova.fluxo, "HABILIDADE_ETAPAS");
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: boost.id } })).status, "PENDENTE");
  });

  await t.test("preflight negocia as três capacidades somente para o consumidor novo e não reserva tarefas", async () => {
    const f = await cenario(), ex = await f.criar("HABILIDADE_ETAPAS");
    const base = { ok: true, protocolo: 2, modo: "V2", estado: "LIVRE" };
    assert.deepEqual(await operarFilaV2(f.escopo, { protocolo: 2, acao: "validar" }, db), base);
    assert.deepEqual(await operarFilaV2(f.escopo, { protocolo: 2, acao: "validar", capacidades: [...CAPACIDADES_CONSUMIDOR_V2] }, db), {
      ...base, capacidades: [...CAPACIDADES_CONSUMIDOR_V2],
    });
    const salva = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
    assert.equal(salva.status, "PENDENTE"); assert.equal(salva.fasesV2, 0); assert.equal(salva.reserva, null);
    assert.equal(await db.tentativaAutomatizacao.count({ where: { execucaoId: ex.id } }), 0);
    assert.equal((await lerRecursoBrowser(f.aplicativoId, db)).estado, "LIVRE");
  });

  await t.test("PREPARAR novo não avança sem trilha completa mesmo declarando encerramento comprovado", async () => {
    for (const trilha of ["VAZIA", "SEM_TURNO_FINAL"] as const) {
      const f = await cenario(), ex = await f.criar("HABILIDADE_ETAPAS");
      const work = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
      const cp = work.checkpoint;
      if (trilha === "SEM_TURNO_FINAL") await f.enviar({ protocolo: 2, acao: "eventos", reserva: work.reserva,
        eventos: [{ tipo: "fase_preparada", fase: "PREPARAR", hashPromptFase: "b".repeat(64) }] });
      assert.equal((await f.finalizar(work, cp, "CONTINUAR")).status, "QUARENTENA", trilha);
      const salva = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
      const salvo = checkpointEtapasV2Schema.parse(salva.checkpointV2);
      assert.equal(salva.status, "QUARENTENA"); assert.equal(salvo.fase, "PREPARAR"); assert.equal(salvo.reconciliacaoObrigatoria, true);
      assert.deepEqual(salvo.plano, cp.plano);
      assert.equal((await lerRecursoBrowser(f.aplicativoId, db)).estado, "QUARENTENA");
      assert.equal((await f.reservar()).trabalho, null);
    }
  });

  await t.test("checkpoint da leitura não transfere a autorização da mesma reserva para a mutação seguinte", async () => {
    const f = await cenario();
    const leitura = etapa();
    const mutacao: EtapaPlanoV2 = { ...etapa("MUTACAO"), id: "alterar-outro-alvo", alvo: "67890", descricao: "Alterar somente o segundo alvo na próxima chamada" };
    const cp = checkpointEtapasV2Schema.parse({ ...checkpointInicialEtapasV2("HABILIDADE_ETAPAS", new Date()), fase: "EXECUTAR",
      objetivo: "Conferir o primeiro alvo e depois alterar o segundo", criteriosConclusao: ["Leitura e mutação verificadas"], plano: [leitura, mutacao],
      reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString() });
    const ex = await f.criar("HABILIDADE_ETAPAS", { cp });
    const work = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    const inicio = await db.eventoAutomatizacaoV2.findFirstOrThrow({ where: { execucaoId: ex.id, reserva: work.reserva, tipo: "FASE_INICIADA" }, select: { dados: true } });
    assert.ok(inicio.dados && typeof inicio.dados === "object" && !Array.isArray(inicio.dados));
    assert.deepEqual(inicio.dados.etapa, { id: leitura.id, alvo: leitura.alvo, tipo: "LEITURA" });
    await f.observar(work);
    const aposLeitura = checkpointEtapasV2Schema.parse({ ...cp, ultimaVerificacaoEm: new Date().toISOString(),
      plano: [{ ...leitura, estado: "CONFIRMADA", evidencia: "Primeiro alvo relido", confirmadoEm: new Date().toISOString() }, mutacao] });
    const gravada = await f.enviar({ protocolo: 2, acao: "checkpoint", reserva: work.reserva, revisaoEsperada: work.revisao, checkpoint: aposLeitura });
    const idOperacao = randomUUID();
    const intencao = { protocolo: 2 as const, acao: "intencao" as const, reserva: work.reserva, revisaoEsperada: gravada.revisao, idOperacao,
      tipo: "EXECUTAR_ETAPA" as const, recurso: { fluxo: "HABILIDADE_ETAPAS" as const, etapaId: mutacao.id, chaveAlvo: mutacao.alvo } };
    await assert.rejects(f.enviar(intencao), ConflitoAutomatizacao);
    const aposMutacao = checkpointEtapasV2Schema.parse({ ...aposLeitura, fase: "VERIFICAR", ultimaVerificacaoEm: new Date().toISOString(),
      plano: [aposLeitura.plano[0], { ...mutacao, estado: "CONFIRMADA", evidencia: "Não deve ser aceita nesta reserva", confirmadoEm: new Date().toISOString() }] });
    await assert.rejects(f.enviar({ protocolo: 2, acao: "checkpoint", reserva: work.reserva, revisaoEsperada: gravada.revisao, checkpoint: aposMutacao }), ConflitoAutomatizacao);
    await assert.rejects(f.finalizar(work, aposMutacao, "CONTINUAR", gravada.revisao, idOperacao), ConflitoAutomatizacao);
    const salva = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
    assert.equal(salva.revisaoCheckpoint, gravada.revisao); assert.equal(salva.intencaoV2, null);
    assert.deepEqual(checkpointEtapasV2Schema.parse(salva.checkpointV2), aposLeitura);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "INTENCAO" } }), 0);
    assert.equal((await f.finalizar(work, null, "CONTINUAR", gravada.revisao)).status, "AGUARDANDO_RETRY");
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
    const proxima = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    assert.notEqual(proxima.reserva, work.reserva);
    const novoInicio = await db.eventoAutomatizacaoV2.findFirstOrThrow({ where: { execucaoId: ex.id, reserva: proxima.reserva, tipo: "FASE_INICIADA" }, select: { dados: true } });
    assert.ok(novoInicio.dados && typeof novoInicio.dados === "object" && !Array.isArray(novoInicio.dados));
    assert.deepEqual(novoInicio.dados.etapa, { id: mutacao.id, alvo: mutacao.alvo, tipo: "MUTACAO" });
    await f.enviar({ ...intencao, reserva: proxima.reserva, revisaoEsperada: proxima.revisao });
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "INTENCAO" } }), 1);
  });

  await t.test("habilidade genérica avança PREPARAR → EXECUTAR leitura → VERIFICAR com CAS e snapshot por reserva", async () => {
    const f = await cenario(), ex = await f.criar("HABILIDADE_ETAPAS");
    const preparar = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    assert.equal(preparar.execucaoId, ex.id); assert.equal(preparar.checkpoint.fase, "PREPARAR");
    const cp = checkpointEtapasV2Schema.parse({ ...preparar.checkpoint, fase: "EXECUTAR", objetivo: "Conferir o alvo", criteriosConclusao: ["Alvo relido no destino"],
      plano: [etapa()], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString() });
    await assert.rejects(f.enviar({ protocolo: 2, acao: "checkpoint", reserva: preparar.reserva, revisaoEsperada: 1, checkpoint: cp }), /Checkpoint mudou/);
    await assert.rejects(f.enviar({ protocolo: 2, acao: "checkpoint", reserva: preparar.reserva, revisaoEsperada: 0, checkpoint: cp }), ConflitoAutomatizacao);
    await f.observar(preparar);
    const persistida = await f.enviar({ protocolo: 2, acao: "checkpoint", reserva: preparar.reserva, revisaoEsperada: 0, checkpoint: cp });
    assert.equal(persistida.revisao, 1);
    await assert.rejects(f.enviar({ protocolo: 2, acao: "checkpoint", reserva: preparar.reserva, revisaoEsperada: 0, checkpoint: cp }), /Checkpoint mudou/);
    assert.equal((await f.finalizar(preparar, null, "CONTINUAR", 1)).status, "AGUARDANDO_RETRY");
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
    const executar = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    assert.equal(executar.checkpoint.fase, "EXECUTAR");
    const confirmado = checkpointEtapasV2Schema.parse({ ...executar.checkpoint, fase: "VERIFICAR", ultimaVerificacaoEm: new Date().toISOString(), plano: [{ ...cp.plano[0], estado: "CONFIRMADA", evidencia: "Alvo reaberto e conferido", confirmadoEm: new Date().toISOString() }] });
    await assert.rejects(f.finalizar(executar, confirmado, "SUCESSO"), /fase final/);
    await assert.rejects(f.enviar({ protocolo: 2, acao: "checkpoint", reserva: executar.reserva, revisaoEsperada: executar.revisao, checkpoint: confirmado }), /leitura remota/);
    await f.observar(executar);
    const gravada = await f.enviar({ protocolo: 2, acao: "checkpoint", reserva: executar.reserva, revisaoEsperada: executar.revisao, checkpoint: confirmado });
    assert.equal((await f.finalizar(executar, null, "CONTINUAR", gravada.revisao)).status, "AGUARDANDO_RETRY");
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
    const verificar = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    assert.equal(verificar.checkpoint.fase, "VERIFICAR");
    await assert.rejects(f.finalizar(verificar, verificar.checkpoint, "SUCESSO"), /leitura remota/);
    const estrangeira = await operarFilaV2({ ...f.escopo, aplicativoId: randomUUID() }, { protocolo: 2, acao: "renovar", reserva: verificar.reserva }, db);
    assert.equal(estrangeira, null);
    await f.observar(verificar);
    assert.equal((await f.finalizar(verificar, { ...verificar.checkpoint, ultimaVerificacaoEm: new Date().toISOString() }, "SUCESSO")).status, "CONCLUIDA");
    const salva = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
    assert.equal(salva.status, "CONCLUIDA"); assert.equal(salva.fasesV2, 3);
    assert.equal(checkpointEtapasV2Schema.parse(salva.checkpointV2).plano[0].estado, "CONFIRMADA");
    assert.equal(await db.tentativaAutomatizacao.count({ where: { execucaoId: ex.id } }), 3);
    assert.equal((await lerRecursoBrowser(f.aplicativoId, db)).estado, "LIVRE");
  });

  await t.test("intenção é idempotente e nonce divergente exige quarentena, liberação e retomada do checkpoint novo", async () => {
    const f = await cenario();
    const cp = checkpointEtapasV2Schema.parse({ ...checkpointInicialEtapasV2("HABILIDADE_ETAPAS", new Date()), fase: "EXECUTAR", objetivo: "Executar mutação autorizada",
      criteriosConclusao: ["Resultado remoto salvo"], plano: [etapa("MUTACAO")], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString() });
    const ex = await f.criar("HABILIDADE_ETAPAS", { cp });
    const work = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    const idOperacao = randomUUID();
    const intencao = { protocolo: 2 as const, acao: "intencao" as const, reserva: work.reserva, revisaoEsperada: work.revisao,
      idOperacao, tipo: "EXECUTAR_ETAPA" as const, recurso: { fluxo: "HABILIDADE_ETAPAS" as const, etapaId: cp.plano[0].id, chaveAlvo: cp.plano[0].alvo } };
    await f.enviar(intencao); await f.enviar(intencao);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "INTENCAO" } }), 1);
    await assert.rejects(f.enviar({ ...intencao, recurso: { ...intencao.recurso, chaveAlvo: "outro" } }), ConflitoAutomatizacao);
    await assert.rejects(f.enviar({ ...intencao, idOperacao: randomUUID() }), /intenção em aberto/);
    await f.observar(work);
    assert.equal((await f.finalizar(work, cp, "CONTINUAR", work.revisao, randomUUID())).status, "QUARENTENA");
    assert.equal((await f.reservar()).trabalho, null);
    await assert.rejects(retomarExecucao(f.aplicativoId, ex.id, false, db), /encerrada|quarentena|retomada/);
    const recurso = await lerRecursoBrowser(f.aplicativoId, db);
    await trocarModoBrowser(f.aplicativoId, { modo: "V2", revisao: recurso.revisao, confirmarSemChamadaAtiva: true }, db);
    const bloqueada = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
    assert.equal(bloqueada.status, "BLOQUEADA");
    const reconciliar = checkpointEtapasV2Schema.parse(bloqueada.checkpointV2);
    assert.equal(reconciliar.versao, 2); assert.equal(reconciliar.fase, "PREPARAR");
    assert.equal(reconciliar.reconciliacaoObrigatoria, true); assert.equal(reconciliar.ultimaOperacaoIncerta?.idOperacao, idOperacao);
    assert.deepEqual(reconciliar.plano, cp.plano);
    await retomarExecucao(f.aplicativoId, ex.id, false, db);
    const retomada = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
    assert.equal(retomada.status, "PENDENTE"); assert.equal(retomada.rodada, 2); assert.equal(retomada.fasesV2, 0);
    assert.equal(checkpointEtapasV2Schema.parse(retomada.checkpointV2).ultimaOperacaoIncerta?.idOperacao, idOperacao);
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { status: "BLOQUEADA" } });
    await db.versaoHabilidadeAutomatizacao.create({ data: { aplicativoId: f.aplicativoId, habilidadeId: f.habilidade.id, numero: 2, markdown: "# Instrução atualizada, sem executar" } });
    const sucessora = await retomarExecucao(f.aplicativoId, ex.id, true, db);
    const vinculada = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: sucessora.id } });
    assert.equal(vinculada.origemId, ex.id); assert.equal(vinculada.motor, "V2"); assert.equal(vinculada.fluxo, "HABILIDADE_ETAPAS");
    assert.deepEqual(checkpointEtapasV2Schema.parse(vinculada.checkpointV2).plano, cp.plano);
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } })).status, "SUBSTITUIDA");
  });

  await t.test("nonce de intenção encerrada não recebe ACK nem abre intenção em nova reserva, no fluxo novo e legado", async () => {
    for (const legado of [false, true]) {
      const f = await cenario();
      const inicio = new Date(Date.now() + 3_600_000).toISOString(), fim = new Date(Date.now() + 7_200_000).toISOString();
      const cp = legado ? checkpointV2Schema.parse({ ...checkpointInicialV2(new Date()), fase: "CRIAR", reconciliacaoObrigatoria: false,
        campanha: { id: null, inicio, fim, capacidade: 1 }, fonte: { pagina: 1, paginasLidas: [1], coberturaCompleta: true, esgotada: true },
        candidatos: [{ anuncioId: "100", sku: "SKU-TESTE", variantes: [{ varianteId: "101", sku: "SKU-TESTE-A", saldoFisico: 100, saldoPermitido: 100, precoOriginalCentavos: 1000 }] }], ultimaVerificacaoEm: new Date().toISOString() })
        : checkpointEtapasV2Schema.parse({ ...checkpointInicialEtapasV2("HABILIDADE_ETAPAS", new Date()), fase: "EXECUTAR", objetivo: "Executar somente a mutação autorizada",
          criteriosConclusao: ["Resultado salvo e reaberto"], plano: [etapa("MUTACAO")], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString() });
      const ex = await f.criar(legado ? "SHOPEE_OFERTA_RELAMPAGO" : "HABILIDADE_ETAPAS", { cp });
      const claim = await f.reservar(legado ? [CAPACIDADE_WORKER_V2] : [...CAPACIDADES_CONSUMIDOR_V2]);
      const work = legado ? trabalhoV2Schema.parse(claim.trabalho) : trabalhoEtapasV2Schema.parse(claim.trabalho);
      const idOperacao = randomUUID();
      const intencao: Extract<OperacaoConsumidorV2, { acao: "intencao" }> = legado
        ? { protocolo: 2, acao: "intencao", reserva: work.reserva, revisaoEsperada: work.revisao, idOperacao, tipo: "CRIAR_OFERTA", recurso: { ofertaId: null, inicio, fim, anuncioIds: [] } }
        : { protocolo: 2, acao: "intencao", reserva: work.reserva, revisaoEsperada: work.revisao, idOperacao, tipo: "EXECUTAR_ETAPA", recurso: { fluxo: "HABILIDADE_ETAPAS", etapaId: "conferir-alvo", chaveAlvo: "12345" } };
      assert.deepEqual(await f.enviar(intencao), await f.enviar(intencao));
      await f.enviar({ protocolo: 2, acao: "eventos", reserva: work.reserva, eventos: [
        { tipo: "fase_preparada", fase: work.checkpoint.fase, hashPromptFase: "c".repeat(64) },
        { tipo: "processo_nao_iniciado", processoIniciado: false, motivo: "EXECUTAVEL_AUSENTE" },
      ] });
      const encerrada = await f.enviar({ protocolo: 2, acao: "finalizar", reserva: work.reserva, revisaoEsperada: work.revisao, checkpoint: null,
        desfecho: "FALHA_RECUPERAVEL", resultado: "Executável fictício ausente antes do despacho", resumoWhatsapp: "Execução não iniciada", encerramentoComprovado: true, idOperacao });
      assert.equal(encerrada.status, "AGUARDANDO_RETRY");
      assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } })).intencaoV2, null);
      // Fixture já reconciliada: isola o replay na nova reserva, sem clicar nem
      // acionar subprocesso. O checkpoint, alvo e payload da intenção são iguais.
      await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0), checkpointV2: json({ ...cp, ultimaVerificacaoEm: new Date().toISOString() }) } });
      const novaClaim = await f.reservar(legado ? [CAPACIDADE_WORKER_V2] : [...CAPACIDADES_CONSUMIDOR_V2]);
      const nova = legado ? trabalhoV2Schema.parse(novaClaim.trabalho) : trabalhoEtapasV2Schema.parse(novaClaim.trabalho);
      assert.notEqual(nova.reserva, work.reserva);
      const replay = { ...intencao, reserva: nova.reserva, revisaoEsperada: nova.revisao };
      await assert.rejects(f.enviar(replay), ConflitoAutomatizacao);
      assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } })).intencaoV2, null);
      assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "INTENCAO" } }), 1);
      const atual = { ...replay, idOperacao: randomUUID() };
      assert.deepEqual(await f.enviar(atual), await f.enviar(atual));
      assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "INTENCAO" } }), 2);
    }
  });

  await t.test("duas falhas técnicas permitem reconciliações reais e nova tentativa; a terceira esgota somente o orçamento de falhas", async () => {
    const f = await cenario();
    const cp = checkpointEtapasV2Schema.parse({ ...checkpointInicialEtapasV2("HABILIDADE_ETAPAS", new Date()), fase: "EXECUTAR",
      objetivo: "Executar a mutação após disponibilidade técnica", criteriosConclusao: ["Resultado remoto salvo"], plano: [etapa("MUTACAO")],
      reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString() });
    const ex = await f.criar("HABILIDADE_ETAPAS", { cp });
    // Um histórico anterior sem avanço não pode ser apagado nem incrementado
    // pela mera falha técnica ou sua leitura obrigatória de recuperação.
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { semProgressoV2: 1 } });
    for (let falha = 1; falha <= 3; falha++) {
      const work = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
      assert.equal(work.checkpoint.fase, "EXECUTAR");
      const idOperacao = randomUUID();
      await f.enviar({ protocolo: 2, acao: "intencao", reserva: work.reserva, revisaoEsperada: work.revisao, idOperacao, tipo: "EXECUTAR_ETAPA",
        recurso: { fluxo: "HABILIDADE_ETAPAS", etapaId: cp.plano[0].id, chaveAlvo: cp.plano[0].alvo } });
      await f.enviar({ protocolo: 2, acao: "eventos", reserva: work.reserva, eventos: [
        { tipo: "fase_preparada", fase: "EXECUTAR", hashPromptFase: "d".repeat(64) },
        { tipo: "processo_nao_iniciado", processoIniciado: false, motivo: "EXECUTAVEL_AUSENTE" },
      ] });
      const encerrada = await f.enviar({ protocolo: 2, acao: "finalizar", reserva: work.reserva, revisaoEsperada: work.revisao, checkpoint: null,
        desfecho: "FALHA_RECUPERAVEL", resultado: "Falha técnica simulada antes do despacho", resumoWhatsapp: "Execução não iniciada", encerramentoComprovado: true, idOperacao });
      assert.equal(encerrada.status, falha < 3 ? "AGUARDANDO_RETRY" : "FALHA_FINAL");
      const salva = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
      assert.equal(salva.falhasV2, falha); assert.equal(salva.semProgressoV2, 1); assert.equal(salva.intencaoV2, null);
      if (falha === 3) {
        assert.equal((await f.reservar()).trabalho, null);
        break;
      }
      await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
      const preparar = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
      assert.equal(preparar.checkpoint.fase, "PREPARAR"); assert.equal(preparar.checkpoint.reconciliacaoObrigatoria, true);
      const reconciliado = checkpointEtapasV2Schema.parse({ ...preparar.checkpoint, fase: "EXECUTAR", reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString() });
      assert.equal(hashProgressoEtapasV2(preparar.checkpoint), hashProgressoEtapasV2(reconciliado));
      await assert.rejects(f.enviar({ protocolo: 2, acao: "checkpoint", reserva: preparar.reserva, revisaoEsperada: preparar.revisao, checkpoint: reconciliado }), ConflitoAutomatizacao);
      await f.observar(preparar);
      const persistida = await f.enviar({ protocolo: 2, acao: "checkpoint", reserva: preparar.reserva, revisaoEsperada: preparar.revisao, checkpoint: reconciliado });
      assert.equal((await f.finalizar(preparar, null, "CONTINUAR", persistida.revisao)).status, "AGUARDANDO_RETRY");
      const aposPreparar = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
      assert.equal(aposPreparar.falhasV2, falha); assert.equal(aposPreparar.semProgressoV2, 1);
      assert.equal(aposPreparar.fasesV2, falha * 2);
      await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
    }
    const final = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
    assert.equal(final.fasesV2, 5); assert.equal(final.status, "FALHA_FINAL");
    assert.equal(await db.tentativaAutomatizacao.count({ where: { execucaoId: ex.id } }), 5);
  });

  await t.test("impulsionamento persiste intenção, cronômetro e conclusão sem campos de oferta", async () => {
    const f = await cenario();
    const inicial = checkpointInicialEtapasV2("SHOPEE_IMPULSIONAMENTO", new Date());
    const cp = checkpointEtapasV2Schema.parse({ ...inicial, fase: "EXECUTAR", objetivo: "Impulsionar anúncios com estoque físico no ERP",
      criteriosConclusao: ["Cronômetro conferido depois de reabrir o menu"], plano: [etapa("MUTACAO")], reconciliacaoObrigatoria: false, ultimaVerificacaoEm: new Date().toISOString(),
      impulsionamento: { limite: 4, fonte: { calendario: { origem: "CALENDARIO_DIVULGACAO", mes: Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", month: "numeric" }).format(new Date())), ano: 2026, atualizadoEm: new Date().toISOString() }, pagina: 1, paginasLidas: [1], coberturaCompleta: true, esgotada: true },
        candidatos: [{ sku: "6629-F", estampa: "6629", saldoERP: 30, ordemERP: 0, anuncioId: "12345", estado: "PENDENTE", motivo: null, cronometroSegundos: null, verificadoEm: null }], vagasEsgotadas: false, vagasVerificadasEm: null },
    });
    const ex = await f.criar("SHOPEE_IMPULSIONAMENTO", { cp });
    const work = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    assert.equal(work.fluxo, "SHOPEE_IMPULSIONAMENTO");
    const idOperacao = randomUUID();
    await f.enviar({ protocolo: 2, acao: "intencao", reserva: work.reserva, revisaoEsperada: work.revisao, idOperacao, tipo: "EXECUTAR_ETAPA",
      recurso: { fluxo: "SHOPEE_IMPULSIONAMENTO", etapaId: cp.plano[0].id, chaveAlvo: cp.plano[0].alvo } });
    assert.equal(cp.fluxo, "SHOPEE_IMPULSIONAMENTO");
    if (cp.fluxo !== "SHOPEE_IMPULSIONAMENTO") throw new Error("Fixture de impulsionamento inválida.");
    const agora = new Date().toISOString();
    const confirmado = checkpointEtapasV2Schema.parse({ ...cp, fase: "VERIFICAR", ultimaVerificacaoEm: agora,
      plano: [{ ...cp.plano[0], estado: "CONFIRMADA", evidencia: "Cronômetro próximo de quatro horas após reabrir Mais", confirmadoEm: agora }],
      impulsionamento: { ...cp.impulsionamento, candidatos: [{ ...cp.impulsionamento.candidatos[0], estado: "CONFIRMADO", cronometroSegundos: 14_390, verificadoEm: agora }] },
    });
    await assert.rejects(f.finalizar(work, confirmado, "CONTINUAR", work.revisao, idOperacao), /leitura remota/);
    await f.observar(work);
    assert.equal((await f.finalizar(work, confirmado, "CONTINUAR", work.revisao, idOperacao)).status, "AGUARDANDO_RETRY");
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { disponivelEm: new Date(0) } });
    const verificar = trabalhoEtapasV2Schema.parse((await f.reservar()).trabalho);
    assert.equal(verificar.checkpoint.fase, "VERIFICAR");
    await f.observar(verificar);
    await assert.rejects(f.finalizar(verificar, { ...verificar.checkpoint, ultimaVerificacaoEm: new Date().toISOString() }, "SUCESSO"), /conclusão exige/);
    const final = structuredClone(verificar.checkpoint), lidaEm = new Date().toISOString();
    assert.ok(final.impulsionamento?.verificacaoFinal);
    final.impulsionamento.verificacaoFinal.anuncios.push({ anuncioId: "12345", verificadoEm: lidaEm, cronometroSegundos: 14_300 });
    final.ultimaVerificacaoEm = lidaEm;
    assert.equal((await f.finalizar(verificar, final, "SUCESSO")).status, "CONCLUIDA");
    const salva = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
    const resumo = salva.resumoV2;
    assert.ok(resumo && typeof resumo === "object" && !Array.isArray(resumo));
    assert.equal(resumo.fluxo, "SHOPEE_IMPULSIONAMENTO"); assert.equal(resumo.habilitados, 1); assert.equal(resumo.ofertaId, null);
    assert.equal("campanha" in checkpointEtapasV2Schema.parse(salva.checkpointV2), false);
  });
  await t.test("ofertas por anúncio persiste recibo antes do executor terminar, replay e conclusão sem auditoria global", async () => {
    const c = await cenario();
    const ex = await c.criar(FLUXO_OFERTAS_ANUNCIO);
    assert.equal((await c.reservar()).trabalho, null, "capacidade antiga não reserva contrato novo");
    const reserva = await c.reservar([CAPACIDADE_OFERTAS_ANUNCIO]);
    const w = reserva.trabalho;
    assert.ok(w && "fluxo" in w && w.fluxo === FLUXO_OFERTAS_ANUNCIO);
    let opResultado: OperacaoConsumidorV2 | undefined;
    const resultado = { alvo: alvoOferta(w.checkpoint)!.chave, observadoEm: new Date().toISOString(), situacao: "PERIODOS", motivo: "NENHUM",
      periodos: [], pagina: 1, paginaConcluida: true, posicao: null, fonteEsgotada: null, candidatos: null, ofertaId: null, anuncioId: null, variantes: null,
      todasVariantesConferidas: false, statusAgendado: false, listaReconsultada: true, cursorPreparacao: null, submetido: false };
    const ack = await consumirOfertaAnuncio({ trabalho: w, signal: new AbortController().signal,
      api: async op => { if (op.acao === "resultado_oferta") opResultado = op; return operarFilaV2(c.escopo, op, db); },
      executar: async o => {
        const itemId = "a".repeat(64);
        o.onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId });
        o.onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId });
        await o.registrarResultado(resultado);
        const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
        assert.equal(salvo.status, "EM_EXECUCAO"); assert.equal(salvo.revisaoCheckpoint, 1);
        assert.equal((await c.enviar(opResultado!)).revisao, 1, "replay idempotente com revisão anterior");
        assert.ok(opResultado?.acao === "resultado_oferta");
        await assert.rejects(c.enviar({ ...opResultado, observacao: { ...opResultado.observacao, listaReconsultada: false } }));
        o.onEvento({ tipo: "turno_concluido" }); return resultado;
      } });
    assert.equal(ack?.status, "CONCLUIDA");
    assert.equal((await db.recursoBrowserAutomatizacao.findUniqueOrThrow({ where: { aplicativoId: c.aplicativoId } })).estado, "LIVRE");
  });

  await t.test("ofertas mantém orçamento global e não despacha depois de 100 fases ou duas horas", async () => {
    for (const limite of ["fases", "tempo"]) {
      const c = await cenario(), ex = await c.criar(FLUXO_OFERTAS_ANUNCIO, { cp: inicialOfertas(new Date()) });
      await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: limite === "fases" ? { fasesV2: 100 } : { iniciadaV2: new Date(Date.now() - 7_200_001) } });
      assert.equal((await c.reservar([CAPACIDADE_OFERTAS_ANUNCIO])).trabalho, null);
      const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
      assert.equal(salvo.status, "FALHA_FINAL");
      assert.equal((await db.recursoBrowserAutomatizacao.findUniqueOrThrow({ where: { aplicativoId: c.aplicativoId } })).estado, "LIVRE");
    }
  });

  await t.test("ofertas confirma um anúncio, preserva prova na interrupção e não repete submissão", async () => {
    for (const interromper of [false, true]) {
      const c = await cenario(), agora = new Date();
      let cp = inicialOfertas(agora);
      const observar = (entrada: Record<string, unknown>) => resultadoOfertaSchema.parse({ alvo: alvoOferta(cp)!.chave, observadoEm: new Date().toISOString(), situacao: "PERIODOS", motivo: "NENHUM",
        periodos: null, pagina: null, paginaConcluida: null, posicao: null, fonteEsgotada: null, candidatos: null, ofertaId: null, anuncioId: null, variantes: null,
        todasVariantesConferidas: false, statusAgendado: false, listaReconsultada: false, cursorPreparacao: null, submetido: false, ...entrada });
      const aplicar = (entrada: Record<string, unknown>) => { cp = aplicarOferta(cp, alvoOferta(cp)!, observar(entrada), new Date()).checkpoint; };
      const variante = { varianteId: "100", sku: "SKU-100", elegivel: true, precoOriginalCentavos: 1000, precoOfertaCentavos: 850, saldoPermitido: 500, estoqueCampanha: 100, habilitada: true, compraSemLimite: true };
      aplicar({ periodos: [{ inicio: new Date(agora.getTime()+3_600_000).toISOString(), fim: new Date(agora.getTime()+7_200_000).toISOString(), capacidade: 1, ofertaId: null, origem: "VAGA", anunciosExistentes: [] }], pagina: 1, paginaConcluida: true, listaReconsultada: true });
      aplicar({ situacao: "PREPARADO", candidatos: [{ anuncioId: "10", sku: "SKU", saldoERP: 2, ordemERP: 0, variantes: [variante] }], pagina: 1, posicao: 1, paginaConcluida: false, fonteEsgotada: false });
      aplicar({ situacao: "CAMPANHA", ofertaId: "900", statusAgendado: true, listaReconsultada: true });
      const ex = await c.criar(FLUXO_OFERTAS_ANUNCIO, { cp });
      const w = (await c.reservar([CAPACIDADE_OFERTAS_ANUNCIO])).trabalho;
      assert.ok(w && "fluxo" in w && w.fluxo === FLUXO_OFERTAS_ANUNCIO);
      const r = observar({ situacao: "CONFIRMADO", ofertaId: "900", anuncioId: "10", variantes: [variante], todasVariantesConferidas: true, statusAgendado: true, listaReconsultada: true, submetido: true });
      let intencaoVista = false;
      const ack = await consumirOfertaAnuncio({ trabalho: w, signal: new AbortController().signal, api: op => operarFilaV2(c.escopo, op, db), executar: async o => {
        const antes = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
        intencaoVista = !!antes.intencaoV2;
        for (const ferramenta of ["browser_click", "browser_snapshot"] as const) {
          const itemId = createHash("sha256").update(ferramenta).digest("hex");
          o.onEvento({ tipo: "ferramenta_iniciada", ferramenta, itemId });
          o.onEvento({ tipo: "ferramenta_concluida", ferramenta, itemId });
        }
        await o.registrarResultado(r);
        if (interromper) throw new Error("interrupção simulada");
        o.onEvento({ tipo: "turno_concluido" }); return r;
      } });
      assert.ok(intencaoVista, "intenção deve existir antes da chamada comercial");
      assert.equal(ack?.status, interromper ? "QUARENTENA" : "CONCLUIDA");
      const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
      assert.equal(checkpointOfertasSchema.parse(salvo.checkpointV2).periodos[0].confirmados, 1);
      assert.equal((await c.reservar([CAPACIDADE_OFERTAS_ANUNCIO])).trabalho, null);
    }
  });

  await t.test("fonte ERP limita página, isola aplicativo, preserva estoque e reaproveita recibo da reserva", async () => {
    await memory.exec(`CREATE TABLE produtos(id uuid PRIMARY KEY, aplicativo_id uuid, sku text, titulo text, ativo boolean);
      CREATE TABLE calendario_evento_produtos(aplicativo_id uuid,produto_id uuid,evento_id text);
      CREATE TABLE movimentacoes_estoque(id uuid PRIMARY KEY,aplicativo_id uuid,produto_id uuid,tipo_movimento text,quantidade int,created_at timestamptz);
      CREATE TABLE produto_olist(id uuid,produto_id uuid,titulo_final text,updated_at timestamptz);`);
    const c = await cenario(), outro = await cenario(), agora = new Date();
    let cp = inicialOfertas(agora);
    const periodo = { inicio: new Date(agora.getTime()+3_600_000).toISOString(), fim: new Date(agora.getTime()+7_200_000).toISOString(), capacidade: 20, ofertaId: null, origem: "VAGA", anunciosExistentes: [] };
    cp = aplicarOferta(cp, alvoOferta(cp)!, resultadoOfertaSchema.parse({ alvo: "periodos:1", observadoEm: agora.toISOString(), situacao: "PERIODOS", motivo: "NENHUM", periodos: [periodo], pagina: 1, paginaConcluida: true, posicao: null, fonteEsgotada: null, candidatos: null, ofertaId: null, anuncioId: null, variantes: null, todasVariantesConferidas: false, statusAgendado: false, listaReconsultada: true, cursorPreparacao: null, submetido: false }), agora).checkpoint;
    const evento = eventosParaDivulgar({ mes: cp.contexto.mesFonte, regiao: "Nacional", pagina: 0 })[0].id;
    for (const app of [c.aplicativoId, outro.aplicativoId]) for (let i=0;i<22;i++) {
      const id = randomUUID();
      await memory.query('INSERT INTO produtos VALUES ($1,$2,$3,$4,true)',[id,app,`${app===c.aplicativoId ? "PROPRIO" : "OUTRO"}-${i}`,"Produto"]);
      await memory.query('INSERT INTO calendario_evento_produtos VALUES ($1,$2,$3)',[app,id,evento]);
      await memory.query("INSERT INTO movimentacoes_estoque VALUES ($1,$2,$3,'entrada',2,now()-interval '1 minute')",[randomUUID(),app,id]);
    }
    const execFonte = await c.criar(FLUXO_OFERTAS_ANUNCIO,{cp});
    await db.eventoAutomatizacaoV2.create({data:{aplicativoId:c.aplicativoId,execucaoId:execFonte.id,tipo:"RESULTADO_OFERTA",idOperacao:`oferta:${randomUUID()}`,dados:{observacao:{situacao:"PREPARADO",candidatos:[{sku:"PROPRIO-0",anuncioId:"123456"}]}}}});
    const w=(await c.reservar([CAPACIDADE_OFERTAS_ANUNCIO])).trabalho; assert.ok(w);
    const op={protocolo:2 as const,acao:"fonte_oferta" as const,reserva:w.reserva,revisaoEsperada:w.revisao};
    const fonte=respostaFonteOfertasSchema.parse(await operarFilaV2(c.escopo,op,db));
    assert.equal(fonte.fonte.produtos.length,20); assert.equal(fonte.fonte.temMais,true);
    assert.equal(fonte.fonte.produtos.find(p=>p.sku==="PROPRIO-0")?.anuncioId,"123456");
    assert.ok(fonte.fonte.produtos.every(p=>p.sku.startsWith("PROPRIO-")&&p.saldoERP===2));
    assert.equal(await operarFilaV2(outro.escopo,op,db),null);
    const inventado = resultadoOfertaSchema.parse({ alvo: alvoOferta(cp)!.chave, observadoEm: new Date().toISOString(), situacao: "PREPARADO", motivo: "NENHUM", periodos: null, pagina: 1, paginaConcluida: false, posicao: 1, fonteEsgotada: false,
      candidatos: [{ anuncioId: "10", sku: "OUTRO-0", saldoERP: 2, ordemERP: 0, variantes: [{ varianteId: "1", sku: "V-1", elegivel: true, precoOriginalCentavos: 1000, saldoPermitido: 100, precoOfertaCentavos: 850, estoqueCampanha: 100, habilitada: true, compraSemLimite: true }] }],
      ofertaId: null, anuncioId: null, variantes: null, todasVariantesConferidas: false, statusAgendado: false, listaReconsultada: false, cursorPreparacao: null, submetido: false });
    await assert.rejects(operarFilaV2(c.escopo,{protocolo:2,acao:"resultado_oferta",reserva:w.reserva,revisaoEsperada:w.revisao,idOperacao:null,observacao:inventado},db),/fonte ERP/);
    await memory.exec('DELETE FROM produtos');
    assert.deepEqual(await operarFilaV2(c.escopo,op,db),fonte,"mesma reserva reaproveita a leitura persistida");
    const vazio=await cenario();await vazio.criar(FLUXO_OFERTAS_ANUNCIO,{cp});
    const wVazio=(await vazio.reservar([CAPACIDADE_OFERTAS_ANUNCIO])).trabalho;assert.ok(wVazio);
    const fVazia=respostaFonteOfertasSchema.parse(await operarFilaV2(vazio.escopo,{...op,reserva:wVazio.reserva,revisaoEsperada:wVazio.revisao},db));
    assert.equal(fVazia.fonte.produtos.length,0);
    const semTrabalho={...inventado,candidatos:[],posicao:0,paginaConcluida:true,fonteEsgotada:true};
    const recibo=await operarFilaV2(vazio.escopo,{protocolo:2,acao:"resultado_oferta",reserva:wVazio.reserva,revisaoEsperada:wVazio.revisao,idOperacao:null,observacao:semTrabalho},db);
    assert.ok(recibo && "ok" in recibo && recibo.ok,"fonte vazia comprovada no servidor dispensa snapshot do navegador");
  });

});
