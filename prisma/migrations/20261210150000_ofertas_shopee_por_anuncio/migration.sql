-- Contrato aditivo: não converte rotinas, execuções ou checkpoints antigos.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
ALTER TABLE public.automatizacao_rotina DROP CONSTRAINT automatizacao_rotina_motor,
  ADD CONSTRAINT automatizacao_rotina_motor CHECK (
    (motor = 'V1' AND fluxo IS NULL) OR (motor = 'V2' AND fluxo IS NOT NULL AND fluxo IN (
      'SHOPEE_OFERTA_RELAMPAGO','HABILIDADE_ETAPAS','SHOPEE_IMPULSIONAMENTO','SHOPEE_OFERTA_ANUNCIO')));
ALTER TABLE public.automatizacao_execucao DROP CONSTRAINT automatizacao_execucao_motor,
  ADD CONSTRAINT automatizacao_execucao_motor CHECK (
    (motor = 'V1' AND fluxo IS NULL) OR (motor = 'V2' AND fluxo IS NOT NULL AND fluxo IN (
      'SHOPEE_OFERTA_RELAMPAGO','HABILIDADE_ETAPAS','SHOPEE_IMPULSIONAMENTO','SHOPEE_OFERTA_ANUNCIO')));
COMMIT;
