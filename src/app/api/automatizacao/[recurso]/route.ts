import { FLUXO_OFERTAS_ANUNCIO, inicialOfertas } from "@/lib/automatizacao/ofertas-anuncio-v2";
import { cancelarExecucao } from "@/lib/automatizacao/cancelamento";
import { registrarSolicitacaoManual } from "@/lib/automatizacao/solicitacao-manual";
import { conflitoHorarios } from "@/lib/automatizacao/conflito-horarios";
import { horariosSchema } from "@/lib/automatizacao/contrato";
import { revisaoRotina } from "@/lib/automatizacao/revisao-rotina";
import { lerCorpoLimitado } from "@/lib/ler-corpo-limitado";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { habilidadeSchema, rotinaSchema, statusExecucao } from "@/lib/automatizacao/contrato";
import { aplicativoTemJob, CHAVES_JOB } from "@/lib/aplicativo-jobs";
import { normalizarDestinatariosWhatsapp } from "@/lib/notification";
import { ConflitoAutomatizacao, lerRecursoBrowser, trocarModoBrowser } from "@/lib/automatizacao/recurso-browser";
import { retomarExecucao } from "@/lib/automatizacao/retomada-execucao";
import { iniciarConfiguracaoAtual } from "@/lib/automatizacao/iniciar-configuracao-atual";
import { conflitoTesteRotinaSchema, iniciarConfiguracaoAtualSchema, type ConflitoTesteRotina } from "@/lib/automatizacao/teste-rotina-contrato";
import type { Prisma } from "@prisma/client";

type Contexto = { params: Promise<{ recurso: string }> };
const camposExecucaoHistorico = {
  id: true, status: true, tipo: true, previstoEm: true, motor: true, fluxo: true,
  resumoV2: true, revisaoCheckpoint: true, origemId: true, substituidaPorId: true, cancelamentoSolicitadoEm: true,
  _count: { select: { tentativas: true } },
  rotina: { select: { nome: true } },
  versao: { select: { numero: true } },
  tentativas: {
    take: 10,
    orderBy: [{ iniciadaEm: "desc" }, { id: "desc" }],
    select: { id: true, iniciadaEm: true, encerradaEm: true, status: true, resultado: true,
      avisos: { select: { notification: { select: { id: true, status: true } } } } },
  },
} satisfies Prisma.ExecucaoAutomatizacaoSelect;

function serializarExecucaoHistorico<T extends { motor?: string; _count?: { tentativas: number }; tentativas?: unknown[] }>(execucao: T) {
  const { _count, ...dados } = execucao;
  return { ...dados, totalTentativas: _count?.tentativas ?? dados.tentativas?.length ?? 0, protocolo: dados.motor === "V2" ? 2 : null };
}

class ErroHttp extends Error {
  constructor(readonly status: number, message: string, readonly conflito?: ConflitoTesteRotina) { super(message); }
}

async function autorizar(request: Request) {
  const token = request.headers.get("authorization");
  if (!token?.startsWith("Bearer ")) throw new ErroHttp(401, "Não autenticado.");
  const { data, error } = await supabaseAdmin.auth.getUser(token.slice(7));
  if (error || !data.user) throw new ErroHttp(401, "Sessão inválida.");
  const select = {
    ativo: true, aplicativoId: true, podeVisualizarAutomatizacao: true,
    podeEditarHabilidades: true, podeGerenciarRotinas: true, podeIntervirAutomatizacao: true,
  } as const;
  let usuario = await prisma.usuario.findUnique({ where: { id: data.user.id }, select });
  const email = data.user.email?.trim();
  if (!usuario && email && data.user.email_confirmed_at) {
    // Cadastros legados podem ter um UUID diferente do Supabase Auth.
    // Um e-mail compartilhado por mais de um cadastro exige vínculo explícito.
    const cadastros = await prisma.usuario.findMany({
      where: { email: { equals: email, mode: "insensitive" } },
      select,
      take: 2,
    });
    if (cadastros.length === 1) usuario = cadastros[0];
  }
  if (!usuario?.ativo || !usuario.podeVisualizarAutomatizacao) throw new ErroHttp(403, "Acesso restrito.");
  return usuario;
}

function erro(error: unknown) {
  if (error instanceof ConflitoAutomatizacao) return Response.json({ error: error.message }, { status: 409 });
  if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
    return Response.json({ error: "Já existe uma execução para esse horário ou outra execução em aberto para a rotina." }, { status: 409 });
  }
  if (error instanceof ErroHttp) return Response.json({ error: error.message,
    ...(error.conflito ? { codigo: "CONFIGURACAO_DIVERGENTE", conflito: error.conflito } : {}),
  }, { status: error.status });
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return Response.json({ error: "Revise os campos informados." }, { status: 400 });
  }
  return Response.json({ error: "Falha na operação de automatização." }, { status: 500 });
}

export async function GET(request: Request, contexto: Contexto) {
  try {
    const { aplicativoId } = await autorizar(request);
    const { recurso } = await contexto.params;
    if (recurso === "recurso-browser") return Response.json(await lerRecursoBrowser(aplicativoId));
    if (recurso === "execucao") {
      const id = z.uuid().parse(new URL(request.url).searchParams.get("id"));
      const execucao = await prisma.execucaoAutomatizacao.findFirst({
        where: { id, aplicativoId }, select: { ...camposExecucaoHistorico, rotinaId: true },
      });
      if (!execucao) throw new ErroHttp(404, "Execução indisponível.");
      return Response.json(serializarExecucaoHistorico(execucao), { headers: { "Cache-Control": "no-store" } });
    }
    if (recurso === "tentativas") {
      const busca = new URL(request.url).searchParams;
      const id = z.uuid().parse(busca.get("id"));
      const pagina = z.coerce.number().int().min(0).max(1000).parse(busca.get("pagina") ?? 0);
      const execucao = await prisma.execucaoAutomatizacao.findFirst({
        where: { id, aplicativoId }, select: { _count: { select: { tentativas: true } },
          tentativas: { orderBy: [{ iniciadaEm: "desc" }, { id: "desc" }], skip: pagina * 10, take: 11,
            select: { id: true, iniciadaEm: true, encerradaEm: true, status: true, resultado: true,
              avisos: { select: { notification: { select: { id: true, status: true } } } } },
          },
        },
      });
      if (!execucao) throw new ErroHttp(404, "Execução indisponível.");
      return Response.json({ tentativas: execucao.tentativas.slice(0, 10), temMais: execucao.tentativas.length > 10, totalTentativas: execucao._count.tentativas });
    }
    if (recurso === "eventos") {
      const busca = new URL(request.url).searchParams;
      const id = z.uuid().parse(busca.get("id"));
      const pagina = z.coerce.number().int().min(0).max(1000).parse(busca.get("pagina") ?? 0);
      // Projeta somente metadados seguros no banco. Intenções privadas e checkpoints
      // não atravessam banco → servidor → navegador nesta listagem.
      const eventos = await prisma.$queryRaw<{ id: string; tipo: string; criadoEm: Date; dados: Record<string, string | number> }[]>`
        SELECT id, tipo, "criadoEm", jsonb_strip_nulls(jsonb_build_object(
          'motivo', CASE WHEN jsonb_typeof(dados->'motivo') = 'string' THEN left(dados->>'motivo',360) END,
          'fase', CASE WHEN jsonb_typeof(dados->'fase') = 'string' THEN left(dados->>'fase',40) END,
          'idOperacao', CASE WHEN jsonb_typeof(dados->'idOperacao') = 'string' THEN left(dados->>'idOperacao',36) END,
          'tipo', CASE WHEN jsonb_typeof(dados->'tipo') = 'string' THEN left(dados->>'tipo',80) END,
          'ferramenta', CASE WHEN jsonb_typeof(dados->'ferramenta') = 'string' THEN left(dados->>'ferramenta',80) END,
          'hashPromptFase', CASE WHEN jsonb_typeof(dados->'hashPromptFase') = 'string' THEN left(dados->>'hashPromptFase',64) END,
          'revisao', CASE WHEN jsonb_typeof(dados->'revisao') = 'number' THEN dados->'revisao' END,
          'duracaoMs', CASE WHEN jsonb_typeof(dados->'duracaoMs') = 'number' THEN dados->'duracaoMs' END
        )) AS dados FROM automatizacao_evento_v2
        WHERE "aplicativoId" = ${aplicativoId}::uuid AND "execucaoId" = ${id}::uuid
        ORDER BY "criadoEm" DESC, id DESC LIMIT 26 OFFSET ${pagina * 25}
      `;
      return Response.json({ eventos: eventos.slice(0, 25), temMais: eventos.length > 25 });
    }
    if (recurso === "habilidades") {
      return Response.json(await prisma.habilidadeAutomatizacao.findMany({
        where: { aplicativoId }, orderBy: [{ arquivada: "asc" }, { nome: "asc" }],
        include: { versoes: { orderBy: { numero: "desc" }, take: 1 } },
      }));
    }
    if (recurso === "rotinas") {
      const rotinas = await prisma.rotinaAutomatizacao.findMany({
        where: { aplicativoId }, orderBy: [{ arquivada: "asc" }, { nome: "asc" }],
      });
      return Response.json(rotinas.map((rotina) => ({ ...rotina, revisao: revisaoRotina(rotina) })));
    }
    if (recurso !== "historico") throw new ErroHttp(404, "Recurso inexistente.");
    const busca = new URL(request.url).searchParams;
    const filtros = z.object({
      rotinaId: z.uuid().optional(), habilidadeId: z.uuid().optional(), status: z.enum(statusExecucao).optional(), tipo: z.enum(["EXECUTAR_PROMPT", "TESTE_ROTINA"]).optional(),
      whatsapp: z.enum(["PENDENTE", "SUCESSO", "ERRO", "NAO_APLICAVEL"]).optional(),
      desde: z.iso.date().optional(), pagina: z.coerce.number().int().min(0).max(1000).default(0),
    }).parse(Object.fromEntries(busca));
    const periodo = filtros.desde ? { gte: new Date(`${filtros.desde}T03:00:00Z`) } : undefined;
    const whatsapp = filtros.whatsapp;
    const filtroAvisos = whatsapp === "NAO_APLICAVEL"
      ? { none: { avisos: { some: {} } } } as const
      : whatsapp ? { some: { avisos: { some: { notification: { status: whatsapp } } } } } : undefined;
    const [execucoes, disparos] = await Promise.all([
      prisma.execucaoAutomatizacao.findMany({
        where: { aplicativoId, rotinaId: filtros.rotinaId,
          versao: filtros.habilidadeId ? { habilidadeId: filtros.habilidadeId } : undefined,
          status: filtros.status, tipo: filtros.tipo, previstoEm: periodo, tentativas: filtroAvisos },
        orderBy: [{ previstoEm: "desc" }, { id: "desc" }], skip: filtros.pagina * 25, take: 26,
        select: camposExecucaoHistorico,
      }),
      filtros.habilidadeId ? Promise.resolve([]) : prisma.disparoAutomatizacao.findMany({
        // Disparos ignorados não têm uma versão executada para identificar a habilidade histórica.
        where: { aplicativoId, rotinaId: filtros.rotinaId, previstoEm: periodo, motivo: { not: "ENFILEIRADO" } },
        orderBy: [{ previstoEm: "desc" }, { rotinaId: "asc" }], skip: filtros.pagina * 25, take: 26,
        select: { rotina: { select: { nome: true } }, previstoEm: true, motivo: true },
      }),
    ]);
    return Response.json({ execucoes: execucoes.slice(0, 25).map(serializarExecucaoHistorico), disparos: filtros.habilidadeId ? [] : disparos.slice(0, 25), temMais: execucoes.length > 25 || (!filtros.habilidadeId && disparos.length > 25) });
  } catch (error) { return erro(error); }
}

async function alterar(request: Request, contexto: Contexto) {
  try {
    const usuario = await autorizar(request);
    const { aplicativoId } = usuario;
    const { recurso } = await contexto.params;
    if (recurso === "recurso-browser" && request.method === "PATCH") {
      if (!usuario.podeIntervirAutomatizacao) throw new ErroHttp(403, "Acesso restrito.");
      const texto = await lerCorpoLimitado(request, 2_000);
      if (texto === null) throw new ErroHttp(413, "O conteúdo excede o tamanho permitido.");
      const entrada = z.object({ modo: z.enum(["V1", "V2"]), revisao: z.number().int().nonnegative(), confirmarSemChamadaAtiva: z.literal(true) }).strict().parse(JSON.parse(texto));
      return Response.json(await trocarModoBrowser(aplicativoId, entrada));
    }
    const id = request.method === "POST" && recurso !== "historico" ? undefined
      : z.uuid().parse(new URL(request.url).searchParams.get("id"));
    const arquivar = request.method === "DELETE";
    let corpo: unknown;
    if (!arquivar && recurso !== "historico" && recurso !== "testar-rotina") {
      const texto = await lerCorpoLimitado(request, 200_000);
      if (texto === null) throw new ErroHttp(413, "O conteúdo excede o tamanho permitido.");
      corpo = JSON.parse(texto);
    }

    if (recurso === "habilidades") {
      if (!usuario.podeEditarHabilidades) throw new ErroHttp(403, "Acesso restrito.");
      const dados = arquivar ? null : habilidadeSchema.parse(corpo);
      await prisma.$transaction(async (tx) => {
        if (!id && dados) {
          await tx.habilidadeAutomatizacao.create({
            data: { aplicativoId, nome: dados.nome, versoes: { create: { numero: 1, markdown: dados.markdown } } },
          });
          return;
        }
        const [habilidade] = await tx.$queryRaw<{ id: string; arquivada: boolean }[]>`
          SELECT id, arquivada FROM automatizacao_habilidade WHERE id = ${id}::uuid
          AND "aplicativoId" = ${aplicativoId}::uuid FOR UPDATE
        `;
        if (!habilidade || habilidade.arquivada) throw new ErroHttp(404, "Habilidade indisponível.");
        if (arquivar) {
          const emUso = await tx.rotinaAutomatizacao.count({ where: { aplicativoId, habilidadeId: id, ativa: true } });
          if (emUso) throw new ErroHttp(409, "Pause as rotinas vinculadas antes de arquivar.");
          await tx.habilidadeAutomatizacao.update({ where: { id }, data: { arquivada: true } });
        } else if (dados) {
          const anterior = await tx.versaoHabilidadeAutomatizacao.findFirstOrThrow({
            where: { habilidadeId: id, aplicativoId }, orderBy: { numero: "desc" },
          });
          await tx.habilidadeAutomatizacao.update({ where: { id }, data: { nome: dados.nome } });
          await tx.versaoHabilidadeAutomatizacao.create({
            data: { aplicativoId, habilidadeId: habilidade.id, numero: anterior.numero + 1, markdown: dados.markdown },
          });
        }
      });
    } else if (recurso === "testar-rotina" && request.method === "POST") {
      if (!usuario.podeIntervirAutomatizacao) throw new ErroHttp(403, "Acesso restrito.");
      const rotinaId = z.uuid().parse(new URL(request.url).searchParams.get("id"));
      const acao = new URL(request.url).searchParams.get("acao");
      if (acao === "usar_atual") {
        const texto = await lerCorpoLimitado(request, 2_000);
        if (texto === null) throw new ErroHttp(413, "O conteúdo excede o tamanho permitido.");
        return Response.json(await iniciarConfiguracaoAtual(aplicativoId, rotinaId, iniciarConfiguracaoAtualSchema.parse(JSON.parse(texto))));
      }
      if (acao !== null) throw new ErroHttp(400, "Ação inválida.");
      const execucao = await prisma.$transaction(async (tx) => {
        const [rotina] = await tx.$queryRaw<{ habilidadeId: string; motor: string; fluxo: string | null;
          nome: string; ativa: boolean; horarios: Parameters<typeof revisaoRotina>[0]["horarios"] }[]>`
          SELECT "habilidadeId", motor, fluxo, nome, ativa, horarios FROM automatizacao_rotina
          WHERE id = ${rotinaId}::uuid AND "aplicativoId" = ${aplicativoId}::uuid AND NOT arquivada
          FOR UPDATE
        `;
        if (!rotina) throw new ErroHttp(404, "Rotina indisponível.");
        const ativa = await tx.execucaoAutomatizacao.findFirst({
          where: { aplicativoId, rotinaId, tipo: { not: "TESTE_ROTINA" }, status: { notIn: ["CONCLUIDA", "FALHA_FINAL", "BLOQUEADA", "SUBSTITUIDA", "CANCELADA"] } },
          select: { id: true, status: true, motor: true, fluxo: true },
        });
        const ultima = ativa ?? await tx.execucaoAutomatizacao.findFirst({
          where: { aplicativoId, rotinaId, tipo: { not: "TESTE_ROTINA" } },
          orderBy: [{ previstoEm: "desc" }, { geracao: "desc" }, { id: "desc" }],
          select: { id: true, status: true, motor: true, fluxo: true },
        });
        // Uma ocorrência encerrada mais recente não pode ressuscitar falhas antigas.
        const existente = ultima && !["CONCLUIDA", "SUBSTITUIDA", "CANCELADA"].includes(ultima.status) ? ultima : null;
        if (existente && (existente.motor !== rotina.motor || existente.fluxo !== rotina.fluxo)) {
          throw new ErroHttp(409, `Existe uma execução ${existente.motor} de outro fluxo nesta rotina. Ela foi preservada. Confira a configuração e o resultado anterior; para usar a configuração atual, inicie uma nova execução pela ação abaixo.`,
            conflitoTesteRotinaSchema.parse({ execucaoAnterior: existente, revisaoRotina: revisaoRotina(rotina),
              configuracaoAtual: { motor: rotina.motor, fluxo: rotina.fluxo, habilidadeId: rotina.habilidadeId } }));
        }
        if (existente && ["FALHA_FINAL", "BLOQUEADA"].includes(existente.status)) {
          if (existente.motor === "V2") throw new ErroHttp(409, "Use Retomar original ou Aplicar versão atual no histórico para continuar esta execução V2.");
          await tx.execucaoAutomatizacao.updateMany({
            where: { id: existente.id, aplicativoId, status: { in: ["FALHA_FINAL", "BLOQUEADA"] } },
            data: { status: "PENDENTE", disponivelEm: new Date(), tentativa: 0, rodada: { increment: 1 } },
          });
          return { id: existente.id, situacao: "REENFILEIRADA", motor: existente.motor, fluxo: existente.fluxo };
        }
        if (existente?.status === "EM_EXECUCAO") return { id: existente.id, situacao: "EM_EXECUCAO", motor: existente.motor, fluxo: existente.fluxo };
        if (existente?.status === "QUARENTENA") throw new ErroHttp(409, "Confirme o encerramento das chamadas no recurso do navegador antes de retomar pelo histórico.");
        if (existente) {
          await registrarSolicitacaoManual(tx, aplicativoId, existente);
          await tx.execucaoAutomatizacao.updateMany({
            where: { id: existente.id, aplicativoId, status: { in: ["PENDENTE", "AGUARDANDO_RETRY"] } },
            data: { disponivelEm: new Date() },
          });
          return { id: existente.id, situacao: "NA_FILA", motor: existente.motor, fluxo: existente.fluxo };
        }
        const versao = await tx.versaoHabilidadeAutomatizacao.findFirst({
          where: { aplicativoId, habilidadeId: rotina.habilidadeId, habilidade: { arquivada: false } },
          orderBy: { numero: "desc" }, select: { id: true },
        });
        if (!versao) throw new ErroHttp(409, "A habilidade da rotina está indisponível.");
        const agora = Date.now();
        const criada = await tx.execucaoAutomatizacao.create({
          data: {
            aplicativoId, rotinaId, tipo: "EXECUTAR_PROMPT", versaoId: versao.id,
            previstoEm: new Date(agora % 60_000 === 0 ? agora + 1 : agora),
            motor: rotina.motor, fluxo: rotina.fluxo,
            ...(rotina.fluxo === FLUXO_OFERTAS_ANUNCIO ? { checkpointV2: inicialOfertas(new Date(agora)), iniciadaV2: new Date(agora) } : {}),
          },
          select: { id: true, motor: true, fluxo: true },
        });
        await registrarSolicitacaoManual(tx, aplicativoId, criada);
        return criada;
      });
      return Response.json({ situacao: "CRIADA", ...execucao });
    } else if (recurso === "rotinas") {
      if (!usuario.podeGerenciarRotinas) throw new ErroHttp(403, "Acesso restrito.");
      const revisao = z.string().regex(/^[a-f0-9]{64}$/);
      const pausaOuAtivacao = request.method === "PATCH" && new URL(request.url).searchParams.get("acao") === "status";
      const status = pausaOuAtivacao ? z.object({ ativa: z.boolean(), revisao }).parse(corpo) : null;
      const dados = arquivar || status ? null : rotinaSchema.parse(corpo);
      const esperada = id && !arquivar
        ? status?.revisao ?? z.object({ revisao }).parse(corpo).revisao
        : undefined;

      await prisma.$transaction(async (tx) => {
        // Serializa validação + gravação por aplicativo, inclusive entre habilidades distintas.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`automatizacao-horarios:${aplicativoId}`}, 0))::text`;
        // O arquivamento de habilidades e o salvamento de rotinas usam a mesma ordem de locks.
        const habilidadeId = dados?.habilidadeId ?? (status?.ativa && id
          ? (await tx.rotinaAutomatizacao.findFirst({ where: { id, aplicativoId, arquivada: false } }))?.habilidadeId
          : undefined);
        if (habilidadeId) {
          const [habilidade] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM automatizacao_habilidade WHERE id = ${habilidadeId}::uuid
            AND "aplicativoId" = ${aplicativoId}::uuid AND NOT arquivada FOR UPDATE
          `;
          if (!habilidade) throw new ErroHttp(400, "Selecione uma habilidade ativa.");
        }

        const atual = id ? await tx.$queryRaw<{
          nome: string; habilidadeId: string; ativa: boolean; horarios: Parameters<typeof revisaoRotina>[0]["horarios"]; motor: string; fluxo: string | null;
        }[]>`
          SELECT nome, "habilidadeId", ativa, horarios, motor, fluxo FROM automatizacao_rotina
          WHERE id = ${id}::uuid AND "aplicativoId" = ${aplicativoId}::uuid AND NOT arquivada FOR UPDATE
        ` : [];
        if (id && !atual[0]) throw new ErroHttp(404, "Rotina indisponível.");
        if (esperada && revisaoRotina(atual[0]) !== esperada) {
          throw new ErroHttp(409, "A rotina mudou. Atualize a lista e abra a edição novamente.");
        }
        if (!arquivar && (dados || status?.ativa)) {
          const horarios = dados?.horarios ?? horariosSchema.parse(atual[0].horarios);
          const outras = await tx.rotinaAutomatizacao.findMany({
            where: { aplicativoId, ativa: true, arquivada: false, ...(id ? { id: { not: id } } : {}) },
            select: { nome: true, horarios: true }, orderBy: { nome: "asc" },
          });
          const conflito = conflitoHorarios(horarios, outras.map((rotina) => ({
            nome: rotina.nome, horarios: horariosSchema.parse(rotina.horarios),
          })));
          if (conflito) throw new ErroHttp(409, conflito);
        }
        if (status?.ativa || (!id && dados?.ativa)) {
          const app = await tx.aplicativo.findUniqueOrThrow({ where: { id: aplicativoId }, select: { jobs: true, whatsapp: true } });
          try {
            if (!aplicativoTemJob(app.jobs, CHAVES_JOB.NOTIFICAR)) throw new Error();
            normalizarDestinatariosWhatsapp(app.whatsapp);
          } catch { throw new ErroHttp(409, "Configure o WhatsApp e habilite o job de notificações do aplicativo."); }
        }

        if (!id && dados) {
          await tx.rotinaAutomatizacao.create({ data: { ...dados, aplicativoId } });
          return;
        }
        const alteracao = arquivar ? { ativa: false, arquivada: true }
          : status ? { ativa: status.ativa, ...(status.ativa && !atual[0].ativa ? { cursor: new Date() } : {}) }
          : dados ? { nome: dados.nome, habilidadeId: dados.habilidadeId, horarios: dados.horarios, motor: dados.motor, fluxo: dados.fluxo, cursor: new Date() }
          : {};
        await tx.rotinaAutomatizacao.updateMany({ where: { id, aplicativoId, arquivada: false }, data: alteracao });
      });
    } else if (recurso === "historico" && request.method === "POST") {
      if (!usuario.podeIntervirAutomatizacao) throw new ErroHttp(403, "Acesso restrito.");
      if (new URL(request.url).searchParams.get("acao") === "reenviar") {
        const alterada = await prisma.notification.updateMany({
          where: { id, status: "ERRO", avisoAutomatizacao: { tentativa: { execucao: { aplicativoId } } } },
          data: { status: "PENDENTE", tentativas: 0, data: new Date(), ultimoErro: null, workerId: null, processandoEm: null },
        });
        if (!alterada.count) throw new ErroHttp(409, "A notificação não está disponível para reenvio.");
        return Response.json({ ok: true });
      }
      const acao = new URL(request.url).searchParams.get("acao");
      if (acao === "cancelar" && request.method === "POST") {
        const resposta = await cancelarExecucao(aplicativoId, id!);
        return Response.json(resposta, { status: resposta.situacao === "CANCELAMENTO_SOLICITADO" ? 202 : 200 });
      }
      if (acao && !["retomar", "retentar", "aplicar_atual"].includes(acao)) throw new ErroHttp(400, "Ação inválida.");
      return Response.json(await retomarExecucao(aplicativoId, id!, acao === "aplicar_atual"));
    } else {
      throw new ErroHttp(404, "Recurso inexistente.");
    }
    return Response.json({ ok: true });
  } catch (error) { return erro(error); }
}

export { alterar as POST, alterar as PATCH, alterar as DELETE };
