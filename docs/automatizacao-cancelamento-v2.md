# Cancelamento V2 e preparação do impulsionamento Shopee

Cancelar execução é uma ação por trabalho, protegida por `podeIntervirAutomatizacao`
e escopo de aplicativo no servidor. Pausar rotina continua impedindo apenas novos
agendamentos. O cancelamento é durável e idempotente; a trava do aplicativo
serializa o pedido com reserva, intenção e finalização.

## Estados e consumidor

- Sem reserva, chamada ou intenção pendente, um trabalho na fila termina CANCELADA.
- Durante execução, `cancelamentoSolicitadoEm` registra o pedido. O servidor recusa
  novas intenções e reservas, mas aceita eventos e o relatório de encerramento.
- A renovação existente, a cada 15 segundos, retorna `cancelar=true`. O worker
  interrompe o agente. Uma ação já enviada ao MCP persistente pode terminar.
- Só há CANCELADA com prova de encerramento. Sem prova, mantém QUARENTENA e
  intenção/checkpoint. A confirmação do operador no controle do browser pode
  encerrar o cancelamento, sem reenfileirar o trabalho.
- Finalização anterior ao pedido permanece terminal. Pedido anterior à finalização
  preserva os efeitos observados e impede continuação. Retomadas de execuções
  com cancelamento solicitado são recusadas; uma nova ocorrência exige conferir
  o estado remoto.

As capacidades do consumidor passam a `ofertas-shopee.etapas.v2`,
`habilidade.etapas.v2` e `impulsionamento-shopee.etapas.v3` (o protocolo permanece 2).
Consumidores antigos falham na negociação e não reservam trabalho após publicar
esta API. Publicar aplicação e worker compatíveis com as rotinas pausadas.

## Preparação Shopee

O botão Testar rotina registra SOLICITACAO_MANUAL_IMEDIATA na execução e a torna
disponível imediatamente. Esse registro é criado pelo servidor após a autorização
de intervenção e dispensa apenas o intervalo entre lotes daquela execução. Não muda
o cooldown da rotina nem libera outras ocorrências. Quarentena, exclusividade do
navegador, fonte atual, prioridade e confirmação dos cronômetros continuam exigidas.
O evento também permite identificar o pedido manual antes da primeira fase.

Ao testar, uma execução aberta tem precedência. Se não houver execução aberta,
considera-se a ocorrência mais recente, desempatada por geração e ID. Uma ocorrência
cancelada, concluída ou substituída não permite recuperar uma falha histórica mais
antiga como bloqueio: o teste cria outra execução, preservando o histórico.

Usar somente o calendário de divulgação do mês atual em America/Sao_Paulo,
`etapa=divulgar&ordem=estoque_desc`, recarregando a fonte em cada execução.
`fonte.calendario` registra origem, mês, ano e instante da leitura. Uma intenção de
impulsionamento exige fonte atual e verificação recente. Checkpoint antigo sem
origem recebe falha explícita antes de novas ações, preservando o histórico.

Quando a fonte vence entre ações do mesmo lote, PREPARAR atualiza o calendário e
revalida os candidatos pendentes, reutilizando os IDs já vinculados. Não refaz buscas
na Shopee nem coleta outros produtos enquanto o lote preparado puder atingir a meta.
Somente o alvo de uma intenção incerta exige reconciliação imediata; confirmações
anteriores são preservadas e os cronômetros são conferidos na verificação final.
EXECUTAR consulta apenas o anúncio autorizado, sem reiniciar a seleção no ERP.
O prazo de validade da fonte continua em cinco minutos; datas não são renovadas sem
leitura e divergências de prioridade impedem a próxima ação.

O orçamento permanece acumulado ao alternar PREPARAR e EXECUTAR de leitura;
uma simples troca de fase não zera contadores nem concede outro timeout completo.
Uma resolução aceita por checkpoint fica registrada pelo servidor, para não cobrar
novamente a mesma fase ao finalizar.

Os campos de orçamento pertencem ao servidor: `preparacaoInicioEm` e
`preparacaoFases`. Cinco minutos corridos, incluindo esperas, ou três fases sem
resolver candidato encerram com FALHA_FINAL e exigem retomada manual. O timeout
da próxima fase é limitado ao tempo restante. Página nova, candidato coletado e
repetição de descarte não reiniciam o orçamento; vínculo novo ou inelegibilidade
individual inédita comprovada representam resolução. O teto global permanece.

Uma nova fase de preparação exige pelo menos 60 segundos restantes; abaixo disso
encerra sem despachar o CLI e registra o limite para retomada manual. O piso evita
iniciar uma fase de poucos segundos e não reinicia o orçamento acumulado.

Falhas do consumidor registram `diagnostico_fase` com etapa (executor, resposta,
transição ou conclusão), categoria fixa e nomes permitidos dos campos inválidos.
Falhas de ferramentas registram `motivoFalha` categórico, inclusive timeout, alvo
ambíguo, referência desatualizada ou elemento indisponível. Mensagens, argumentos,
conteúdo da página, valores inválidos e credenciais não entram no histórico.
Esses diagnósticos exigem o consumidor atualizado; não afrouxam a quarentena nem
comprovam que uma ação remota terminou.

## Conferência final por anúncio

O servidor inicia `impulsionamento.verificacaoFinal` ao reservar VERIFICAR e ancora
o instante inicial. Cada fase consulta somente o próximo anúncio confirmado ainda
sem leitura final. Acrescenta um registro com ID, data e cronômetro observado;
as leituras anteriores e os impulsionamentos confirmados não podem ser apagados ou
reescritos. Cada ID novo conta como avanço; atualizar somente datas não conta.
Snapshot remoto continua obrigatório, e esta fase não permite novas intenções.

O conjunto deve terminar em até vinte minutos, com todos os cronômetros ainda
ativos, sem exigir releitura simultânea em cinco minutos. Se a janela vencer, o
servidor inicia outra rodada de conferência, preservando os impulsionamentos. Um
timeout conserva o progresso aceito; a retomada de um lote completo não volta ao
ERP nem impulsiona de novo, apenas reconcilia por leitura e continua VERIFICAR.
Enquanto houver chamada incerta, a quarentena continua exigindo prova de término.

O orçamento de seleção (cinco minutos/três fases) não se aplica à reconciliação de
um lote cuja seleção já terminou: meta confirmada, vagas esgotadas ou fonte esgotada
com todos os candidatos resolvidos. Isso vale tanto na reserva como na finalização,
mesmo se o checkpoint voltou para PREPARAR após uma falha de conferência. Permanecem
os limites de falhas técnicas, ausência de progresso, fases e duração global.

O consumidor precisa anunciar `impulsionamento-shopee.etapas.v3` antes de receber
o novo checkpoint; consumidores antigos falham na negociação antes de reservar.

Erros de contrato incluem até dez caminhos internos (por exemplo,
`checkpoint.plano.[2].evidencia`) e códigos Zod como `too_big`. Nomes de propriedades
vêm do schema do servidor; chaves externas desconhecidas viram `*`. Valores e
mensagens de erro continuam excluídos.

A navegação completa para o calendário sem parâmetro de página executa uma nova
consulta de estoque ao carregar a tabela. A rotina verifica o horário exibido em
"Estoque e ordem consultados em", filtros e saldos; não exige um segundo clique em
Atualizar após essa leitura. Se o clique falhar, tenta uma navegação completa apenas
uma vez. Sem tabela nova confirmada, retorna falha recuperável sem visitar anúncios.

Preparar até cinco candidatos por chamada e resolver os vínculos antes de outra
página. Manter posição/cursor e não declarar cobertura integral de uma página
parcialmente lida. O checkpoint tem teto de 100 candidatos; chegar ao teto sem
conclusão exige pendência, nunca declaração de fonte esgotada. O máximo comercial
continua quatro anúncios distintos conforme vagas, com cronômetro observado.

`impulsionamentoLiberadoEm` na rotina preserva o intervalo conservador entre lotes
sem depender do histórico. Novas confirmações atualizam-no na mesma transação
da primeira persistência, tanto por checkpoint como por finalização, preservando
um intervalo maior já existente. Repetir a confirmação não o prorroga novamente;
continuações do mesmo lote preservam confirmações e o limite original.

## Limpeza inicial de histórico

`limparHistoricoRotinas` é uma operação explícita de manutenção, sem endpoint público.
Exige confirmação de chamadas encerradas, rotinas pausadas, ausência de reserva,
execução ativa, intenção e tentativa aberta. A revisão SHA-256 do conjunto de IDs
precisa coincidir com a prévia; uma repetição após novos trabalhos falha em vez de
ampliar silenciosamente a exclusão. Limite de 100 mil execuções por transação.

A transação mantém cursor pelo menos no corte informado, preserva cooldown
existente e, na falta de certeza sobre efeitos históricos do impulsionamento,
aguarda conservadoramente quatro horas desde a manutenção. Exclui vínculos de
avisos, eventos, tentativas, linhagem, execuções e disparos do aplicativo; preserva
as notificações, habilidades, versões e rotinas. Não libera o browser da quarentena.
A limpeza não desfaz ações já realizadas nos marketplaces.

## Validação e egress

Testes unitários, integração em PostgreSQL em memória e Chrome local cobrem os
contratos, persistência, limites, provas de encerramento e controles de interface.
Não usar marketplaces nem integrações pagas para validar. O navegador usa fixtures;
emulação de viewport não equivale a dispositivo físico. Consultar o relatório da
entrega para os totais e o estado real de publicação/limpeza.

Sem polling adicional: reutiliza a renovação e a atualização manual do histórico.
A listagem recebe apenas a data do pedido e contadores pequenos; o checkpoint não
é enviado ao browser. A manutenção projeta somente IDs para calcular a revisão,
com limite explícito, sem transferir resultados completos. Não há medição de
bytes ou economia monetária em produção.

## Aplicação em 9 de dezembro de 2026

A migration foi aplicada no Supabase e registrada com o checksum correspondente
no histórico Prisma. A limpeza inicial foi executada em transação, conferindo a
revisão dos 241 IDs e recusando chamadas/reservas/intenção ativas. Foram removidas
241 execuções, 305 tentativas, 168 eventos e 250 disparos. A consulta posterior
confirmou histórico vazio, 13 rotinas pausadas e as mesmas 646 notificações.
O browser permaneceu em QUARENTENA; seu encerramento foi relatado pelo operador,
sem liberar automaticamente o recurso. O cooldown conservador ficou até
9 de dezembro às 17h20, America/Sao_Paulo.

A suíte completa de automatização passou com 356 testes e um opcional ignorado;
o teste adicional de autorização/idempotência da API também passou (357 aprovados
no conjunto). TypeScript, ESLint dos arquivos alterados e build Next passaram.
O pnpm ficou sem resposta ao tentar resolver sua versão; as verificações usaram
as dependências locais. Chrome headless validou cancelamento por teclado,
prevenção de clique duplicado, permissões, feedback e overflow em 375px e 1366px,
com temas claro/escuro e dados simulados. Não houve impulsionamento real.

A aplicação publica pelo pipeline da Vercel. A atualização e a versão do consumidor
na VM precisam ser confirmadas separadamente antes de liberar o navegador.

A revisão acrescentou regressões para orçamento preservado em EXECUTAR de leitura,
intervalo registrado por checkpoint sem dupla prorrogação e anúncio já ativo que
não pode voltar a pendente. A suíte serial passou com 359 testes e um opcional
ignorado; o caso adicional de monotonicidade também passou. Build, TypeScript e
lint passaram. A versão em revisão não acrescenta migrations ou polling; uma
consulta limitada por reserva identifica resolução já persistida no checkpoint.
