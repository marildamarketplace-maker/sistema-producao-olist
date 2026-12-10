# Worker V2 de execução por etapas

O V2 executa a habilidade selecionada em etapas limitadas, com intenção antes das
ações externas, checkpoint persistido e reconciliação após interrupções. O fluxo
genérico e os adaptadores de impulsionamento e ofertas Shopee usam esse controle.
O V1 continua disponível pelo comando original. A instalação do código não ativa
o V2 nem converte execuções existentes.

Consultar também a [validação local e suas limitações](automatizacao-worker-v2-validacao.md).

## Compatibilidade e seleção do motor

| Configuração | V1 | V2 |
| --- | --- | --- |
| Comando | `pnpm worker:automatizacao` | `pnpm worker:automatizacao:v2` |
| Entrypoint | `scripts/automatizacao-worker.ts` | `scripts/automatizacao-worker-v2.ts` |
| Endpoint interno | `/api/interno/automatizacao` | `/api/interno/automatizacao-v2` |
| Contrato | Prompt monolítico legado | Protocolo 2 e checkpoints versionados por fluxo |
| Rotinas existentes | Permanecem V1 | Exige seleção explícita no formulário |

O iniciador `iniciar-worker.sh` mantém V1 por padrão. Use `iniciar-worker-v2.sh`
para selecionar V2 explicitamente, sem editar o arquivo da V1. O iniciador
compartilhado também respeita `AUTOMATIZACAO_WORKER_MOTOR=V2` quando não recebe uma
seleção explícita. Isso substitui somente o processo de rotinas, preservando a
configuração do worker de trabalhos IA. Um valor diferente de `V1` ou `V2` falha
antes de iniciar os consumidores. Não inicie os dois motores no mesmo perfil.

A escolha do motor fica registrada em cada execução. Alterar a rotina afeta novas
ocorrências; não converte tarefas pendentes, tentativas nem checkpoints. O servidor
filtra o motor antes da reserva, incluindo para consumidores V1 antigos que não
conhecem os novos campos.

Motor e fluxo são escolhas separadas no formulário. O rótulo do motor V2 é
**Execução por etapas com retomada**. Ao selecionar V2, o fluxo padrão é
`HABILIDADE_ETAPAS`; o operador pode escolher um adaptador específico:

| Fluxo | Trabalho autorizado |
| --- | --- |
| `HABILIDADE_ETAPAS` | Executar a habilidade selecionada, dividida em plano limitado, execução e verificação. Os alvos e ações são os da habilidade. |
| `SHOPEE_IMPULSIONAMENTO` | Selecionar candidatos no ERP, impulsionar gratuitamente e conferir o cronômetro na Shopee. |
| `SHOPEE_OFERTA_RELAMPAGO` | Preparar candidatos, reconhecer/criar a oferta, preencher e verificar produtos na mesma campanha Shopee. |

O nome da rotina ou da habilidade não determina o adaptador por expressão ou
palavra-chave. A seleção é explícita e precisa combinar com a habilidade. Ao
editar, o fluxo já salvo é preservado. No fluxo de ofertas, instruções de outros
canais não ampliam o escopo: a execução permanece limitada à Shopee.

As responsabilidades permanecem pequenas: fila e persistência controlam transições,
o runner conduz uma fase, o prompt define o trabalho comercial e a interface expõe
progresso (S). O protocolo permite acrescentar o V2 sem substituir o contrato V1
(O/L). As operações têm contratos específicos (I), e fila, executor e relógio são
injetáveis nos testes (D), sem criar uma hierarquia de classes.

## Fluxo genérico e impulsionamento

### Piloto de impulsionamento com resultado durável

O consumidor com capacidade `impulsionamento-shopee.etapas.v4` recebe um alvo
compacto por fase. Depois da preparação existente, `CONFERIR` abre o anúncio/menu
somente para leitura, sem intenção comercial. Uma disponibilidade salva há até
90 segundos permite reservar `IMPULSIONAR` para o mesmo anúncio; a intenção é
persistida antes de qualquer submissão. O agente deve usar referências atuais,
inspecionar visibilidade/habilitação e limitar a abertura do menu a uma tentativa.
Cronômetro preexistente vira `JA_ATIVO`, sem atribuir uma ação nova ao lote.

O MCP local `progresso.registrar_resultado` recebe somente etapa, anúncio,
situação, horário, cronômetro e categoria de motivo. A ponte HTTP escuta apenas
em loopback, tem token aleatório exclusivo da fase e limita o corpo a 16 KiB.
O processo MCP não recebe credenciais do ERP. O servidor valida posse, aplicativo,
lease, revisão, alvo e intenção; constrói o checkpoint e grava o resultado na mesma
transação. Replay idêntico recebe ACK; um resultado diferente é recusado.
ACK confirma persistência, não conclusão da rotina. Para uma nova ação confirmada,
exige-se evento de snapshot posterior ao clique na mesma fase.

Duas falhas de leitura sem avanço no mesmo anúncio e tipo de etapa bloqueiam a
rodada. A recuperação de leitura preserva a fase e não refaz a seleção; retomada
manual inicia outro orçamento de falhas. Uma ação possivelmente submetida continua
exigindo reconciliação e quarentena quando não há prova de encerramento. Uma prova
já persistida sobrevive à interrupção posterior do CLI. Cancelamento continua
preservando os efeitos confirmados e vale pela próxima renovação.

Quando a meta ou o esgotamento previsto no contrato foi atingido, o servidor
encerra usando os resultados pós-ação já aceitos, desde que todos os anúncios
confirmados tenham cronômetros ainda válidos e a fase tenha encerramento comprovado.
Não despacha uma auditoria completa adicional. Históricos anteriores sem essas
provas usam `CONFERIR_FINAL`, um anúncio por fase. Continuações com avanço ficam
imediatamente disponíveis; falhas mantêm backoff. O limite por fase segue em cinco
minutos, sem aumentar automaticamente o orçamento de preparação.

Consumidores v3 conservam o contrato anterior. Publicar o servidor não atualiza
o processo da VM: o novo consumidor precisa do checkout atualizado e reinício.
V1, ofertas e habilidade genérica preservam seus contratos. O piloto não altera
schema, launcher, RLS, fonte do calendário nem integrações comerciais.

Egress: resultado compacto e consultas com projeções/limites, sem catálogo inteiro.
Há um POST adicional por fase e leituras de eventos para validar provas; o prompt
comercial envia apenas o candidato do alvo. Evitar a auditoria repetida reduz
chamadas quando já existem provas aceitas, mas bytes e custos em produção não
foram medidos. Não há promessa de economia monetária.

Validação local do piloto em 10/12/2026: suíte de automação com 370 testes
aprovados e um teste de browser persistente desativado; após os ajustes finais,
54 regressões focadas passaram, incluindo MCP real em loopback, PostgreSQL
temporário, interrupção após ACK, quarentena e conclusão determinística. TypeScript,
ESLint dos arquivos alterados e build Next passaram (build com avisos preexistentes).
O bootstrap do pnpm não conseguiu verificar/obter a versão fixada; foram usados
os binários já instalados, sem alterar dependências ou lockfile. Sem acesso à VM
ou validação comercial na Shopee real.

O checkpoint de etapas usa `versao: 2` e identifica o fluxo. O checkpoint legado
de ofertas permanece em `versao: 1`; o histórico e os contratos de recuperação
existentes são preservados. A versão do checkpoint é distinta do número do
protocolo HTTP. Habilidade em etapas não transforma o worker em uma ferramenta
com acesso irrestrito: as capacidades disponíveis e as regras da habilidade
continuam limitando as ações possíveis.

As fases são **PREPARAR**, **EXECUTAR** e **VERIFICAR**. A preparação registra o
objetivo e um plano limitado. A execução processa somente a etapa autorizada e
salva o progresso; uma mutação exige intenção persistida antes do despacho. A
verificação confere o estado remoto antes de concluir. Uma interrupção força nova
reconciliação; plano, alvos e confirmações não são apagados para reiniciar do zero.
Mudanças de horário, isoladamente, não contam como avanço comercial. Login,
CAPTCHA, ausência de dados/ferramenta ou efeito incerto devem
ser relatados, sem inventar conclusão ou ampliar o escopo da habilidade.

No impulsionamento Shopee, o saldo e a prioridade vêm exclusivamente dos produtos
parados no ERP. O adaptador limita a ação a até quatro anúncios distintos, segundo
as vagas reais, e confirma o cronômetro depois de reabrir o menu. Anúncios que já
estavam impulsionados não são atribuídos à execução atual. Vagas esgotadas
comprovadas encerram normalmente, inclusive com zero novas ações; não há espera
de quatro horas nem tentativa de publicidade paga para contornar o limite.

O histórico diferencia etapas confirmadas, anúncios impulsionados e anúncios
habilitados em oferta. Campos de campanha e prazos futuros pertencem ao adaptador
de ofertas; não são exigidos para rotinas genéricas ou impulsionamento.

## Disparo pelo botão Testar rotina

O botão enfileira trabalho real mesmo com a rotina pausada. O resultado do disparo
aparece junto ao botão, com o motor efetivo, o identificador da execução e acesso
ao Histórico. Enfileiramento não é conclusão. O worker correspondente e o modo
liberado do navegador precisam estar disponíveis para consumir o trabalho.

Uma execução anterior é reaproveitada somente com motor e fluxo compatíveis com
o cadastro atual. Se a rotina mudou de V1 para V2, o botão informa conflito em vez
de anunciar que uma execução antiga V1 rodará no consumidor V2. O conflito exibe a
configuração anterior e a atual no próprio cartão. Primeiro confira o fluxo
salvo: para impulsionar, escolha **Impulsionamento gratuito Shopee** em Editar.

Para adotar a configuração atual na mesma rotina, o operador pode conferir o
resultado remoto anterior, confirmar o encerramento das chamadas e usar **Iniciar
nova execução com a configuração atual**. A operação marca a origem como
`SUBSTITUIDA` e cria uma sucessora vinculada com a habilidade, versão, motor e
fluxo atuais, em uma única transação. Preserva todo o histórico anterior; não
copia checkpoint, intenção ou progresso de um fluxo incompatível. Repetir a mesma
solicitação retorna a sucessora existente. A rotina mantém sua agenda e seu estado
ativa/pausada; somente a nova execução é enfileirada para agora.

As confirmações não contornam a validação do servidor. Reserva, worker ou tentativa
em andamento, intenção aberta e navegador ocupado ou em quarentena impedem a
substituição. A revisão da rotina evita usar uma configuração alterada depois do
conflito. Não há conversão automática, exclusão de tentativas nem comprovação
automática de efeitos remotos. Para retomar o mesmo trabalho V2, continuam
disponíveis as ações separadas do Histórico. Não inicie consumidores V1 e V2 no
mesmo perfil para tentar destravar a fila.

O feedback fica no cartão da rotina em desktop e mobile, com mensagens de estado
e erro acessíveis, controles de pelo menos 44 px e quebra de identificadores
longos. Não há polling ou consulta adicional para produzir esse retorno: ele usa
os campos pequenos da própria resposta do disparo.

## Detalhes de uma execução

No Histórico, **Ver detalhes** abre `/automatizacao/historico/<execucaoId>`.
A URL identifica uma execução V1 ou V2 e preserva as seções abertas e as páginas
selecionadas de tentativas e eventos. **Voltar ao Histórico** retorna à rotina.

Use **Atualizar** ou F5 para consultar os dados novamente. O botão renova o resumo
e os detalhes visíveis sem executar a rotina; falhas de consulta mantêm os dados
anteriores identificados e permitem nova tentativa. A tela informa o horário da
consulta do resumo em Brasília. Não há atualização periódica.

O endpoint individual exige a mesma permissão de visualização do Histórico e
consulta pelo ID e aplicativo. Busca somente os campos apresentados e as dez
tentativas mais recentes; páginas adicionais de tentativas e eventos continuam
sob demanda, com os limites existentes. Atualizar uma execução não recarrega
a listagem do histórico nem os filtros de rotinas e habilidades.

## Persistência e fases de ofertas Shopee

1. **Preparar:** conferir loja, acesso, ofertas existentes e período; consultar o
   calendário e o saldo físico do ERP, com paginação limitada. Sem candidatos
   comprovados, não criar uma oferta vazia.
2. **Criar:** registrar a intenção, conferir novamente o prazo, criar somente o
   período autorizado e retornar a identidade salva da campanha.
3. **Preencher:** registrar a intenção e incluir um lote limitado na mesma oferta;
   configurar 15%, estoque de campanha de até 100 por variante, respeitando o
   saldo permitido e físico, habilitar e salvar.
4. **Verificar:** reabrir a oferta e conferir anúncios únicos habilitados, variantes,
   desconto, estoque de campanha e compra sem limite. Capacidade não é quantidade
   habilitada. Zero habilitados não recebe sucesso.

O checkpoint guarda dados de negócio, a campanha e sua janela original, a fonte,
os candidatos e o resultado confirmado. Não guarda referências de elementos DOM
nem trata formulário aberto como progresso salvo. Cada retomada revalida os dados
atuais antes de escrever; nunca altera datas para contornar o início da oferta.

`anunciosConfirmados` preserva a última confirmação válida de cada anúncio e suas
variantes. `observacoesRemotas` registra separadamente a leitura atual, com data,
estado `CONFIRMADO`/`PENDENTE` e motivo limitado. Uma variante desabilitada ou
incompleta deixa o anúncio pendente sem apagar o histórico; após reconciliação,
ele pode voltar ao lote de preenchimento para reparar somente o faltante na mesma
oferta. Alterações exigem snapshot da reserva atual e, no preenchimento, ficam
restritas ao lote da intenção. O resumo e a conclusão usam o estado atual.
Enquanto pendente, o histórico pode conservar o preço e o estoque de campanha
anteriores. A reconfirmação exige os parâmetros atuais dos candidatos, com 15% e
o estoque permitido; atualizar esses parâmetros também exige leitura comprovada.

Checkpoints antigos sem observações remotas passam por `PREPARAR`. O preenchimento
reabre e confere o lote antes de reparar; atualizar o estado exige leitura recente
e snapshot da reserva atual. A fase autorizada fica ancorada ao início da reserva.
O campo adicional tem no máximo 20 observações, sem histórico ilimitado ou mídia;
não exige migration. Datas atualizadas isoladamente não contam como progresso.

Os limites ficam centralizados em `src/lib/automatizacao/protocolo-v2.ts`.
O padrão é 300 segundos (cinco minutos) por fase, até cinco anúncios por lote, três falhas
recuperáveis, duas repetições sem avanço e até 100 fases ou duas horas por rodada.
Continuação normal volta à fila sem consumir as tentativas de falha. Erros
recuperáveis usam backoff e reconciliação, com limite de falhas, fases, duração
total e repetições sem avanço. Heartbeat e ferramenta concluída não contam como
progresso comercial.

A retomada manual explícita abre uma nova rodada de orçamento, com auditoria dos
contadores anteriores, preservando a janela e o progresso comercial. Retomadas
automáticas não renovam esse orçamento. Um período já iniciado continua bloqueado.

## Navegador exclusivo e resultado incerto

O controle do navegador é conservador por aplicativo. Depois de configurar o
recurso, V1 e V2 usam o mesmo controle, inclusive entre rotinas diferentes. Os dois
binários podem ficar instalados, mas somente o motor selecionado recebe trabalho
para o perfil compartilhado.

Uma lease vencida ou o encerramento do CLI não comprovam que uma chamada no
Chromium/MCP persistente terminou. Timeout, perda de posse ou submissão incerta
podem colocar o recurso em **quarentena**, suspendendo novas escritas. Login,
CAPTCHA, MFA e verificação de tráfego exigem intervenção, sem tentativa de contorno.

Para trocar o motor ou liberar quarentena, o operador deve parar o consumidor,
conferir o navegador/MCP, confirmar o encerramento das chamadas e usar o controle
de navegador na tela de rotinas. A confirmação usa revisão do recurso para evitar
concorrência. A tela não autoriza confirmar apenas porque passou o prazo.

No retorno ao V1, os trabalhos V2 ficam estacionados com seu histórico e
checkpoint. O V1 recebe somente trabalhos V1; não transforma nem reenvia uma
campanha V2 automaticamente. Uma ação remota incerta continua exigindo
reconciliação.

## Histórico e instruções corrigidas

- **Retomar execução original:** preserva a versão da tarefa, o motor, o alvo e o
  progresso compatível. Resolver o impedimento vem antes da retomada.
- **Aplicar versão atual e continuar:** cria uma execução vinculada com a instrução
  atual, preservando motor e contexto comercial. A transferência é atômica e
  idempotente; a origem substituída não pode ser retomada.

Uma instrução nova não muda implicitamente o motor. Checkpoint incompatível não é
apagado para reiniciar do zero. O histórico distingue a versão da habilidade, o
motor, o protocolo, o build do worker, o CLI e o hash do prompt efetivo.
O hash do contexto versionado permanece no snapshot da tarefa; o evento
`fase_preparada` registra separadamente o SHA-256 do texto exato enviado ao CLI,
incluindo fase, checkpoint e lote, sem persistir esse texto nos logs.

## Logs, privacidade e egress

O observer opcional do CLI projeta apenas tipos de evento, nomes de ferramentas
permitidos, identificadores opacos e duração. Não envia argumentos, respostas de
ferramentas, texto do agente, raciocínio, cookies, credenciais ou conteúdo de páginas
para os eventos operacionais. Falha ao registrar os eventos interrompe a fase
de forma conservadora. O contrato dos consumidores antigos do CLI é preservado.
O V2 não solicita screenshots de rotina nem transporta o campo opcional de evidência
para o WhatsApp. Isso evita capturas sem consumidor e payloads de imagem no fluxo
JSONL limitado; o comportamento de evidência do V1 permanece disponível.

O histórico usa um resumo pequeno; detalhes de eventos são carregados sob demanda,
com paginação e limites. Checkpoints, lotes de eventos e tentativas têm tetos; não
há snapshot por heartbeat nem download recorrente do catálogo completo. A
reconciliação acrescenta leituras necessárias à consistência. Medir bytes e chamadas
no piloto; os tetos de contrato não constituem medição de tráfego real ou economia
monetária.

A separação do estado remoto acrescenta até 20 observações curtas ao checkpoint.
Em um exemplo sintético com IDs de 30 dígitos e timestamps ISO de 24 caracteres,
o campo adicionou 2.682 bytes ao JSON; não é medição de egress faturado. A validação
consulta a fase ancorada com projeção dos metadados e, ao alterar o estado, exige
um registro de snapshot da reserva com projeção apenas do ID. Não há varredura de
históricos completos nem mídia adicional; preservam-se os limites por fase e lote.

Em uma medição sintética com 20 anúncios e quatro variantes por anúncio, o
checkpoint serializado ocupou **22.962 bytes**. Isso mede o JSON compacto do fixture,
não tráfego real do banco ou da VM. O contrato e o CHECK do banco limitam o
checkpoint a **256.000 bytes de `jsonb::text` em UTF-8**, incluindo espaços estruturais
e a expansão decimal dos números em notação científica. Contrato e fila compartilham
a mesma medição e reservam o crescimento do cabeçalho de reconciliação e do envelope
máximo da intenção, conforme os limites do protocolo e o período conhecido. Essa
projeção é apenas um orçamento; não é persistida. Assim o progresso aceito tem espaço
para interromper, arquivar a intenção e retomar sem exceder o CHECK.
Não se usa o tamanho do JSON compacto para esse teto. Unicode que
o JSONB não representa também é recusado pelo contrato. O CHECK original é preservado,
sem migration ou consulta extra ao banco para calcular o tamanho.
Os eventos permanecem limitados a 300 por fase e 6.000 por execução. Eventos de execuções encerradas
ficam elegíveis para limpeza após 30 dias, em lotes de até 100 na primeira fase de
novos trabalhos; isso não garante exclusão exatamente no trigésimo dia. Checkpoints
e histórico necessários à recuperação permanecem preservados.

Os testes locais usam PostgreSQL em memória e subprocessos simulados, sem chamar o
Codex pago ou alterar marketplaces. A observação de ferramenta concluída não
certifica o que a Shopee salvou; a conferência comercial continua obrigatória.

## Preparação para implantação

Esta sequência exige implantação separada. Não iniciar o consumidor antes de
aplicar o backend compatível e a migration revisada.

1. Aplicar as migrations aditivas do V2 e dos novos fluxos pelo procedimento do
   projeto, publicar a API compatível e conferir que V1 continua executando seus
   trabalhos legados. A ampliação dos CHECKs não converte registros existentes.
2. Reutilizar a credencial V1 já cadastrada em `AUTOMATIZACAO_WORKERS`, sem alterar
   o valor da variável na Vercel. Entradas legadas sem `motores`, ou com `V1`, também
   autenticam o endpoint V2 no mesmo aplicativo. Uma credencial exclusiva `V2`
   continua sem autorizar o endpoint V1. A seleção do motor na rotina e no navegador
   permanece obrigatória; autenticar o worker não converte trabalhos existentes.
3. Na VM, instalar o checkout com as dependências travadas e reutilizar o arquivo
   privado `~/.config/meury-worker/worker.env`, acessível somente ao operador.
   O V2 usa `AUTOMATIZACAO_WORKER_TOKEN` existente; `AUTOMATIZACAO_V2_WORKER_TOKEN`
   é um override opcional e tem precedência quando preenchido. Não é necessário
   copiar ou gerar outro token. Reutilizar também a autenticação ChatGPT do CLI e
   o navegador persistente local.

O V2 carrega automaticamente `~/.config/meury-worker/worker.env` e, se existir,
`worker-v2.env`. A precedência é ambiente do processo > arquivo V2 > arquivo V1.
O serviço e o iniciador de terminal carregam ambos os arquivos nessa ordem. Não
use `node --env-file=worker.env` isoladamente quando quiser que o autocarregamento
aplique overrides: os valores já presentes no processo têm precedência.

Sem configuração adicional de token, build ou versão, o V2:

- Reutiliza `AUTOMATIZACAO_WORKER_TOKEN` e `AUTOMATIZACAO_ERP_URL` da V1.
- Identifica o build pelo `git HEAD` do checkout e a versão pelo `codex --version`.
  Pins explícitos continuam válidos; versão do CLI divergente impede a partida.
- Usa `AUTOMATIZACAO_BROWSER_ENABLED=true` e MCP persistente em
  `http://127.0.0.1:8931/mcp` quando ausentes. Valores explícitos inválidos não são
  corrigidos silenciosamente. O serviço de navegador precisa estar ativo.
- Preserva `CODEX_CLI_PATH`, `HOME` e `CODEX_HOME` da instalação existente; o login
  ChatGPT deve pertencer ao usuário que executa o worker.

No terminal da VM, após publicar o backend compatível e atualizar o checkout:

```bash
cd ~/sistema-producao-olist
bash iniciar-worker-v2.sh --validar
bash iniciar-worker-v2.sh
```

O iniciador prepara/atualiza a instalação como na V1. `--validar` executa somente
o preflight, sem iniciar consumidores de rotinas ou IA. Para conferir um checkout
já instalado, sem Git pull ou instalação de dependências, use
`pnpm worker:automatizacao:v2:validar` ou
`node --import tsx scripts/automatizacao-worker-v2.ts --validar`.

Antes da primeira reserva, o preflight confere configuração, build, CLI e opções
necessárias, login ChatGPT e a API autenticada (`acao: validar`). A API lê somente
o recurso de navegador do aplicativo, sem reservar tarefas, alterar leases ou
trocar o motor. Modo V1, ocupação ou quarentena exigem a ação indicada no log.
O consumidor novo anuncia as três capacidades e exige a confirmação delas na
resposta; um backend que conhece apenas ofertas falha antes de conectar ao MCP
ou reservar trabalho. A validação de consumidores antigos sem capacidades mantém
o formato anterior da resposta.
Só depois confere handshake MCP, as ferramentas configuradas e a conexão com
Chromium listando abas, sem navegar ou alterar páginas. Encerra apenas sua sessão
MCP; o Chromium independente por CDP permanece aberto. As chamadas são limitadas,
com timeout e limite de bytes; não é executado um prompt pago para testar o CLI.

`V2_CONFIGURACAO_OK` identifica a configuração conferida. Em falha,
`V2_CONFIGURACAO_INVALIDA` traz código e orientação fixos; respostas privadas,
tokens, títulos/URLs das abas e stderr não entram no log. Um backend antigo sem a
operação `validar` é incompatível e impede iniciar, antes de qualquer reserva.
O preflight comprova os requisitos técnicos naquele instante, sem garantir login
nos marketplaces, ausência de CAPTCHA ou sucesso comercial. A exclusividade e a
posse continuam sendo verificadas atomicamente ao reservar uma fase.

O custo adicional é uma leitura de até um recurso por inicialização e chamadas
MCP locais limitadas (sem mídia e sem varredura de catálogo). Não há novo polling;
a resposta remota inclui protocolo, modo, estado e as capacidades solicitadas.
Não foi medido tráfego
real nem custo faturado da VM nesta alteração.

Para separar a credencial no futuro, pode-se cadastrar uma entrada com
`motores: ["V2"]` no servidor e definir `AUTOMATIZACAO_V2_WORKER_TOKEN` na VM.

4. Parar V1 no perfil compartilhado e confirmar que não há chamadas em andamento.
   Na interface, escolher o modo V2 e configurar explicitamente motor, fluxo e
   habilidade da rotina. Não reativar V1 em paralelo no mesmo perfil.
5. Para operação por systemd, revisar os caminhos de
   `docs/systemd/meury-worker-v2.service`, instalar a unidade e executar
   `systemctl daemon-reload` antes de habilitá-la. O serviço é separado do navegador
   e não substitui o entrypoint V1. Não executar o serviço e o iniciador de terminal
   simultaneamente para o mesmo perfil.
6. Para um piloto autorizado, configurar `AUTOMATIZACAO_V2_TAMANHO_LOTE=1` e
   `AUTOMATIZACAO_V2_MAX_FASES_POR_PROCESSO=1`. O processo executa uma fase e encerra
   normalmente, preservando o trabalho na fila. Habilidades genéricas e
   impulsionamento já executam somente uma etapa por fase, independentemente do
   tamanho de lote das ofertas. No impulsionamento, conferir a primeira ação por
   cronômetro antes de continuar. Nas ofertas, avançar pelas fases em execuções
   controladas e reabrir a oferta após salvar o primeiro anúncio para comprovar as
   variantes. Esses limites não mudam a capacidade real nem tornam uma oferta
   parcial concluída. Remover o limite de fases por processo e restaurar o lote
   padrão de cinco somente depois dessa verificação; então validar preenchimento
   até 20 quando houver candidatos, recuperação e retorno ao V1. O serviço usa
   `Restart=on-failure`, portanto não reinicia uma saída normal do piloto.

O fluxo brasileiro atual, o acesso normal à Shopee, as versões reais da VM e os
eventos MCP da versão instalada precisam ser confirmados nesse piloto. Permitir
cliques para filtros e paginação não fornece um bloqueio determinístico de cada
ação da página: o escopo de leitura das fases é instruído pelo prompt e validado
pelo resultado; o MCP permanece restrito à lista existente de ferramentas, sem
JavaScript arbitrário nem upload de arquivos.
