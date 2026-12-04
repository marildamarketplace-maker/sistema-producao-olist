# Preços recomendados por produto

Na lista de produtos, marque SKUs ou selecione todos os resultados do filtro. A seleção persiste entre páginas; aplicar outros filtros limpa a seleção. Revise imposto, trabalho, lucro, extras e custos por canal antes de confirmar. O sistema registra uma execução durável e informa progresso. O cálculo não escreve preços na Olist nem nos canais.

## Regra de custo e kits

Custo = preço unitário/metro do fornecedor × quantidade consumida cadastrada. O consumo do vínculo já representa o SKU inteiro, incluindo kits. A quantidade de peças vem da soma da composição cadastrada em `componentes_kit_estoque`; na ausência dela, usa `KITn-` ou `KITn_`. Uma composição inválida é pendência; cadastro válido prevalece sobre prefixo divergente, com aviso. Quantidade 1 usa cálculo unitário.

A regra comercial existente recebe consumo total ÷ peças como unidade média. Ela reduz a meta absoluta de lucro avulso em 7% por peça (limitado a 100%), preservando simultaneamente o piso percentual de lucro. Gastos extras fixos/frete entram uma vez por venda. O campo **Gastos extras por metro (R$/m)** é multiplicado pelo consumo total cadastrado do SKU e somado aos extras fixos antes de calcular preços e lucros de todos os canais. Exemplo: R$ 3 fixos + R$ 2/m × 1,5 m = R$ 6 de extras por venda/kit. O novo parâmetro inicia em zero e solicitações antigas sem esse campo continuam usando zero. Em kits mistos, a unidade média não representa necessariamente a soma dos lucros avulsos reais dos componentes.

O site próprio recebe exatamente o menor preço recomendado de Shopee, Mercado Livre Premium e TikTok Shop, para a mesma quantidade, também na calculadora manual. Lucro, impostos, trabalho, margem e indicadores derivados usam o preço adotado. O mínimo teórico permanece separado. Se um canal falhar no lote, os valores válidos são preservados, com pendência, e o site não recebe um mínimo incompleto.

## Execução e segurança

- APIs `/api/produtos/precificacao`, `/[id]` e `/[id]/csv` exigem usuário ativo e permissão de visualizar ou editar estoque. Jobs são privados ao solicitante e aplicativo; o consumidor verifica a permissão novamente. O fornecedor e a composição também precisam pertencer ao aplicativo.
- Cada usuário/aplicativo tem no máximo um job ativo. A chave de idempotência recupera a mesma solicitação após perda da resposta; mudar parâmetros exige nova chave.
- Os membros são fixados com `INSERT SELECT` transacional no banco. Seleção explícita aceita até 20 mil UUIDs e corpo até 1 MB. Todos filtrados usa os mesmos critérios da lista e não transporta IDs para o navegador.
- O consumidor processa até 100 itens por rodada, com reserva de 60 segundos, gravação condicionada à reserva ainda válida, tentativas limitadas a cinco e espera de 30 segundos nas falhas. Resultados e contadores são gravados juntos. Pendência cadastral não provoca retry; falha técnica não vira preço ou pendência comercial.
- Os custos refletem a leitura de cada lote; os membros são fixos, mas não há snapshot global de custo. Resultados guardam os custos efetivamente usados. O campo `versao` fixa a versão do motor/tarifas; alterações no motor exigem incrementar `VERSAO_PRECOS`. Jobs de versões antigas falham explicitamente após expirar a reserva, solicitando novo cálculo.
- Resultados têm retenção de sete dias após encerramento. O cron remove até 20 jobs vencidos por rodada e nunca remove ativos. O resultado é simulação temporária, não histórico permanente.
- O banco habilita RLS e revoga privilégios de `anon`/`authenticated` nas tabelas novas. Somente o backend autorizado usa os dados.

## Egress e exportação

O banco lê só identidade, vínculo, preço, consumo e composição dos 100 produtos do lote. A gravação usa um UPDATE em lote, sem viagem por resultado. O snapshot persistido contém apenas os dados da tela/CSV, sem o detalhamento intermediário do motor. Resultados são paginados em 100 registros; o progresso retorna apenas resumo. Polling começa em 3 segundos, recua até 30 segundos em erros, pausa com aba oculta e encerra no estado final ou perda de acesso.

O CSV é transmitido em páginas de 100, sem recalcular ou reler fornecedores. Inclui válidos, pendências e não processados em caso de falha técnica. Usa UTF-8 com BOM, ponto e vírgula, decimais brasileiros e proteção de campos textuais contra fórmulas. É relatório de simulação, não layout de importação Olist. O download só é habilitado quando a execução termina. O navegador recebe o arquivo completo para salvar; o servidor mantém somente uma página em memória.

A listagem legada ainda carrega todos os produtos para paginação local; esta mudança não corrige esse comportamento nem adiciona custos/vínculos completos ao carregamento inicial. Não há chamadas de ERP, IA ou outros serviços pagos para precificar.

## Publicação e validação

1. Revisar e aplicar a migration Prisma `20261202210000_precificacao_produtos` no ambiente autorizado, antes do novo código aceitar jobs. Ela cria as duas tabelas, índices e proteção de acesso. A migration não foi aplicada em produção nesta tarefa.
2. Publicar o código e confirmar `CRON_SECRET` já configurado. `vercel.json` registra `/api/cron/processar-precificacao` a cada minuto, com orçamento máximo de 240 segundos e até 50 lotes por chamada. Não é necessário worker desktop.
3. Em ambiente de teste autorizado, criar um lote e confirmar execução pelo cron, progresso após recarga, resultados e exportação. HTTP 202 comprova somente aceite. Testes locais e build não comprovam cron ativo no provedor.

Testes: `pnpm exec node --import tsx --test tests/precificacao.test.ts tests/precificacao-database.test.ts tests/kit-pricing.test.ts tests/pricing-roi.test.ts`. O teste de banco usa PostgreSQL WASM trazido pelo Prisma, com socket Unix temporário e sem URL de produção; exige permitir socket local. A fixture `tests/fixtures/precificacao-browser.tsx` usa dados sintéticos e autenticação simulada para inspeção da interface; não substitui E2E autenticado em ambiente implantado.
