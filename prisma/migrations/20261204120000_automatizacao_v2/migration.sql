BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE public.automatizacao_rotina
  ADD COLUMN motor text NOT NULL DEFAULT 'V1',
  ADD COLUMN fluxo text,
  ADD CONSTRAINT automatizacao_rotina_motor CHECK (
    (motor = 'V1' AND fluxo IS NULL) OR (motor = 'V2' AND fluxo = 'SHOPEE_OFERTA_RELAMPAGO'));
ALTER TABLE public.automatizacao_execucao
  ADD COLUMN motor text NOT NULL DEFAULT 'V1',
  ADD COLUMN fluxo text,
  ADD COLUMN "checkpointV2" jsonb,
  ADD COLUMN "resumoV2" jsonb,
  ADD COLUMN "versoesV2" jsonb,
  ADD COLUMN "intencaoV2" jsonb,
  ADD COLUMN "revisaoCheckpoint" integer NOT NULL DEFAULT 0,
  ADD COLUMN "falhasV2" integer NOT NULL DEFAULT 0,
  ADD COLUMN "semProgressoV2" integer NOT NULL DEFAULT 0,
  ADD COLUMN "fasesV2" integer NOT NULL DEFAULT 0,
  ADD COLUMN "iniciadaV2" timestamptz,
  ADD COLUMN "hashInicioV2" text,
  ADD COLUMN geracao integer NOT NULL DEFAULT 0,
  ADD COLUMN "origemId" uuid UNIQUE,
  ADD COLUMN "substituidaPorId" uuid,
  ADD CONSTRAINT automatizacao_execucao_motor CHECK (
    (motor = 'V1' AND fluxo IS NULL) OR (motor = 'V2' AND fluxo = 'SHOPEE_OFERTA_RELAMPAGO')),
  ADD CONSTRAINT automatizacao_checkpoint_limite CHECK (octet_length("checkpointV2"::text) <= 256000),
  ADD CONSTRAINT automatizacao_resumo_limite CHECK (octet_length("resumoV2"::text) <= 4096),
  ADD CONSTRAINT automatizacao_execucao_app_id UNIQUE ("aplicativoId", id),
  ADD CONSTRAINT automatizacao_origem_fk FOREIGN KEY ("aplicativoId", "origemId") REFERENCES public.automatizacao_execucao("aplicativoId", id),
  ADD CONSTRAINT automatizacao_sucessora_fk FOREIGN KEY ("aplicativoId", "substituidaPorId") REFERENCES public.automatizacao_execucao("aplicativoId", id);

DROP INDEX public.automatizacao_rotina_bloqueada;
DROP INDEX public."automatizacao_execucao_aplicativoId_rotinaId_previstoEm_key";
CREATE UNIQUE INDEX "automatizacao_execucao_ocorrencia_geracao_key"
 ON public.automatizacao_execucao ("aplicativoId", "rotinaId", "previstoEm", geracao);
CREATE UNIQUE INDEX automatizacao_rotina_bloqueada
 ON public.automatizacao_execucao ("aplicativoId", "rotinaId")
 WHERE tipo <> 'TESTE_ROTINA' AND status NOT IN ('CONCLUIDA','FALHA_FINAL','BLOQUEADA','SUBSTITUIDA');
CREATE INDEX automatizacao_v2_pendentes
 ON public.automatizacao_execucao ("aplicativoId", "disponivelEm", id)
 WHERE motor = 'V2' AND status IN ('PENDENTE','AGUARDANDO_RETRY');

CREATE TABLE public.automatizacao_recurso_browser (
 "aplicativoId" uuid PRIMARY KEY REFERENCES public.aplicativo(id),
 modo text NOT NULL DEFAULT 'V1' CHECK (modo IN ('V1','V2')),
 estado text NOT NULL DEFAULT 'LIVRE' CHECK (estado IN ('LIVRE','OCUPADO','QUARENTENA')),
 revisao integer NOT NULL DEFAULT 0,
 "execucaoId" uuid,
 reserva uuid,
 worker text,
 "reservaAte" timestamptz,
 motivo text,
 "atualizadoEm" timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY ("aplicativoId", "execucaoId") REFERENCES public.automatizacao_execucao("aplicativoId", id)
);
CREATE TABLE public.automatizacao_evento_v2 (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 "aplicativoId" uuid NOT NULL REFERENCES public.aplicativo(id),
 "execucaoId" uuid NOT NULL,
 reserva uuid,
 tipo text NOT NULL,
 "idOperacao" text,
 dados jsonb NOT NULL CHECK (octet_length(dados::text) <= 128000),
 "criadoEm" timestamptz NOT NULL DEFAULT now(),
 UNIQUE ("execucaoId", "idOperacao"),
 FOREIGN KEY ("aplicativoId", "execucaoId") REFERENCES public.automatizacao_execucao("aplicativoId", id)
);
CREATE INDEX automatizacao_evento_v2_pagina
 ON public.automatizacao_evento_v2 ("aplicativoId", "execucaoId", "criadoEm", id);
CREATE INDEX automatizacao_evento_v2_retencao ON public.automatizacao_evento_v2 ("aplicativoId", "criadoEm", id);
CREATE INDEX automatizacao_evento_v2_reserva ON public.automatizacao_evento_v2 (reserva, tipo);

ALTER TABLE public.automatizacao_recurso_browser ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.automatizacao_evento_v2 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.automatizacao_recurso_browser, public.automatizacao_evento_v2 FROM anon, authenticated;
COMMIT;
