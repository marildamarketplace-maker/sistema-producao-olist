import { prisma } from "../src/lib/prisma";
import { habilidadeSchema } from "../src/lib/automatizacao/contrato";
import { instrucaoRecuperacaoOfertaShopee } from "../src/lib/automatizacao/recuperacao-oferta-shopee";

// Intervenção pontual solicitada no chat. IDs fixos tornam a aplicação idempotente.
// Sem --aplicar, somente inspeciona e apresenta o plano; não executa o worker.
const aplicativoId = "00000000-0000-0000-0000-000000000001";
const habilidadeId = "5da9f592-265d-44d3-90d8-f38257692167";
const rotinaId = "57366d16-5166-419d-baa4-0a6e99098f35";
const execucaoId = "5f7b3f80-2dc1-4fbe-9a61-e5b8672249d2";
const versaoAnteriorId = "b1df2ba2-0453-483c-ac03-1e80d177b28a";
// A captura do usuário mostra 00h em Brasília; o relato antigo da VM dizia 04h.
// Não tome o relógio/fuso da VM como Brasília. O agente reconfirma o período remoto.
const oferta = { id: "532821110370476", inicio: "2026-12-04T00:00:00-03:00", fim: "2026-12-05T00:00:00-03:00" };

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some((v) => v !== "--aplicar")) throw new Error("Argumentos inválidos.");
  const aplicar = args.includes("--aplicar");
  await prisma.$transaction(async (tx) => {
    const [habilidade] = await tx.$queryRaw<{ nome: string }[]>`
      SELECT nome FROM automatizacao_habilidade
      WHERE id = ${habilidadeId}::uuid AND "aplicativoId" = ${aplicativoId}::uuid
      AND NOT arquivada FOR UPDATE
    `;
    if (!habilidade) throw new Error("Habilidade indisponível.");
    const [rotina] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM automatizacao_rotina
      WHERE id = ${rotinaId}::uuid AND "aplicativoId" = ${aplicativoId}::uuid
      AND "habilidadeId" = ${habilidadeId}::uuid AND NOT arquivada FOR UPDATE
    `;
    if (!rotina) throw new Error("Rotina indisponível.");
    const existente = await tx.execucaoAutomatizacao.findFirst({
      where: { id: execucaoId, aplicativoId, rotinaId }, select: { id: true, status: true },
    });
    if (existente) {
      console.info(JSON.stringify({ criada: false, existente }));
      return;
    }
    const ativa = await tx.execucaoAutomatizacao.findFirst({
      where: { aplicativoId, rotinaId, tipo: { not: "TESTE_ROTINA" },
        status: { notIn: ["CONCLUIDA", "FALHA_FINAL", "BLOQUEADA"] } }, select: { id: true },
    });
    if (ativa) throw new Error("Há outra execução pendente ou em andamento.");
    const atual = await tx.versaoHabilidadeAutomatizacao.findFirstOrThrow({
      where: { aplicativoId, habilidadeId }, orderBy: { numero: "desc" },
      select: { id: true, numero: true, markdown: true },
    });
    if (atual.id !== versaoAnteriorId || atual.numero !== 14) throw new Error("A versão mudou; revise o plano.");
    const markdown = instrucaoRecuperacaoOfertaShopee(oferta, new Date());
    habilidadeSchema.parse({ nome: habilidade.nome, markdown });
    if (aplicar) {
      const especifica = await tx.versaoHabilidadeAutomatizacao.create({
        data: { aplicativoId, habilidadeId, numero: 15, markdown }, select: { id: true },
      });
      await tx.execucaoAutomatizacao.create({ data: {
        id: execucaoId, aplicativoId, rotinaId, versaoId: especifica.id,
        tipo: "EXECUTAR_PROMPT", previstoEm: new Date(),
      } });
      // A versão pontual não vira a regra dos próximos disparos. Tudo é atômico.
      await tx.versaoHabilidadeAutomatizacao.create({
        data: { aplicativoId, habilidadeId, numero: 16, markdown: atual.markdown },
      });
    }
    console.info(JSON.stringify({ criada: aplicar, execucaoId, ofertaId: oferta.id,
      versaoExecucao: 15, versaoProximasRotinas: 16, historicoAnterior: "preservado" }));
  }, { timeout: 15_000 });
}

main().catch((error: unknown) => {
  const mensagens = ["Argumentos inválidos.", "Habilidade indisponível.", "Rotina indisponível.",
    "Há outra execução pendente ou em andamento.", "A versão mudou; revise o plano.",
    "A recuperação exige um período futuro válido."];
  console.error(error instanceof Error && mensagens.includes(error.message)
    ? error.message : "Recuperação não enfileirada; confira conexão e conflitos, sem repetir ações comerciais.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
