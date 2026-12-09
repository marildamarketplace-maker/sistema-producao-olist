BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
-- DropIndex
DROP INDEX "automatizacao_rotina_bloqueada";

-- DropIndex
DROP INDEX "automatizacao_teste_em_aberto";

-- AlterTable
ALTER TABLE "automatizacao_rotina" ADD COLUMN     "impulsionamentoLiberadoEm" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "automatizacao_execucao" ADD COLUMN     "cancelamentoSolicitadoEm" TIMESTAMPTZ(6),
ADD COLUMN     "preparacaoFases" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "preparacaoInicioEm" TIMESTAMPTZ(6);

-- CreateIndex
CREATE UNIQUE INDEX "automatizacao_rotina_bloqueada" ON "automatizacao_execucao"("aplicativoId", "rotinaId") WHERE (tipo <> 'TESTE_ROTINA'::text AND status NOT IN ('CONCLUIDA'::text, 'FALHA_FINAL'::text, 'BLOQUEADA'::text, 'SUBSTITUIDA'::text, 'CANCELADA'::text));

-- CreateIndex
CREATE UNIQUE INDEX "automatizacao_teste_em_aberto" ON "automatizacao_execucao"("aplicativoId", "rotinaId") WHERE ((tipo = 'TESTE_ROTINA'::text) AND (status <> ALL (ARRAY['CONCLUIDA'::text, 'FALHA_FINAL'::text, 'CANCELADA'::text])));

ALTER TABLE automatizacao_execucao ADD CONSTRAINT automatizacao_preparacao_fases CHECK ("preparacaoFases" >= 0);
COMMIT;
