# Worker V2 de ofertas Shopee

O V2 executa ofertas Shopee em fases limitadas, com intenção antes das ações
comerciais, checkpoint persistido e reconciliação da mesma campanha. O V1 continua
disponível pelo comando original. A instalação do código não ativa o V2.

Consultar também a [validação local e suas limitações](automatizacao-worker-v2-validacao.md).

## Compatibilidade e seleção do motor

| Configuração | V1 | V2 |
| --- | --- | --- |
| Comando | `pnpm worker:automatizacao` | `pnpm worker:automatizacao:v2` |
| Entrypoint | `scripts/automatizacao-worker.ts` | `scripts/automatizacao-worker-v2.ts` |
| Endpoint interno | `/api/interno/automatizacao` | `/api/interno/automatizacao-v2` |
| Contrato | Prompt monolítico legado | Protocolo 2 e checkpoints versionados |
| Rotinas existentes | Permanecem V1 | Exige seleção explícita no formulário |

O iniciador `iniciar-worker.sh` mantém V1 por padrão. Para selecionar o consumidor
V2 nesse iniciador, configure `AUTOMATIZACAO_WORKER_MOTOR=V2`; isso substitui
somente o processo de rotinas, preservando a configuração do worker de trabalhos
IA. Um valor diferente de `V1` ou `V2` falha antes de iniciar os consumidores.

A escolha do motor fica registrada em cada execução. Alterar a rotina afeta novas
ocorrências; não converte tarefas pendentes, tentativas nem checkpoints. O servidor
filtra o motor antes da reserva, incluindo para consumidores V1 antigos que não
conhecem os novos campos.

O primeiro fluxo V2 é `SHOPEE_OFERTA_RELAMPAGO`. A habilidade pode conter instruções
de outros canais, mas o prompt de cada fase limita a execução à Shopee. TikTok não
é executado incidentalmente pelo V2.

As responsabilidades permanecem pequenas: fila e persistência controlam transições,
o runner conduz uma fase, o prompt define o trabalho comercial e a interface expõe
progresso (S). O protocolo permite acrescentar o V2 sem substituir o contrato V1
(O/L). As operações têm contratos específicos (I), e fila, executor e relógio são
injetáveis nos testes (D), sem criar uma hierarquia de classes.

## Persistência e fases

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
O padrão é 180 segundos por fase, até cinco anúncios por lote, três falhas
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

1. Aplicar a migration aditiva do V2 pelo procedimento do projeto, publicar a API
   compatível e conferir que V1 continua executando seus trabalhos legados.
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

O serviço carrega `worker.env` e, se existir, `worker-v2.env` depois dele para
overrides locais. Build e versão exata do CLI continuam requisitos independentes
da credencial. Configuração não secreta necessária no ambiente do processo:

```dotenv
AUTOMATIZACAO_ERP_URL=https://sistema.meuryshop.com.br
AUTOMATIZACAO_CODEX_VERSION=VERSAO_EXATA_INSTALADA
AUTOMATIZACAO_WORKER_BUILD=COMMIT_DO_CHECKOUT
AUTOMATIZACAO_BROWSER_ENABLED=true
AUTOMATIZACAO_BROWSER_MCP_URL=http://127.0.0.1:8931/mcp
AUTOMATIZACAO_WORKER_MOTOR=V2
```

No terminal, carregue o arquivo V1 já existente explicitamente:

```bash
cd ~/sistema-producao-olist
node --env-file="$HOME/.config/meury-worker/worker.env" \
  --import tsx scripts/automatizacao-worker-v2.ts
```

Para separar a credencial no futuro, pode-se cadastrar uma entrada com
`motores: ["V2"]` no servidor e definir `AUTOMATIZACAO_V2_WORKER_TOKEN` na VM.

4. Parar V1 no perfil compartilhado e confirmar que não há chamadas em andamento.
   Na interface, escolher o modo V2 e configurar explicitamente uma rotina Shopee
   para V2. Não reativar V1 em paralelo no mesmo perfil.
5. Para operação por systemd, revisar os caminhos de
   `docs/systemd/meury-worker-v2.service`, instalar a unidade e executar
   `systemctl daemon-reload` antes de habilitá-la. O serviço é separado do navegador
   e não substitui o entrypoint V1. Não executar o serviço e o iniciador de terminal
   simultaneamente para o mesmo perfil.
6. Para um piloto autorizado, configurar `AUTOMATIZACAO_V2_TAMANHO_LOTE=1` e
   `AUTOMATIZACAO_V2_MAX_FASES_POR_PROCESSO=1`. O processo executa uma fase e encerra
   normalmente, preservando o trabalho na fila. Avançar pelas fases em execuções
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
