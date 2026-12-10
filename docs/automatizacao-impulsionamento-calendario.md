# Fonte do impulsionamento gratuito Shopee

A rotina `Impulsionar Produtos Gratuitamente | Shopee` seleciona candidatos em
`/controle-midia/calendario/divulgacao?mes={MES_ATUAL}&etapa=divulgar&ordem=estoque_desc`.
O mês é calculado a cada execução em `America/Sao_Paulo`, de 1 a 12.
Mesmo com a aba aberta na URL correta, deve navegar/recarregar, aguardar a consulta
e conferir mês, etapa, Maior estoque e o horário da leitura na interface.
Atualizar é necessário somente se a tabela ainda precisar de nova consulta.
O dashboard não é fonte alternativa. O saldo individual positivo vem do ERP;
estoque anunciado na Shopee não substitui essa informação.

Preserva maior estoque e desempates do calendário, paginação sob demanda, busca
pelo código exato da estampa com identidade do produto confirmada, deduplicação
por anúncio e máximo de quatro novos impulsionamentos conforme vagas disponíveis.
Somente Mais > Impulsionar Agora; confirmação exige leitura do cronômetro.

O prompt V2 define a fonte e a preparação, enquanto a habilidade versionada mantém
as regras comerciais. O prompt genérico usa a página-fonte da habilidade, sem impor
um dashboard a todos os fluxos. Os contratos de checkpoint e a seleção determinística
por saldo/ordem foram preservados; não foram criadas novas camadas ou dependências.

Nas retomadas, preservar confirmações e reconciliar intenções incertas antes de agir.
Se houver virada do mês, voltar a PREPARAR e revalidar candidatos pendentes na fonte
atual, sem reiniciar o limite do lote. Evidências de leitura usam o plano existente;
não acrescentar campos ao schema nem tratar páginas antigas como cobertura atual.

## Configurações conferidas em 9 de dezembro de 2026

- Supabase: habilidade `7d07f433-5c07-4e7b-bc0e-b739db33050b`, versão 12
  criada e relida. Versões anteriores e execuções existentes foram preservadas.
  O agendador escolhe a versão mais recente para novas execuções; execuções já
  criadas mantêm a versão ancorada.
- Rotina ERP `ec1262cc-875f-4855-bdaa-f9bce8059e21`: V2,
  `SHOPEE_IMPULSIONAMENTO`, permanece inativa.
- Skill global `shopee-impulsionar-produtos` e automação Codex
  `impulsionar-produtos-shopee` alinhadas; automação permanece pausada,
  preservando agenda e notificações.
- A correção dos prompts no repositório exige publicação no worker para vigorar.
  Esta revisão não executou impulsionamentos, ativou rotinas ou publicou o worker.

## Verificação e egress

Passaram 48 testes de browser, etapas e consumidor V2, ESLint nos quatro arquivos
TypeScript alterados e revisão do diff. Os testes exercitam o contrato de prompt,
intenção, confirmação, deduplicação e limite; não comprovam obediência do agente
ou execução na Shopee real. O pnpm não conseguiu obter/verificar sua versão;
os testes e lint usaram as dependências locais, sem instalação ou atualização.
O validador Python da skill não executou por ausência de PyYAML; conteúdo e
frontmatter foram revisados manualmente.

A consulta de candidatos continua paginada no calendário, sem alterar SQL, payload,
autorização ou cache. A atualização obrigatória gera leitura atual da fonte por
execução; não há polling, download de catálogo ou imagens para seleção. Não foram
medidos bytes ou custos em produção; não se afirma redução monetária.
