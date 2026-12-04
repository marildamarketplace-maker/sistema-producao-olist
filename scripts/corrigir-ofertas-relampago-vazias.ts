import { prisma } from "../src/lib/prisma";
import { habilidadeSchema } from "../src/lib/automatizacao/contrato";
import { corrigirInstrucaoOfertasVazias } from "../src/lib/automatizacao/ofertas-relampago";
import { z } from "zod";

// Sem --aplicar apenas confere o tamanho da alteração. Não dispara jobs nem retenta execuções.
async function main() {
  const [app, habilidade, versao, modo] = process.argv.slice(2);
  const aplicativoId = z.guid().parse(app);
  const habilidadeId = z.uuid().parse(habilidade);
  const esperada = z.coerce.number().int().positive().parse(versao);
  if (modo && modo !== "--aplicar") throw new Error("Modo inválido.");
  await prisma.$transaction(async (tx) => {
    // Mesma ordem de lock da API de edição; não sobrescreve versões concorrentes.
    const [registro] = await tx.$queryRaw<{ nome: string }[]>`
      SELECT nome FROM automatizacao_habilidade
      WHERE id = ${habilidadeId}::uuid AND "aplicativoId" = ${aplicativoId}::uuid
      AND arquivada = false FOR UPDATE
    `;
    if (!registro) throw new Error("Habilidade indisponível no aplicativo informado.");
    const anterior = await tx.versaoHabilidadeAutomatizacao.findFirstOrThrow({
      where: { aplicativoId, habilidadeId }, orderBy: { numero: "desc" },
      select: { numero: true, markdown: true },
    });
    const markdown = corrigirInstrucaoOfertasVazias(anterior.markdown);
    if (markdown === anterior.markdown) {
      console.info(JSON.stringify({ alterada: false, versao: anterior.numero }));
      return;
    }
    if (anterior.numero !== esperada) throw new Error("A versão mudou; revise antes de aplicar.");
    habilidadeSchema.parse({ nome: registro.nome, markdown });
    if (modo === "--aplicar") {
      await tx.versaoHabilidadeAutomatizacao.create({
        data: { aplicativoId, habilidadeId, numero: anterior.numero + 1, markdown },
      });
    }
    console.info(JSON.stringify({ aplicada: modo === "--aplicar", anterior: anterior.numero,
      nova: anterior.numero + 1, caracteresAdicionados: markdown.length - anterior.markdown.length }));
  });
}

main().catch(() => {
  console.error("Correção não aplicada. Confira aplicativo, habilidade, versão e conexão.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
