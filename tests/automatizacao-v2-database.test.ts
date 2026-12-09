import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { criarPostgresMemoria } from "./helpers/postgres-memoria";
import { checkpointV2Schema, operacaoIncertaV2Schema, resumoV2Schema, tamanhoPersistenciaCheckpointV2, type CheckpointV2, type OperacaoWorkerV2 } from "../src/lib/automatizacao/protocolo-v2";
import { tamanhoCheckpointJsonbV2 } from "../src/lib/automatizacao/tamanho-checkpoint-v2";
import { checkpointComOrcamentoJsonbV2, checkpointComTamanhoJsonbV2, checkpointGrandeV2 } from "./helpers/checkpoint-v2-grande";

test("V2: PostgreSQL isolado preserva V1, lease exclusiva, checkpoint CAS e linhagem", { timeout: 30_000 }, async (t) => {
  const require = createRequire(import.meta.url);
  const dev = createRequire(createRequire(require.resolve("prisma/package.json")).resolve("@prisma/dev"));
  const { PGLiteSocketServer } = dev("@electric-sql/pglite-socket") as { PGLiteSocketServer: new (o: { db: unknown; path: string }) => { start(): Promise<void>; stop(): Promise<void>; addEventListener(type: string, f: (e: Event) => void): void } };
  const memory = criarPostgresMemoria(), dir = await mkdtemp("/private/tmp/automatizacao-v2-");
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
  await memory.exec(await readFile("prisma/migrations/20261209160000_cancelamento_preparacao_v2/migration.sql", "utf8"));
  const server = new PGLiteSocketServer({ db: memory, path: join(dir, ".s.PGSQL.5432") });
  await Promise.race([server.start(), new Promise<never>((_, reject) => server.addEventListener("error", () => reject(new Error("Socket local indisponível."))))]);
  const db = new PrismaClient({ adapter: new PrismaPg({ host: dir, port: 5432, user: "postgres", database: "postgres", max: 1, options: "-c timezone=UTC" }) });
  Object.assign(globalThis, { prisma: db });
  t.after(async () => { Reflect.deleteProperty(globalThis, "prisma"); await db.$disconnect(); await server.stop(); await memory.close(); await rm(dir, { recursive: true, force: true }); });
  const { operarFilaV2 } = await import("../src/lib/automatizacao/fila-v2");
  const { operarFila } = await import("../src/lib/automatizacao/fila");
  const { lerRecursoBrowser, trocarModoBrowser } = await import("../src/lib/automatizacao/recurso-browser");
  const { retomarExecucao } = await import("../src/lib/automatizacao/retomada-execucao");
  const app = randomUUID(), outro = randomUUID();
  await db.$executeRaw`INSERT INTO aplicativo(id) VALUES (${app}::uuid),(${outro}::uuid)`;
  const hab = await db.habilidadeAutomatizacao.create({ data: { aplicativoId: app, nome: "Teste etapas" }, select: { id: true } });
  const versao = await db.versaoHabilidadeAutomatizacao.create({ data: { aplicativoId: app, habilidadeId: hab.id, numero: 1, markdown: "# Teste isolado" }, select: { id: true } });
  const rotina1 = await db.rotinaAutomatizacao.create({ data: { aplicativoId: app, habilidadeId: hab.id, nome: "Legada", horarios: [] }, select: { id: true } });
  const rotina2 = await db.rotinaAutomatizacao.create({ data: { aplicativoId: app, habilidadeId: hab.id, nome: "Etapas", horarios: [], motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO" }, select: { id: true } });
  const ex1 = await db.execucaoAutomatizacao.create({ data: { aplicativoId: app, rotinaId: rotina1.id, versaoId: versao.id, previstoEm: new Date() } });
  const ex2 = await db.execucaoAutomatizacao.create({ data: { aplicativoId: app, rotinaId: rotina2.id, versaoId: versao.id, previstoEm: new Date(), motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO" } });
  const escopo = { id: "worker-test", aplicativoId: app };
  const reservar = () => operarFilaV2(escopo, { protocolo: 2, acao: "reservar", capacidades: ["ofertas-shopee.etapas.v2"], workerBuild: "test.1", cli: "0.1" }, db);
  await t.test("default e opt-in: V2 não reserva sem modo; V1 nunca consome V2", async () => {
    assert.equal(ex1.motor, "V1");
    assert.equal((await reservar())?.trabalho, null);
    assert.deepEqual(await lerRecursoBrowser(app, db), { modo: "V1", estado: "LIVRE", revisao: 0, motivo: null, execucaoId: null });
    await trocarModoBrowser(app, { modo: "V2", revisao: 0, confirmarSemChamadaAtiva: true }, db);
    assert.equal((await operarFila(escopo, { acao: "reservar" }))?.trabalho, null);
  });
  const claim = await reservar();
  assert.ok(claim?.trabalho);
  const work = claim.trabalho;
  let cp: CheckpointV2 = structuredClone(work.checkpoint);
  await t.test("um perfil: dois claims e outro aplicativo não disputam a chamada", async () => {
    assert.equal(work.execucaoId, ex2.id);
    assert.equal((await reservar())?.trabalho, null);
    assert.equal(await operarFilaV2({ ...escopo, aplicativoId: outro }, { protocolo: 2, acao: "renovar", reserva: work.reserva }, db), null);
    await assert.rejects(trocarModoBrowser(app, { modo: "V1", revisao: (await lerRecursoBrowser(app, db)).revisao, confirmarSemChamadaAtiva: true }, db), /reserva vigente/);
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex1.id } })).status, "PENDENTE");
  });
  await t.test("CAS e intenção durável antes do efeito, sem repetição", async () => {
    cp = checkpointV2Schema.parse({ ...cp, fase: "CRIAR", reconciliacaoObrigatoria: false,
      campanha: { ...cp.campanha, inicio: new Date(Date.now() + 3_600_000).toISOString(), fim: new Date(Date.now() + 7_200_000).toISOString() },
      fonte: { ...cp.fonte, paginasLidas: [1], esgotada: true, coberturaCompleta: true }, candidatos: [{ anuncioId: "100", sku: "SKU-A", variantes: [{ varianteId: "101", sku: "SKU-A-A", saldoFisico: 100, saldoPermitido: 100, precoOriginalCentavos: 1000 }] }],
    });
    const op = { protocolo: 2 as const, acao: "checkpoint" as const, reserva: work.reserva, revisaoEsperada: 0, checkpoint: cp };
    const gravada = await operarFilaV2(escopo, op, db);
    assert.ok(gravada && "revisao" in gravada); assert.equal(gravada.revisao, 1);
    await assert.rejects(operarFilaV2(escopo, op, db), /Checkpoint mudou/);
    const intencaoNaPreparacao = { protocolo: 2 as const, acao: "intencao" as const, reserva: work.reserva, revisaoEsperada: 1, idOperacao: randomUUID(), tipo: "CRIAR_OFERTA" as const,
      recurso: { ofertaId: null, inicio: cp.campanha.inicio!, fim: cp.campanha.fim!, anuncioIds: [] } };
    await assert.rejects(operarFilaV2(escopo, intencaoNaPreparacao, db), /fase/);
    const preparada = await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: work.reserva, revisaoEsperada: 1, desfecho: "CONTINUAR", checkpoint: null, resultado: "Seleção preparada; criação pendente.", resumoWhatsapp: "Shopee: criação pendente.", encerramentoComprovado: true, idOperacao: null }, db);
    assert.ok(preparada && "status" in preparada); assert.equal(preparada.status, "AGUARDANDO_RETRY");
    await db.execucaoAutomatizacao.update({ where: { id: ex2.id }, data: { disponivelEm: new Date(0) } });
    const criacao = await reservar(); assert.ok(criacao?.trabalho); const cw = criacao.trabalho;
    assert.equal(cw.execucaoId, ex2.id); assert.equal(cw.checkpoint.fase, "CRIAR"); assert.notEqual(cw.reserva, work.reserva);
    const intencao = { ...intencaoNaPreparacao, reserva: cw.reserva, revisaoEsperada: cw.revisao };
    await operarFilaV2(escopo, intencao, db); await operarFilaV2(escopo, intencao, db);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex2.id, tipo: "INTENCAO" } }), 1);
    await assert.rejects(operarFilaV2(escopo, { ...intencao, idOperacao: randomUUID() }, db), /intenção em aberto/);
    cp = { ...cp, fase: "PREENCHER", campanha: { ...cp.campanha, id: "200" } };
    await operarFilaV2(escopo, { protocolo: 2, acao: "eventos", reserva: cw.reserva, eventos: [{ tipo: "turno_concluido" }] }, db);
    const fim = { protocolo: 2 as const, acao: "finalizar" as const, reserva: cw.reserva, revisaoEsperada: cw.revisao, desfecho: "CONTINUAR" as const,
      resultado: "Cabeçalho salvo; continuar preenchimento.", resumoWhatsapp: "Shopee: preenchimento pendente.", checkpoint: cp, encerramentoComprovado: true, idOperacao: intencao.idOperacao };
    const final = await operarFilaV2(escopo, fim, db);
    assert.ok(final && "status" in final); assert.equal(final.status, "AGUARDANDO_RETRY");
    assert.deepEqual(await operarFilaV2(escopo, fim, db), final);
    const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex2.id } });
    assert.equal(salvo.falhasV2, 0); assert.equal(salvo.semProgressoV2, 0); assert.equal(salvo.intencaoV2, null);
  });
  await t.test("lease vencida vira quarentena, nunca libera pelo relógio", async () => {
    await db.execucaoAutomatizacao.update({ where: { id: ex2.id }, data: { disponivelEm: new Date(0) } });
    const rodada = await reservar(); assert.ok(rodada?.trabalho);
    await db.recursoBrowserAutomatizacao.update({ where: { aplicativoId: app }, data: { reservaAte: new Date(0) } });
    assert.equal((await lerRecursoBrowser(app, db)).estado, "QUARENTENA");
    assert.equal((await reservar())?.trabalho, null);
    assert.equal((await db.recursoBrowserAutomatizacao.findUniqueOrThrow({ where: { aplicativoId: app } })).estado, "QUARENTENA");
    assert.equal(await operarFilaV2(escopo, { protocolo: 2, acao: "renovar", reserva: rodada.trabalho.reserva }, db), null);
    await db.execucaoAutomatizacao.update({ where: { id: ex2.id }, data: { reservaAte: new Date(0) } });
    const estado = await lerRecursoBrowser(app, db);
    await trocarModoBrowser(app, { modo: "V2", revisao: estado.revisao, confirmarSemChamadaAtiva: true }, db);
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex2.id } })).status, "BLOQUEADA");
  });
  await t.test("aplicar atual cria sucessora idempotente e preserva ocorrência e campanha", async () => {
    await db.versaoHabilidadeAutomatizacao.create({ data: { aplicativoId: app, habilidadeId: hab.id, numero: 2, markdown: "# Nova versão" } });
    const next = await retomarExecucao(app, ex2.id, true, db);
    assert.deepEqual(await retomarExecucao(app, ex2.id, true, db), { id: next.id, situacao: "EXISTENTE" });
    const original = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex2.id } });
    const sucessora = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: next.id } });
    assert.equal(original.status, "SUBSTITUIDA"); assert.equal(sucessora.origemId, ex2.id); assert.equal(sucessora.motor, "V2");
    assert.equal(sucessora.previstoEm.toISOString(), original.previstoEm.toISOString());
    assert.equal(checkpointV2Schema.parse(sucessora.checkpointV2).campanha.id, "200");
    assert.equal(checkpointV2Schema.parse(sucessora.checkpointV2).reconciliacaoObrigatoria, true);
    await assert.rejects(retomarExecucao(app, ex2.id, false, db), /substituída/);
    await assert.rejects(retomarExecucao(outro, next.id, true, db), /indisponível/);
    await assert.rejects(db.$transaction((tx) => tx.eventoAutomatizacaoV2.create({ data: { aplicativoId: outro, execucaoId: next.id, tipo: "FORA", dados: {} } })), /Foreign key|constraint/);
  });
  await t.test("RLS e projeção: tabelas novas sem grants públicos", async () => {
    for (const tabela of ["automatizacao_recurso_browser", "automatizacao_evento_v2"]) {
      const rls = await db.$queryRaw<{ relrowsecurity: boolean }[]>`SELECT relrowsecurity FROM pg_class WHERE relname=${tabela}`;
      assert.equal(rls[0].relrowsecurity, true);
      const grant = await db.$queryRaw<{ ok: boolean }[]>`SELECT has_table_privilege('authenticated',${tabela},'SELECT,INSERT,UPDATE,DELETE') AS ok`;
      assert.equal(grant[0].ok, false);
    }
  });
  let sucessoraId = (await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex2.id } })).substituidaPorId!;
  await t.test("timeout com intenção abre quarentena imediatamente e retomada reconcilia", async () => {
    const rodada = await reservar(); assert.ok(rodada?.trabalho);
    const w = rodada.trabalho;
    const preparado = checkpointV2Schema.parse({ ...w.checkpoint, fase: "PREENCHER", reconciliacaoObrigatoria: false });
    await operarFilaV2(escopo, { protocolo: 2, acao: "checkpoint", reserva: w.reserva, revisaoEsperada: w.revisao, checkpoint: preparado }, db);
    const leitura = await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: w.reserva, revisaoEsperada: w.revisao + 1, desfecho: "CONTINUAR", checkpoint: null, resultado: "Período e alvo reconciliados; preenchimento pendente.", resumoWhatsapp: "Shopee: preenchimento pendente.", encerramentoComprovado: true, idOperacao: null }, db);
    assert.ok(leitura && "status" in leitura); assert.equal(leitura.status, "AGUARDANDO_RETRY");
    await db.execucaoAutomatizacao.update({ where: { id: sucessoraId }, data: { disponivelEm: new Date(0) } });
    const preenchimento = await reservar(); assert.ok(preenchimento?.trabalho); const pw = preenchimento.trabalho;
    assert.equal(pw.execucaoId, sucessoraId); assert.equal(pw.checkpoint.fase, "PREENCHER"); assert.notEqual(pw.reserva, w.reserva);
    const idOperacao = randomUUID();
    await operarFilaV2(escopo, { protocolo: 2, acao: "intencao", reserva: pw.reserva, revisaoEsperada: pw.revisao, idOperacao, tipo: "PREENCHER_LOTE", recurso: { ofertaId: preparado.campanha.id, inicio: preparado.campanha.inicio!, fim: preparado.campanha.fim!, anuncioIds: ["100"] } }, db);
    const fechada = await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: pw.reserva, revisaoEsperada: pw.revisao, desfecho: "INCERTA", resultado: "Timeout; efeito remoto desconhecido.", resumoWhatsapp: "Shopee: efeito desconhecido.", checkpoint: null, encerramentoComprovado: false, idOperacao }, db);
    assert.ok(fechada && "status" in fechada); assert.equal(fechada.status, "QUARENTENA");
    assert.equal((await reservar())?.trabalho, null);
    await trocarModoBrowser(app, { modo: "V2", revisao: (await lerRecursoBrowser(app, db)).revisao, confirmarSemChamadaAtiva: true }, db);
    const depois = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: sucessoraId } });
    assert.equal(depois.intencaoV2, null);
    const reconciliar = checkpointV2Schema.parse(depois.checkpointV2);
    assert.equal(reconciliar.fase, "PREPARAR"); assert.equal(reconciliar.reconciliacaoObrigatoria, true);
    assert.equal(reconciliar.ultimaOperacaoIncerta?.idOperacao, idOperacao);
    await retomarExecucao(app, sucessoraId, false, db);
  });
  await t.test("duas continuações sem progresso não avançam por trocar apenas fase", async () => {
    for (let i = 0; i < 2; i++) {
      await db.execucaoAutomatizacao.update({ where: { id: sucessoraId }, data: { disponivelEm: new Date(0) } });
      const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho;
      const proximo = { ...w.checkpoint, fase: i === 0 ? "PREENCHER" as const : "PREPARAR" as const };
      const r = await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: w.reserva, revisaoEsperada: w.revisao, desfecho: "CONTINUAR", resultado: "Sem novos anúncios, páginas ou variantes.", resumoWhatsapp: "Shopee: sem avanço.", checkpoint: proximo, encerramentoComprovado: true, idOperacao: null }, db);
      assert.ok(r && "status" in r); assert.equal(r.status, i === 0 ? "AGUARDANDO_RETRY" : "FALHA_FINAL");
    }
    assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: sucessoraId } })).falhasV2, 0);
  });
  await t.test("falhas recuperáveis têm backoff e teto de três tentativas", async () => {
    sucessoraId = (await retomarExecucao(app, sucessoraId, true, db)).id;
    for (let i = 0; i < 3; i++) {
      await db.execucaoAutomatizacao.update({ where: { id: sucessoraId }, data: { disponivelEm: new Date(0) } });
      const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho;
      const r = await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: w.reserva, revisaoEsperada: w.revisao, desfecho: "FALHA_RECUPERAVEL", resultado: "Leitura temporariamente indisponível.", resumoWhatsapp: "Shopee: falha de leitura.", checkpoint: null, encerramentoComprovado: true, idOperacao: null }, db);
      assert.ok(r && "status" in r); assert.equal(r.status, i < 2 ? "AGUARDANDO_RETRY" : "FALHA_FINAL");
      const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: sucessoraId } });
      assert.equal(salvo.falhasV2, i + 1); assert.equal(checkpointV2Schema.parse(salvo.checkpointV2).fase, "PREPARAR");
      assert.ok(salvo.disponivelEm.getTime() > Date.now() + 20_000);
    }
  });
  await t.test("conclusão exige fase final, snapshot da fase e verificação recente", async () => {
    sucessoraId = (await retomarExecucao(app, sucessoraId, true, db)).id;
    const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho;
    const instante = new Date().toISOString();
    const verificado = checkpointV2Schema.parse({ ...w.checkpoint, fase: "VERIFICAR", reconciliacaoObrigatoria: false, ultimaOperacaoIncerta: null, ultimaVerificacaoEm: instante,
      anunciosConfirmados: [{ anuncioId: "100", verificadoEm: instante, variantes: [{ varianteId: "101", precoOriginalCentavos: 1000, precoOfertaCentavos: 850, estoqueCampanha: 100, habilitada: true, compraSemLimite: true }] }],
      observacoesRemotas: [{ anuncioId: "100", verificadoEm: instante, estado: "CONFIRMADO", motivo: null }],
    });
    const fim = { protocolo: 2 as const, acao: "finalizar" as const, reserva: w.reserva, revisaoEsperada: w.revisao, desfecho: "SUCESSO" as const, resultado: "Oferta reaberta e verificada.", resumoWhatsapp: "Shopee: oferta conferida.", checkpoint: verificado, encerramentoComprovado: true, idOperacao: null };
    await assert.rejects(operarFilaV2(escopo, fim, db), /fase final/);
    await operarFilaV2(escopo, { protocolo: 2, acao: "eventos", reserva: w.reserva, eventos: [
      { tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "a".repeat(64) },
      { tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "a".repeat(64) },
      { tipo: "turno_concluido" },
    ] }, db);
    await operarFilaV2(escopo, { protocolo: 2, acao: "checkpoint", reserva: w.reserva, revisaoEsperada: w.revisao, checkpoint: verificado }, db);
    const preparada = await operarFilaV2(escopo, { ...fim, revisaoEsperada: w.revisao + 1, desfecho: "CONTINUAR", checkpoint: null }, db);
    assert.ok(preparada && "status" in preparada); assert.equal(preparada.status, "AGUARDANDO_RETRY");
    const antiga = new Date(Date.now() - 600_000).toISOString();
    const checkpointAntigo = { ...verificado, ultimaVerificacaoEm: antiga,
      anunciosConfirmados: verificado.anunciosConfirmados.map(a => ({ ...a, verificadoEm: antiga })),
      observacoesRemotas: verificado.observacoesRemotas.map(a => ({ ...a, verificadoEm: antiga })),
    };
    // A observação já estava antiga antes desta reserva: não há regressão de timestamp.
    await db.execucaoAutomatizacao.update({ where: { id: sucessoraId }, data: { checkpointV2: checkpointAntigo, disponivelEm: new Date(0) } });
    const verificacao = await reservar(); assert.ok(verificacao?.trabalho); const vw = verificacao.trabalho;
    assert.equal(vw.execucaoId, sucessoraId); assert.equal(vw.checkpoint.fase, "VERIFICAR"); assert.notEqual(vw.reserva, w.reserva);
    const finalizarVerificacao = { ...fim, reserva: vw.reserva, revisaoEsperada: vw.revisao, checkpoint: vw.checkpoint };
    await assert.rejects(operarFilaV2(escopo, finalizarVerificacao, db), /snapshot|leitura remota/);
    await operarFilaV2(escopo, { protocolo: 2, acao: "eventos", reserva: vw.reserva, eventos: [
      { tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "3".repeat(64) },
      { tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "3".repeat(64) }, { tipo: "turno_concluido" },
    ] }, db);
    await assert.rejects(operarFilaV2(escopo, finalizarVerificacao, db), /verificação remota atual/);
    const instanteAtual = new Date().toISOString();
    const checkpointAtual = { ...vw.checkpoint, ultimaVerificacaoEm: instanteAtual,
      anunciosConfirmados: vw.checkpoint.anunciosConfirmados.map(a => ({ ...a, verificadoEm: instanteAtual })),
      observacoesRemotas: vw.checkpoint.observacoesRemotas.map(a => ({ ...a, verificadoEm: instanteAtual })),
    };
    const salvo = await operarFilaV2(escopo, { ...finalizarVerificacao, checkpoint: checkpointAtual }, db);
    assert.ok(salvo && "status" in salvo); assert.equal(salvo.status, "CONCLUIDA");
  });
  await t.test("metadados de ferramenta em voo impedem liberar recurso mesmo com flag true", async () => {
    const nova = await db.execucaoAutomatizacao.create({ data: { aplicativoId: app, rotinaId: rotina2.id, versaoId: versao.id, previstoEm: new Date(), motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO" } });
    const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho;
    assert.equal(w.execucaoId, nova.id);
    await operarFilaV2(escopo, { protocolo: 2, acao: "eventos", reserva: w.reserva, eventos: [{ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "b".repeat(64) }] }, db);
    const fim = await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: w.reserva, revisaoEsperada: w.revisao, desfecho: "FALHA_RECUPERAVEL", resultado: "Falha de leitura.", resumoWhatsapp: "Shopee: leitura pendente.", checkpoint: null, encerramentoComprovado: true, idOperacao: null }, db);
    assert.ok(fim && "status" in fim); assert.equal(fim.status, "QUARENTENA");
  });
  await t.test("retomada humana abre nova rodada limitada e preserva a janela comercial", async () => {
    const estado = await lerRecursoBrowser(app, db); assert.equal(estado.estado, "QUARENTENA");
    await trocarModoBrowser(app, { modo: "V2", revisao: estado.revisao, confirmarSemChamadaAtiva: true }, db);
    const ex = await db.execucaoAutomatizacao.findFirstOrThrow({ where: { aplicativoId: app, rotinaId: rotina2.id, status: "BLOQUEADA" }, orderBy: { previstoEm: "desc" } });
    const cp = checkpointV2Schema.parse(ex.checkpointV2);
    const ancorado = { ...cp, campanha: { ...cp.campanha, inicio: new Date(Date.now() + 3_600_000).toISOString(), fim: new Date(Date.now() + 7_200_000).toISOString() } };
    await db.execucaoAutomatizacao.update({ where: { id: ex.id }, data: { fasesV2: 100, falhasV2: 3, semProgressoV2: 2, iniciadaV2: new Date(Date.now() - 10_800_000), checkpointV2: ancorado } });
    await retomarExecucao(app, ex.id, false, db);
    const reaberta = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: ex.id } });
    assert.equal(reaberta.fasesV2, 0); assert.equal(reaberta.iniciadaV2, null); assert.equal(reaberta.falhasV2, 0);
    const retomada = checkpointV2Schema.parse(reaberta.checkpointV2);
    assert.deepEqual(retomada.contexto, cp.contexto); assert.deepEqual(retomada.campanha, ancorado.campanha); assert.equal(retomada.reconciliacaoObrigatoria, true);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: ex.id, tipo: "RODADA_MANUAL" } }), 1);
    const nova = await reservar(); assert.ok(nova?.trabalho); assert.equal(nova.trabalho.execucaoId, ex.id);
  });
  await t.test("pré-despacho comprovado encerra intenção; ausência ou contradição mantém quarentena", async () => {
    const ativa = await db.execucaoAutomatizacao.findFirstOrThrow({ where: { aplicativoId: app, status: "EM_EXECUCAO", motor: "V2" } });
    await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: ativa.reserva!, revisaoEsperada: ativa.revisaoCheckpoint, desfecho: "FALHA_FINAL", resultado: "Fixture encerrada.", resumoWhatsapp: "Shopee: fixture encerrada.", checkpoint: null, encerramentoComprovado: true, idOperacao: null }, db);
    for (const caso of ["temporaria", "configuracao", "prazo", "sem_preparo", "com_provider"] as const) {
      const preparada = checkpointV2Schema.parse({ ...work.checkpoint, fase: "CRIAR", reconciliacaoObrigatoria: false,
        campanha: { ...work.checkpoint.campanha, inicio: new Date(Date.now() + 3_600_000).toISOString(), fim: new Date(Date.now() + 7_200_000).toISOString() },
        fonte: { pagina: 1, paginasLidas: [1], coberturaCompleta: true, esgotada: true },
        candidatos: [{ anuncioId: "100", sku: "SKU-A", variantes: [{ varianteId: "101", sku: "SKU-A-A", saldoFisico: 100, saldoPermitido: 100, precoOriginalCentavos: 1000 }] }],
      });
      const nova = await db.execucaoAutomatizacao.create({ data: { aplicativoId: app, rotinaId: rotina2.id, versaoId: versao.id, previstoEm: new Date(), motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO", checkpointV2: preparada } });
      const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho;
      assert.equal(w.execucaoId, nova.id); assert.equal(w.checkpoint.fase, "CRIAR");
      const idOperacao = randomUUID();
      await operarFilaV2(escopo, { protocolo: 2, acao: "intencao", reserva: w.reserva, revisaoEsperada: w.revisao, idOperacao, tipo: "CRIAR_OFERTA", recurso: { ofertaId: null, inicio: preparada.campanha.inicio!, fim: preparada.campanha.fim!, anuncioIds: [] } }, db);
      if (caso !== "sem_preparo") await operarFilaV2(escopo, { protocolo: 2, acao: "eventos", reserva: w.reserva, eventos: [{ tipo: "fase_preparada", fase: "CRIAR", hashPromptFase: "c".repeat(64) }] }, db);
      await operarFilaV2(escopo, { protocolo: 2, acao: "eventos", reserva: w.reserva, eventos: [{ tipo: "processo_nao_iniciado", processoIniciado: false, motivo: caso === "prazo" ? "PRAZO_ESGOTADO_ANTES_DESPACHO" : caso === "configuracao" ? "EXECUTAVEL_AUSENTE" : "INICIALIZACAO_FALHOU" }] }, db);
      if (caso === "com_provider") await operarFilaV2(escopo, { protocolo: 2, acao: "eventos", reserva: w.reserva, eventos: [{ tipo: "turno_concluido" }] }, db);
      const fim = await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: w.reserva, revisaoEsperada: w.revisao, desfecho: caso === "configuracao" || caso === "prazo" ? "FALHA_FINAL" : "FALHA_RECUPERAVEL", resultado: "CLI não iniciou.", resumoWhatsapp: "Shopee: CLI não iniciou.", checkpoint: null, encerramentoComprovado: true, idOperacao }, db);
      assert.ok(fim && "status" in fim);
      assert.equal(fim.status, caso === "temporaria" ? "AGUARDANDO_RETRY" : caso === "configuracao" || caso === "prazo" ? "FALHA_FINAL" : "QUARENTENA");
      const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } });
      assert.equal(salvo.intencaoV2 === null, caso === "temporaria" || caso === "configuracao" || caso === "prazo");
      if (fim.status === "QUARENTENA") {
        const estado = await lerRecursoBrowser(app, db);
        await trocarModoBrowser(app, { modo: "V2", revisao: estado.revisao, confirmarSemChamadaAtiva: true }, db);
      } else if (fim.status === "AGUARDANDO_RETRY") await db.execucaoAutomatizacao.update({ where: { id: nova.id }, data: { status: "FALHA_FINAL" } });
    }
  });
  await t.test("anúncio legado confirmado é reconciliado, reparado no mesmo lote e verificado sem perder histórico", async () => {
    const { consumirFaseWorkerV2 } = await import("../src/lib/automatizacao/worker-v2");
    const instanteHistorico = new Date(Date.now() - 60_000).toISOString();
    const legado = { ...work.checkpoint, fase: "PREENCHER" as const, reconciliacaoObrigatoria: false,
      campanha: { id: "400", inicio: new Date(Date.now() + 3_600_000).toISOString(), fim: new Date(Date.now() + 7_200_000).toISOString(), capacidade: 1 },
      fonte: { pagina: 1, paginasLidas: [1], coberturaCompleta: true, esgotada: true },
      candidatos: [{ anuncioId: "100", sku: "SKU-A", variantes: [{ varianteId: "101", sku: "SKU-A-A", saldoFisico: 100, saldoPermitido: 100, precoOriginalCentavos: 1000 }] }],
      anunciosConfirmados: [{ anuncioId: "100", verificadoEm: instanteHistorico, variantes: [{ varianteId: "101", precoOriginalCentavos: 1000, precoOfertaCentavos: 850, estoqueCampanha: 100, habilitada: true, compraSemLimite: true }] }],
      ultimaVerificacaoEm: instanteHistorico,
    };
    // A versão anterior persistia confirmação, mas não observação remota atual.
    Reflect.deleteProperty(legado, "observacoesRemotas");
    const nova = await db.execucaoAutomatizacao.create({ data: { aplicativoId: app, rotinaId: rotina2.id, versaoId: versao.id, previstoEm: new Date(), motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO", checkpointV2: legado } });
    const fases: string[] = [];
    for (let indice = 0; indice < 3; indice++) {
      await db.execucaoAutomatizacao.update({ where: { id: nova.id }, data: { disponivelEm: new Date(0) } });
      const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho;
      assert.equal(w.execucaoId, nova.id);
      const resultado = await consumirFaseWorkerV2({ trabalho: w, signal: new AbortController().signal,
        api: op => operarFilaV2(escopo, op, db),
        executar: async ({ trabalho, prompt, onEvento }) => {
          const atual = structuredClone(trabalho.checkpoint); fases.push(atual.fase);
          const instante = new Date().toISOString();
          if (indice === 0) {
            assert.equal(atual.fase, "PREPARAR");
            assert.equal((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } })).intencaoV2, null);
            atual.observacoesRemotas = [{ anuncioId: "100", verificadoEm: instante, estado: "PENDENTE", motivo: "DESABILITADO" }];
            atual.candidatos = atual.candidatos.map(a => ({ ...a, variantes: a.variantes.map(v => ({ ...v, saldoFisico: 50, precoOriginalCentavos: 1200 })) }));
            atual.reconciliacaoObrigatoria = false; atual.fase = "PREENCHER";
          } else {
            if (indice === 1) {
              assert.equal(atual.fase, "PREENCHER");
              assert.match(prompt, /LOTE AUTORIZADO: \["100"\]/);
              const intencao = operacaoIncertaV2Schema.parse((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } })).intencaoV2);
              assert.equal(intencao.tipo, "PREENCHER_LOTE"); assert.deepEqual(intencao.recurso.anuncioIds, ["100"]); assert.equal(intencao.recurso.ofertaId, "400");
            }
            atual.anunciosConfirmados = atual.anunciosConfirmados.map(a => ({ ...a, verificadoEm: instante,
              variantes: a.variantes.map(v => ({ ...v, precoOriginalCentavos: 1200, precoOfertaCentavos: 1020, estoqueCampanha: 50 })),
            }));
            atual.observacoesRemotas = [{ anuncioId: "100", verificadoEm: instante, estado: "CONFIRMADO", motivo: null }];
            atual.fase = "VERIFICAR";
          }
          atual.ultimaVerificacaoEm = instante;
          onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "e".repeat(64) });
          onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "e".repeat(64) });
          onEvento({ tipo: "turno_concluido" });
          return { desfecho: indice === 2 ? "SUCESSO" : "CONTINUAR", checkpoint: atual, formularioSalvo: true, resultado: "Estado remoto reconciliado e salvo.", resumoWhatsapp: "Shopee: estado conferido.", evidencia: null };
        },
      });
      assert.equal(resultado?.status, indice === 2 ? "CONCLUIDA" : "AGUARDANDO_RETRY");
      const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } });
      const checkpoint = checkpointV2Schema.parse(salvo.checkpointV2);
      assert.equal(checkpoint.anunciosConfirmados.length, 1); assert.equal(checkpoint.anunciosConfirmados[0].anuncioId, "100");
      assert.deepEqual(checkpoint.anunciosConfirmados[0].variantes, indice === 0 ? legado.anunciosConfirmados[0].variantes :
        legado.anunciosConfirmados[0].variantes.map(v => ({ ...v, precoOriginalCentavos: 1200, precoOfertaCentavos: 1020, estoqueCampanha: 50 })));
      assert.equal(checkpoint.candidatos[0].variantes[0].saldoFisico, 50);
      assert.equal(checkpoint.candidatos[0].variantes[0].precoOriginalCentavos, 1200);
      assert.equal(checkpoint.campanha.id, "400");
      assert.equal(resumoV2Schema.parse(salvo.resumoV2).habilitados, indice === 0 ? 0 : 1);
      assert.equal(salvo.intencaoV2, null);
    }
    assert.deepEqual(fases, ["PREPARAR", "PREENCHER", "VERIFICAR"]);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: nova.id, tipo: "INTENCAO" } }), 1);
  });
  await t.test("reconciliação exige snapshot atual e expiração da leitura não relaxa o lote do reparo", async () => {
    const instanteHistorico = new Date(Date.now() - 60_000).toISOString();
    const inicial = checkpointV2Schema.parse({ ...work.checkpoint, fase: "PREPARAR", reconciliacaoObrigatoria: false,
      campanha: { id: "500", inicio: new Date(Date.now() + 3_600_000).toISOString(), fim: new Date(Date.now() + 7_200_000).toISOString(), capacidade: 2 },
      fonte: { pagina: 1, paginasLidas: [1], coberturaCompleta: true, esgotada: true },
      candidatos: ["100", "200"].map(anuncioId => ({ anuncioId, sku: `SKU-${anuncioId}`, variantes: [{ varianteId: `${anuncioId}1`, sku: `SKU-${anuncioId}-A`, saldoFisico: 100, saldoPermitido: 100, precoOriginalCentavos: 1000 }] })),
      anunciosConfirmados: ["100", "200"].map(anuncioId => ({ anuncioId, verificadoEm: instanteHistorico, variantes: [{ varianteId: `${anuncioId}1`, precoOriginalCentavos: 1000, precoOfertaCentavos: 850, estoqueCampanha: 100, habilitada: true, compraSemLimite: true }] })),
      observacoesRemotas: ["100", "200"].map(anuncioId => ({ anuncioId, verificadoEm: instanteHistorico, estado: "CONFIRMADO", motivo: null })),
      ultimaVerificacaoEm: instanteHistorico,
    });
    const nova = await db.execucaoAutomatizacao.create({ data: { aplicativoId: app, rotinaId: rotina2.id, versaoId: versao.id, previstoEm: new Date(), motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO", checkpointV2: inicial } });
    const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho; assert.equal(w.execucaoId, nova.id);
    const instante = new Date().toISOString();
    const pendente = checkpointV2Schema.parse({ ...w.checkpoint, fase: "PREENCHER", ultimaVerificacaoEm: instante,
      observacoesRemotas: w.checkpoint.observacoesRemotas.map(a => a.anuncioId === "100" ? { ...a, verificadoEm: instante, estado: "PENDENTE", motivo: "INCOMPLETO" } : a),
    });
    const reconciliar = { protocolo: 2 as const, acao: "checkpoint" as const, reserva: w.reserva, revisaoEsperada: w.revisao, checkpoint: pendente };
    await assert.rejects(operarFilaV2(escopo, reconciliar, db), /snapshot|leitura remota/);
    await db.eventoAutomatizacaoV2.create({ data: { aplicativoId: app, execucaoId: nova.id, reserva: randomUUID(), tipo: "FERRAMENTA", dados: { tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "f".repeat(64) } } });
    await assert.rejects(operarFilaV2(escopo, reconciliar, db), /snapshot|leitura remota/);
    await operarFilaV2(escopo, { protocolo: 2, acao: "eventos", reserva: w.reserva, eventos: [
      { tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "1".repeat(64) },
      { tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "1".repeat(64) }, { tipo: "turno_concluido" },
    ] }, db);
    await operarFilaV2(escopo, reconciliar, db);
    const proximo = await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: w.reserva, revisaoEsperada: w.revisao + 1, desfecho: "CONTINUAR", checkpoint: null, resultado: "Anúncio incompleto reconciliado.", resumoWhatsapp: "Shopee: reparo pendente.", encerramentoComprovado: true, idOperacao: null }, db);
    assert.ok(proximo && "status" in proximo); assert.equal(proximo.status, "AGUARDANDO_RETRY");
    await db.execucaoAutomatizacao.update({ where: { id: nova.id }, data: { disponivelEm: new Date(0) } });
    const reparo = await reservar(); assert.ok(reparo?.trabalho); const rw = reparo.trabalho; assert.equal(rw.checkpoint.fase, "PREENCHER");
    const idOperacao = randomUUID();
    await operarFilaV2(escopo, { protocolo: 2, acao: "intencao", reserva: rw.reserva, revisaoEsperada: rw.revisao, idOperacao, tipo: "PREENCHER_LOTE", recurso: { ofertaId: "500", inicio: rw.checkpoint.campanha.inicio!, fim: rw.checkpoint.campanha.fim!, anuncioIds: ["100"] } }, db);
    await operarFilaV2(escopo, { protocolo: 2, acao: "eventos", reserva: rw.reserva, eventos: [
      { tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "2".repeat(64) },
      { tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "2".repeat(64) }, { tipo: "turno_concluido" },
    ] }, db);
    const instanteReparo = new Date().toISOString();
    for (const alterarHistorico of [false, true]) {
      const foraLote = checkpointV2Schema.parse({ ...rw.checkpoint,
        anunciosConfirmados: rw.checkpoint.anunciosConfirmados.map(a => alterarHistorico && a.anuncioId === "200" ? { ...a, verificadoEm: instanteReparo } : a),
        observacoesRemotas: rw.checkpoint.observacoesRemotas.map(a => a.anuncioId === "200" ? { ...a, verificadoEm: instanteReparo, estado: alterarHistorico ? "CONFIRMADO" : "PENDENTE", motivo: alterarHistorico ? null : "DIVERGENTE" } : a),
      });
      await assert.rejects(operarFilaV2(escopo, { protocolo: 2, acao: "checkpoint", reserva: rw.reserva, revisaoEsperada: rw.revisao, checkpoint: foraLote }, db), /lote|intenção/);
    }
    // Simula a leitura vencendo depois da intenção, mantendo a fase ancorada em PREENCHER.
    const recuarLeitura = (instante: string) => new Date(new Date(instante).getTime() - 600_000).toISOString();
    const expirado = checkpointV2Schema.parse({ ...rw.checkpoint,
      ultimaVerificacaoEm: rw.checkpoint.ultimaVerificacaoEm && recuarLeitura(rw.checkpoint.ultimaVerificacaoEm),
      anunciosConfirmados: rw.checkpoint.anunciosConfirmados.map(a => ({ ...a, verificadoEm: recuarLeitura(a.verificadoEm) })),
      observacoesRemotas: rw.checkpoint.observacoesRemotas.map(a => ({ ...a, verificadoEm: recuarLeitura(a.verificadoEm) })),
    });
    await db.execucaoAutomatizacao.update({ where: { id: nova.id }, data: { checkpointV2: expirado } });
    const aposExpirar = checkpointV2Schema.parse({ ...expirado,
      anunciosConfirmados: expirado.anunciosConfirmados.map(a => a.anuncioId === "200" ? { ...a, verificadoEm: instanteReparo } : a),
      observacoesRemotas: expirado.observacoesRemotas.map(a => a.anuncioId === "200" ? { ...a, verificadoEm: instanteReparo } : a),
    });
    await assert.rejects(operarFilaV2(escopo, { protocolo: 2, acao: "checkpoint", reserva: rw.reserva, revisaoEsperada: rw.revisao, checkpoint: aposExpirar }, db), /lote|intenção/);
    const encerrada = await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: rw.reserva, revisaoEsperada: rw.revisao, desfecho: "FALHA_FINAL", checkpoint: null, resultado: "Fixture de rejeições encerrada.", resumoWhatsapp: "Shopee: fixture encerrada.", encerramentoComprovado: true, idOperacao }, db);
    assert.ok(encerrada && "status" in encerrada); assert.equal(encerrada.status, "FALHA_FINAL");
    assert.deepEqual(checkpointV2Schema.parse((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } })).checkpointV2).anunciosConfirmados, expirado.anunciosConfirmados);
  });
  await t.test("renovar somente timestamps da leitura não reinicia o teto de fases sem progresso", async () => {
    const { consumirFaseWorkerV2 } = await import("../src/lib/automatizacao/worker-v2");
    const instanteHistorico = new Date(Date.now() - 60_000).toISOString();
    const inicial = checkpointV2Schema.parse({ ...work.checkpoint, fase: "VERIFICAR", reconciliacaoObrigatoria: false,
      campanha: { id: "600", inicio: new Date(Date.now() + 3_600_000).toISOString(), fim: new Date(Date.now() + 7_200_000).toISOString(), capacidade: 1 },
      fonte: { pagina: 1, paginasLidas: [1], coberturaCompleta: true, esgotada: true },
      candidatos: [{ anuncioId: "100", sku: "SKU-A", variantes: [{ varianteId: "101", sku: "SKU-A-A", saldoFisico: 100, saldoPermitido: 100, precoOriginalCentavos: 1000 }] }],
      anunciosConfirmados: [{ anuncioId: "100", verificadoEm: instanteHistorico, variantes: [{ varianteId: "101", precoOriginalCentavos: 1000, precoOfertaCentavos: 850, estoqueCampanha: 100, habilitada: true, compraSemLimite: true }] }],
      observacoesRemotas: [{ anuncioId: "100", verificadoEm: instanteHistorico, estado: "CONFIRMADO", motivo: null }],
      ultimaVerificacaoEm: instanteHistorico,
    });
    const nova = await db.execucaoAutomatizacao.create({ data: { aplicativoId: app, rotinaId: rotina2.id, versaoId: versao.id, previstoEm: new Date(), motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO", checkpointV2: inicial } });
    const hashes: string[] = [];
    let invocacoes = 0;
    for (let indice = 0; indice < 2; indice++) {
      await db.execucaoAutomatizacao.update({ where: { id: nova.id }, data: { disponivelEm: new Date(0) } });
      const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho;
      assert.equal(w.execucaoId, nova.id); assert.equal(w.checkpoint.fase, "VERIFICAR");
      const resultado = await consumirFaseWorkerV2({ trabalho: w, signal: new AbortController().signal,
        api: op => operarFilaV2(escopo, op, db),
        executar: async ({ trabalho, onEvento }) => {
          invocacoes++;
          const instanteAtual = new Date().toISOString();
          const atual = { ...trabalho.checkpoint, ultimaVerificacaoEm: instanteAtual,
            anunciosConfirmados: trabalho.checkpoint.anunciosConfirmados.map(a => ({ ...a, verificadoEm: instanteAtual })),
            observacoesRemotas: trabalho.checkpoint.observacoesRemotas.map(a => ({ ...a, verificadoEm: instanteAtual })),
          };
          onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "4".repeat(64) });
          onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "4".repeat(64) });
          onEvento({ tipo: "turno_concluido" });
          return { desfecho: "CONTINUAR", checkpoint: atual, formularioSalvo: true, resultado: "Mesmos anúncios e parâmetros; leitura renovada.", resumoWhatsapp: "Shopee: leitura renovada sem avanço.", evidencia: null };
        },
      });
      assert.equal(resultado?.status, indice === 0 ? "AGUARDANDO_RETRY" : "FALHA_FINAL");
      const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } });
      assert.equal(salvo.semProgressoV2, indice + 1);
      assert.ok(salvo.hashInicioV2); hashes.push(salvo.hashInicioV2);
      const checkpoint = checkpointV2Schema.parse(salvo.checkpointV2);
      assert.deepEqual(checkpoint.anunciosConfirmados[0].variantes, inicial.anunciosConfirmados[0].variantes);
      assert.ok(new Date(checkpoint.observacoesRemotas[0].verificadoEm) > new Date(instanteHistorico));
      assert.equal(checkpoint.observacoesRemotas[0].estado, "CONFIRMADO");
    }
    assert.equal(invocacoes, 2); assert.equal(new Set(hashes).size, 1);
  });
  await t.test("contrato mede JSONB e reserva recuperação ao salvar progresso no teto após o reparo", async () => {
    const { consumirFaseWorkerV2 } = await import("../src/lib/automatizacao/worker-v2");
    const instante = new Date().toISOString();
    const base = checkpointGrandeV2(45);
    base.contexto = structuredClone(work.checkpoint.contexto);
    base.campanha = { ...base.campanha, id: "700", inicio: new Date(Date.now() + 3_600_000).toISOString(), fim: new Date(Date.now() + 7_200_000).toISOString() };
    base.anunciosConfirmados = base.anunciosConfirmados.map(a => ({ ...a, verificadoEm: instante }));
    base.observacoesRemotas = base.observacoesRemotas.map(a => ({ ...a, verificadoEm: instante }));
    base.ultimaVerificacaoEm = instante;
    const depois = checkpointComOrcamentoJsonbV2(256_000, base);
    const antes = structuredClone(depois);
    antes.fase = "PREENCHER";
    const antiga = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    antes.anunciosConfirmados[0].verificadoEm = antiga;
    antes.observacoesRemotas[0] = { ...antes.observacoesRemotas[0], verificadoEm: antiga, estado: "PENDENTE", motivo: "DESABILITADO" };
    assert.equal(tamanhoPersistenciaCheckpointV2(antes), 256_000);
    assert.equal(checkpointV2Schema.safeParse(antes).success, true);
    assert.equal(checkpointV2Schema.safeParse(depois).success, true);
    const nova = await db.execucaoAutomatizacao.create({ data: { aplicativoId: app, rotinaId: rotina2.id, versaoId: versao.id, previstoEm: new Date(), motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO", checkpointV2: antes } });
    const compacto = checkpointGrandeV2();
    const excedido = checkpointComTamanhoJsonbV2(256_001, base);
    const semMargem = checkpointComOrcamentoJsonbV2(256_001, base);
    assert.equal(tamanhoPersistenciaCheckpointV2(semMargem), 256_001);
    assert.ok(tamanhoCheckpointJsonbV2(semMargem) < 256_000);
    assert.equal(checkpointV2Schema.safeParse(semMargem).success, false);
    assert.equal(Buffer.byteLength(JSON.stringify(compacto)), 244_971);
    for (const [checkpoint, aceito] of [[compacto, false], [excedido, false], [antes, true], [depois, true]] as const) {
      const { rows } = await memory.query<{ bytes: number }>("SELECT octet_length($1::jsonb::text) AS bytes", [JSON.stringify(checkpoint)]);
      assert.equal(rows[0].bytes, tamanhoCheckpointJsonbV2(checkpoint));
      assert.equal(checkpointV2Schema.safeParse(checkpoint).success, aceito);
      if (!aceito) await assert.rejects(memory.query("UPDATE public.automatizacao_execucao SET \"checkpointV2\"=$1::jsonb WHERE id=$2::uuid", [JSON.stringify(checkpoint), nova.id]), error =>
        error instanceof Error && "code" in error && error.code === "23514" && /automatizacao_checkpoint_limite/.test(error.message));
    }
    assert.equal(tamanhoCheckpointJsonbV2(compacto), 267_376);
    let invocacoes = 0;
    for (const fase of ["PREENCHER", "VERIFICAR"] as const) {
      await db.execucaoAutomatizacao.update({ where: { id: nova.id }, data: { disponivelEm: new Date(0) } });
      const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho;
      assert.equal(w.execucaoId, nova.id); assert.equal(w.checkpoint.fase, fase);
      const resultado = await consumirFaseWorkerV2({ trabalho: w, signal: new AbortController().signal,
        api: op => operarFilaV2(escopo, op, db),
        executar: async ({ trabalho, onEvento, prompt }) => {
          invocacoes++;
          assert.equal(tamanhoPersistenciaCheckpointV2(trabalho.checkpoint), 256_000);
          if (fase === "PREENCHER") {
            assert.match(prompt, /LOTE AUTORIZADO: \["100"\]/);
            const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } });
            assert.deepEqual(operacaoIncertaV2Schema.parse(salvo.intencaoV2).recurso.anuncioIds, ["100"]);
          }
          onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "5".repeat(64) });
          onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "5".repeat(64) });
          onEvento({ tipo: "turno_concluido" });
          return { desfecho: fase === "PREENCHER" ? "CONTINUAR" : "SUCESSO", checkpoint: depois, formularioSalvo: true, resultado: "Progresso salvo no teto do checkpoint.", resumoWhatsapp: "Shopee: progresso salvo e conferido.", evidencia: null };
        },
      });
      assert.equal(resultado?.status, fase === "PREENCHER" ? "AGUARDANDO_RETRY" : "CONCLUIDA");
      const salvo = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } });
      const checkpoint = checkpointV2Schema.parse(salvo.checkpointV2);
      assert.equal(checkpoint.observacoesRemotas[0].estado, "CONFIRMADO"); assert.equal(salvo.intencaoV2, null);
      assert.deepEqual(checkpoint.anunciosConfirmados, depois.anunciosConfirmados);
      const { rows } = await memory.query<{ bytes: number }>("SELECT octet_length(\"checkpointV2\"::text) AS bytes FROM public.automatizacao_execucao WHERE id=$1::uuid", [nova.id]);
      assert.equal(rows[0].bytes, tamanhoCheckpointJsonbV2(depois));
      assert.ok(rows[0].bytes < 256_000);
      assert.equal(tamanhoPersistenciaCheckpointV2(checkpoint), 256_000);
    }
    assert.equal(invocacoes, 2);
  });
  await t.test("margem do checkpoint permite interromper criação, arquivar intenção e retomar sem 23514", async () => {
    const { consumirFaseWorkerV2 } = await import("../src/lib/automatizacao/worker-v2");
    const base = checkpointGrandeV2(50);
    base.contexto = structuredClone(work.checkpoint.contexto);
    base.fase = "CRIAR";
    base.campanha = { ...base.campanha, id: null, inicio: new Date(Date.now() + 3_600_000).toISOString(), fim: new Date(Date.now() + 7_200_000).toISOString() };
    base.anunciosConfirmados = []; base.observacoesRemotas = []; base.ultimaVerificacaoEm = null;
    const preparado = checkpointComOrcamentoJsonbV2(256_000, base);
    assert.equal(tamanhoPersistenciaCheckpointV2(preparado), 256_000);
    assert.equal(checkpointV2Schema.safeParse(preparado).success, true);
    const nova = await db.execucaoAutomatizacao.create({ data: { aplicativoId: app, rotinaId: rotina2.id, versaoId: versao.id, previstoEm: new Date(), motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO", checkpointV2: preparado } });
    const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho;
    assert.equal(w.execucaoId, nova.id); assert.equal(w.checkpoint.fase, "CRIAR");
    let invocacoes = 0;
    const resultado = await consumirFaseWorkerV2({ trabalho: w, signal: new AbortController().signal,
      api: op => operarFilaV2(escopo, op, db),
      executar: async ({ onEvento }) => {
        invocacoes++;
        onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_click", itemId: "6".repeat(64) });
        throw new Error("Interrupção simulada após iniciar ação remota.");
      },
    });
    assert.equal(invocacoes, 1); assert.equal(resultado?.status, "QUARENTENA");
    const incerta = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } });
    const intencao = operacaoIncertaV2Schema.parse(incerta.intencaoV2);
    assert.equal(intencao.tipo, "CRIAR_OFERTA");
    const checkpointIncerto = checkpointV2Schema.parse(incerta.checkpointV2);
    assert.equal(checkpointIncerto.fase, "PREPARAR"); assert.equal(checkpointIncerto.reconciliacaoObrigatoria, true);
    assert.deepEqual(checkpointIncerto.candidatos, preparado.candidatos);
    assert.ok(tamanhoCheckpointJsonbV2(checkpointIncerto) <= 256_000);
    await trocarModoBrowser(app, { modo: "V2", revisao: (await lerRecursoBrowser(app, db)).revisao, confirmarSemChamadaAtiva: true }, db);
    const liberada = await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } });
    assert.equal(liberada.status, "BLOQUEADA"); assert.equal(liberada.intencaoV2, null);
    const reconciliar = checkpointV2Schema.parse(liberada.checkpointV2);
    assert.deepEqual(reconciliar.ultimaOperacaoIncerta, intencao);
    assert.deepEqual(reconciliar.candidatos, preparado.candidatos);
    assert.ok(tamanhoCheckpointJsonbV2(reconciliar) <= 256_000);
    assert.equal(await db.eventoAutomatizacaoV2.count({ where: { execucaoId: nova.id, tipo: "INTENCAO_ARQUIVADA_POR_OPERADOR" } }), 1);
    await retomarExecucao(app, nova.id, false, db);
    const retomada = await reservar(); assert.ok(retomada?.trabalho); const rw = retomada.trabalho;
    assert.equal(rw.execucaoId, nova.id); assert.equal(rw.checkpoint.fase, "PREPARAR");
    assert.deepEqual(rw.checkpoint.ultimaOperacaoIncerta, intencao);
    const { rows } = await memory.query<{ bytes: number }>("SELECT octet_length(\"checkpointV2\"::text) AS bytes FROM public.automatizacao_execucao WHERE id=$1::uuid", [nova.id]);
    assert.equal(rows[0].bytes, tamanhoCheckpointJsonbV2(rw.checkpoint)); assert.ok(rows[0].bytes <= 256_000);
    const encerrada = await operarFilaV2(escopo, { protocolo: 2, acao: "finalizar", reserva: rw.reserva, revisaoEsperada: rw.revisao, desfecho: "FALHA_FINAL", checkpoint: null, resultado: "Fixture de recuperação encerrada.", resumoWhatsapp: "Shopee: fixture encerrada.", encerramentoComprovado: true, idOperacao: null }, db);
    assert.ok(encerrada && "status" in encerrada); assert.equal(encerrada.status, "FALHA_FINAL");
  });
  await t.test("consumidor e fila reais percorrem quatro fases e notificam apenas a conclusão", async () => {
    const { consumirFaseWorkerV2 } = await import("../src/lib/automatizacao/worker-v2");
    await db.$executeRaw`UPDATE aplicativo SET whatsapp='5531999999999' WHERE id=${app}::uuid`;
    const nova = await db.execucaoAutomatizacao.create({ data: { aplicativoId: app, rotinaId: rotina2.id, versaoId: versao.id, previstoEm: new Date(), motor: "V2", fluxo: "SHOPEE_OFERTA_RELAMPAGO" } });
    const finais: OperacaoWorkerV2[] = [], fases: string[] = [];
    for (let indice = 0; indice < 4; indice++) {
      await db.execucaoAutomatizacao.update({ where: { id: nova.id }, data: { disponivelEm: new Date(0) } });
      const rodada = await reservar(); assert.ok(rodada?.trabalho); const w = rodada.trabalho;
      const resultado = await consumirFaseWorkerV2({ trabalho: w, signal: new AbortController().signal,
        api: async (op) => { if (op.acao === "finalizar") finais.push(op); return operarFilaV2(escopo, op, db); },
        executar: async ({ trabalho, prompt, onEvento }) => {
          const cp = structuredClone(trabalho.checkpoint); fases.push(cp.fase);
          const hash = createHash("sha256").update(prompt).digest("hex");
          assert.equal(await db.eventoAutomatizacaoV2.count({ where: { reserva: trabalho.reserva, dados: { path: ["hashPromptFase"], equals: hash } } }), 1);
          if (cp.fase === "CRIAR" || cp.fase === "PREENCHER") assert.ok((await db.execucaoAutomatizacao.findUniqueOrThrow({ where: { id: nova.id } })).intencaoV2);
          const instante = new Date().toISOString();
          if (cp.fase === "PREPARAR") {
            cp.campanha.inicio = new Date(Date.now() + 3_600_000).toISOString(); cp.campanha.fim = new Date(Date.now() + 7_200_000).toISOString();
            cp.candidatos = [{ anuncioId: "100", sku: "SKU-A", variantes: [{ varianteId: "101", sku: "SKU-A-A", saldoFisico: 100, saldoPermitido: 100, precoOriginalCentavos: 1000 }] }];
            cp.fonte = { pagina: 1, paginasLidas: [1], coberturaCompleta: true, esgotada: true };
            cp.fase = "CRIAR"; cp.reconciliacaoObrigatoria = false;
          } else if (cp.fase === "CRIAR") { cp.campanha.id = "300"; cp.fase = "PREENCHER"; }
          else {
            cp.anunciosConfirmados = [{ anuncioId: "100", verificadoEm: instante, variantes: [{ varianteId: "101", precoOriginalCentavos: 1000, precoOfertaCentavos: 850, estoqueCampanha: 100, habilitada: true, compraSemLimite: true }] }];
            cp.observacoesRemotas = [{ anuncioId: "100", verificadoEm: instante, estado: "CONFIRMADO", motivo: null }];
            cp.ultimaVerificacaoEm = instante; cp.fase = "VERIFICAR";
          }
          onEvento({ tipo: "ferramenta_iniciada", ferramenta: "browser_snapshot", itemId: "d".repeat(64) });
          onEvento({ tipo: "ferramenta_concluida", ferramenta: "browser_snapshot", itemId: "d".repeat(64), duracaoMs: 10 });
          onEvento({ tipo: "turno_concluido" });
          return { desfecho: indice === 3 ? "SUCESSO" : "CONTINUAR", checkpoint: cp, formularioSalvo: true, resultado: "Estado salvo e conferido.", resumoWhatsapp: "Shopee: oferta conferida.", evidencia: null };
        },
      });
      assert.equal(resultado?.status, indice === 3 ? "CONCLUIDA" : "AGUARDANDO_RETRY");
      assert.equal(await db.avisoAutomatizacao.count(), indice === 3 ? 1 : 0);
    }
    assert.deepEqual(fases, ["PREPARAR", "CRIAR", "PREENCHER", "VERIFICAR"]);
    await operarFilaV2(escopo, finais.at(-1)!, db);
    assert.equal(await db.avisoAutomatizacao.count(), 1); assert.equal(await db.notification.count(), 1);
  });
});

test("credencial V1 autentica V2; credencial exclusiva V2 não autentica V1", async () => {
  const { autenticarWorker } = await import("../src/lib/automatizacao/autenticar-worker");
  const anterior = process.env.AUTOMATIZACAO_WORKERS;
  const token = "token-ficticio", credencial = { id: "test", aplicativoId: randomUUID(), tokenSha256: createHash("sha256").update(token).digest("hex") };
  try {
    const request = new Request("https://erp.test", { headers: { authorization: `Bearer ${token}` } });
    process.env.AUTOMATIZACAO_WORKERS = JSON.stringify([credencial]);
    assert.ok(autenticarWorker(request, "V1")); assert.ok(autenticarWorker(request, "V2"));
    process.env.AUTOMATIZACAO_WORKERS = JSON.stringify([{ ...credencial, motores: ["V2"] }]);
    assert.ok(autenticarWorker(request, "V2")); assert.equal(autenticarWorker(request, "V1"), null);
  } finally { if (anterior === undefined) delete process.env.AUTOMATIZACAO_WORKERS; else process.env.AUTOMATIZACAO_WORKERS = anterior; }
});
