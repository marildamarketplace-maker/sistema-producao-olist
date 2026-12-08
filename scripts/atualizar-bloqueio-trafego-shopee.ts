import { prisma } from "../src/lib/prisma";
import { habilidadeSchema } from "../src/lib/automatizacao/contrato";
import { incluirRegraVerificacaoTrafegoShopee, nomeHabilidadeIntervencao } from "../src/lib/automatizacao/intervencao-compartilhada";

// Atualização pontual: preserva integralmente as outras regras da versão remota.
const aplicativoId = "00000000-0000-0000-0000-000000000001";
const habilidadeId = "d017eabd-03d8-46c0-bfbb-747d7f49cf5e";
const revisaoEsperada = "122c69cd-ef5e-4e9d-80cb-38be6ba3bacd";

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
    if (habilidade?.nome !== nomeHabilidadeIntervencao) throw new Error("Módulo indisponível.");
    const atual = await tx.versaoHabilidadeAutomatizacao.findFirstOrThrow({
      where: { aplicativoId, habilidadeId }, orderBy: { numero: "desc" },
      select: { id: true, numero: true, markdown: true },
    });
    const markdown = incluirRegraVerificacaoTrafegoShopee(atual.markdown);
    if (markdown === atual.markdown) {
      console.info(JSON.stringify({ alterada: false, versao: atual.numero }));
      return;
    }
    if (atual.id !== revisaoEsperada || atual.numero !== 3) throw new Error("A versão mudou; revise antes de aplicar.");
    habilidadeSchema.parse({ nome: habilidade.nome, markdown });
    if (aplicar) await tx.versaoHabilidadeAutomatizacao.create({
      data: { aplicativoId, habilidadeId, numero: atual.numero + 1, markdown },
    });
    console.info(JSON.stringify({ aplicada: aplicar, anterior: atual.numero, nova: atual.numero + 1,
      caracteresAdicionados: markdown.length - atual.markdown.length }));
  });
}

main().catch(() => {
  console.error("Módulo não atualizado; confira conexão e versão sem repetir ações comerciais.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
