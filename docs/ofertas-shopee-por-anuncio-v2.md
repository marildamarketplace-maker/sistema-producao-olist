# Ofertas Shopee por anúncio no motor V2

Contrato novo `SHOPEE_OFERTA_ANUNCIO`, capacidade `ofertas-shopee.anuncio.v3`, checkpoint versão 3. O fluxo antigo `SHOPEE_OFERTA_RELAMPAGO` continua compatível e não é convertido.

O agendador/API ancora o contexto e início do orçamento na criação da ocorrência. A fila reserva um alvo sob o lock do aplicativo. O executor prepara e registra intenção antes de mutações, envia eventos seguros e persiste a observação pelo MCP de progresso durante a fase. O servidor valida alvo, nonce, revisão, parâmetros e snapshot posterior ao clique quando houve submissão. Replays idênticos têm ACK; conteúdo conflitante é rejeitado. A finalização deriva do recibo persistido, exige encerramento e não aceita checkpoint do agente.

Descoberta pagina períodos futuros em D..D+2. Cada período tem cursor do calendário, candidatos limitados e provas por anúncio. Criar cabeçalho é uma fase intermediária; preencher ou conferir um anúncio é outra. Provas ficam em RESULTADO_OFERTA; checkpoint guarda hash, data e IDs, sem carregar todas as variantes de todos os períodos. Não há auditoria global com validade de cinco minutos. Duas falhas de leitura no mesmo alvo preservam o período parcial e permitem avançar períodos independentes. Submissão ou término incerto mantém quarentena.

Limites: 100 fases/duas horas por ocorrência, cinco minutos por fase, 100 períodos, 20 anúncios por período, 50 variantes por anúncio, cinco candidatos por leitura, 200 páginas de fonte/descoberta. Limite global não se renova na retomada nem na continuação vinculada. Período iniciado não recebe novas escritas. A aplicação mantém autorização, isolamento por aplicativo, lease e exclusividade existentes.

Regras comerciais e instrução versionada: [habilidade](habilidades/ofertas-shopee-v2.md). Estoque positivo ERP seleciona o candidato; a campanha usa min(100, saldo permitido Shopee), sem alterar estoque geral.

## Publicação e operação

1. Aplicar a migration aditiva `20261210150000_ofertas_shopee_por_anuncio` e publicar o servidor.
2. Criar versão da habilidade Shopee e trocar somente a rotina indicada para o fluxo novo, preservando pausa, agenda e execuções existentes.
3. Atualizar a instalação do worker para a mesma revisão e reiniciá-lo. Worker antigo não anuncia a capacidade nova e não recebe essas tarefas.
4. Validar preflight e, em execução comercial autorizada, acompanhar recibos e status no Histórico. Testes locais não comprovam aceite na Shopee. Não executar jobs reais apenas para testar código.

## Egress

Não adiciona polling. Histórico consulta resumo, sem variantes/provas completas. Resumo tem até 100 períodos; detalhes continuam paginados. Cada fase grava um recibo limitado e agrupa eventos em lotes de até 30; o MCP local aceita até 128 KiB apenas para ofertas, preservando limite anterior nos demais fluxos. O checkpoint guarda candidatos somente do período atual. Há mais chamadas curtas por anúncio, em troca de recuperação localizada e ausência de releitura global. Não houve medição de tráfego ou economia monetária.
