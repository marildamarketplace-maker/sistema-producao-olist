# Precificação compartilhada

A calculadora interativa e o cálculo dos SKUs para exportação usam
`src/lib/salePricing.ts`. Alterações de regras devem passar por esse módulo e
pelo motor `src/lib/kitPricing.ts`, que trata venda avulsa (quantidade 1) e kits.
`src/lib/pricingCalculator.ts` resolve faixas de taxas e arredondamento comercial.
Os percentuais iniciais estão em `DEFAULT_PERCENTAGES`, em `marketplaceFees.ts`.

- A entrada do motor tem consumo **por peça**. O adaptador de exportação divide
  o consumo total do SKU pela quantidade cadastrada, com fallback para o prefixo
  do SKU conforme a regra existente.
- Embalagem/extras e frete são cobrados uma vez por venda/kit.
- Mercado Livre usa `estimateMercadoLivreShipping`: R$ 6 por metro total,
  piso R$ 5 e teto R$ 15. É uma estimativa comercial, não cotação da plataforma.
- Reserva para anúncios e custos específicos de cada canal entram tanto na
  venda avulsa quanto nos kits. O lucro retornado já desconta essas reservas.
- O site herda o menor preço dos três marketplaces para a mesma quantidade;
  seus custos próprios não incluem frete ou taxas dos marketplaces.
- Falha de um canal mantém os outros resultados, mas não gera preço do site
  com base em uma comparação incompleta.

A interface apenas interpreta os campos e apresenta os resultados. O adaptador
`src/lib/precificacao/calculo.ts` identifica quantidade, consumo e metadados do SKU.
O worker e o CSV continuam usando os resultados persistidos. Novas regras não
recalculam lotes antigos: é necessário gerar um novo lote após a publicação.

Regressões de equivalência: `tests/sale-pricing-parity.test.ts`, incluindo custos
por canal, limites do frete, quantidades, lucro e falha parcial. Sem banco, API
externa ou mutação real para validar as regras matemáticas.
