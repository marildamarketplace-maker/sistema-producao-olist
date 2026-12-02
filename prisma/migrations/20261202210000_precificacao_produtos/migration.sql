BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE public.precificacao_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), aplicativo_id uuid NOT NULL REFERENCES public.aplicativo(id),
 solicitado_por uuid NOT NULL, chave uuid NOT NULL, entrada jsonb NOT NULL, versao text NOT NULL,
 status text NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE','PROCESSANDO','CONCLUIDO','COM_PENDENCIAS','FALHOU')),
 total integer NOT NULL DEFAULT 0, processados integer NOT NULL DEFAULT 0, pendencias integer NOT NULL DEFAULT 0,
 tentativas integer NOT NULL DEFAULT 0, reserva_id uuid, reserva_ate timestamptz,
 proxima_tentativa_em timestamptz NOT NULL DEFAULT now(), erro text,
 created_at timestamptz NOT NULL DEFAULT now(), finalizado_em timestamptz,
 UNIQUE(aplicativo_id, solicitado_por, chave)
);
CREATE UNIQUE INDEX precificacao_um_ativo ON public.precificacao_jobs(aplicativo_id,solicitado_por) WHERE status IN ('PENDENTE','PROCESSANDO');
CREATE INDEX precificacao_fila ON public.precificacao_jobs(proxima_tentativa_em,created_at) WHERE status IN ('PENDENTE','PROCESSANDO');
CREATE INDEX precificacao_expiracao ON public.precificacao_jobs(finalizado_em);
CREATE TABLE public.precificacao_itens (
 job_id uuid NOT NULL REFERENCES public.precificacao_jobs(id) ON DELETE CASCADE,
 produto_id uuid NOT NULL, sku text NOT NULL, id_olist text,
 resultado jsonb, motivo text, PRIMARY KEY(job_id, produto_id)
);
CREATE INDEX precificacao_itens_pendentes ON public.precificacao_itens(job_id,produto_id) WHERE resultado IS NULL AND motivo IS NULL;
ALTER TABLE public.precificacao_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.precificacao_itens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.precificacao_jobs, public.precificacao_itens FROM anon, authenticated;
COMMIT;
