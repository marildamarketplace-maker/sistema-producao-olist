# Validação local do worker V2

Verificação realizada em 04/12/2026. Não representa implantação, liberação do
navegador da VM ou comprovação de ofertas salvas na Shopee.

## Ampliação dos fluxos e retorno do disparo manual — 09/12/2026

Verificação local da interface e do contrato de rotinas, com APIs simuladas:

- V1 permanece padrão, com fluxo nulo. V2 sem fluxo explícito usa
  `HABILIDADE_ETAPAS`; os adaptadores Shopee são escolhas separadas e nomes de
  habilidades não mudam o fluxo automaticamente.
- Editar preserva o fluxo existente. O formulário apresenta motor e fluxo com
  rótulos separados e controles de pelo menos 44 px.
- O disparo manual apresenta motor, ID e Histórico junto ao cartão; o erro 409
  também fica junto ao botão. Nenhum retorno substitui a confirmação comercial.
- O histórico apresenta contadores de etapas, impulsionamento ou ofertas de acordo
  com o fluxo, preservando o formato legado de ofertas.
- Passaram 15 testes de contrato e renderização estática e quatro testes em Chrome
  headless com APIs simuladas. Foram conferidos 360 e 1280 px, temas claro/escuro,
  ausência de overflow, seleção de fluxo, edição, feedback local e teclado.

O Chrome precisou executar fora do sandbox, em perfil descartável. Não houve
acesso a marketplaces, credenciais reais, operação de worker consumidor ou
mutação de produção. A emulação de viewport não comprova uso em aparelho real.
Esses resultados se somam ao registro histórico abaixo; não validam implantação
do backend nem aplicação das novas migrations.

Na integração do consumidor e da fila foram conferidos os três fluxos, a negociação
de capacidades na partida e no claim, isolamento por aplicativo, CAS, uma etapa
ancorada por reserva, snapshots, idempotência de intenções e provas de encerramento.
O orçamento permite falhas recuperáveis com reconciliação intermediária sem
esgotar prematuramente a próxima tentativa; os limites de falhas/fases permanecem.

As regressões de banco executaram 33 casos em PostgreSQL WASM descartável: 21 do
fluxo anterior e 12 da ampliação. A migration nova teve preservação e rollback
testados, sem DML de produção. Build, TypeScript e ESLint do escopo passaram.
O typecheck foi concluído depois do build, pois ambos não podem disputar a geração
de `.next/types`. Não foram executados Codex pago, MCP real ou ações na Shopee.

## Resultado anterior — 04/12/2026

| Verificação | Resultado |
| --- | --- |
| Suíte de automatização, subprocesso CLI e supervisor | 162 passaram, zero falhas, um teste opcional não executado; 163 testes contabilizados. |
| PostgreSQL WASM com Prisma e socket Unix local | Incluído na suíte; migration, claims, CAS, intenção, quarentena, rodadas, linhagem e isolamento validados. |
| Chrome headless local com APIs simuladas | Incluído na suíte; 360 e 1280 px, claro/escuro, teclado, permissões, opções V2 e histórico paginado. |
| TypeScript | `tsc --noEmit --incremental false` passou após o build. |
| Build | `next build` passou, incluindo compilação, validação e geração de páginas. |
| ESLint do escopo | Zero erros; um aviso preexistente em `mensagem-whatsapp.ts`, arquivo não alterado por esta implementação. |
| Prisma | Schema validado e cliente gerado com Prisma 7.10.0. |
| Diff | `git diff --check` passou. |

O teste opcional de persistência entre clientes Chromium/MCP requer
`MEURY_BROWSER_TEST_CLI` e `MEURY_BROWSER_TEST_CHROME`; essas variáveis não foram
configuradas. Os testes de banco e navegador precisaram de execução fora do sandbox
para criar socket Unix e iniciar Chrome local. As APIs eram simuladas e o banco era
descartável; não houve acesso a marketplaces nem mutação remota.

## Comandos

```bash
node --import tsx --test --test-concurrency=2 tests/automatizacao*.test.ts tests/supervisor-workers.test.ts tests/codex-cli-eventos-seguros.test.ts tests/codex-cli-analysis.test.ts
node node_modules/next/dist/bin/next build
node node_modules/typescript/bin/tsc --noEmit --incremental false
git diff --check
```

O lint foi executado nos arquivos de automatização alterados, nos testes relacionados
e no wrapper/observer do CLI. O build apresenta também avisos preexistentes em
outros módulos; não foram promovidos a correções fora do escopo.

O bootstrap de `pnpm` não conseguiu buscar/verificar a distribuição configurada.
As verificações usaram os executáveis locais já instalados, sem alterar dependências
ou lockfiles. Foram conferidas as versões locais: Prisma/cliente 7.10.0, Zod 4.5.1
e Next.js 15.5.24, correspondentes ao lockfile.

## Comportamentos cobertos

- V1 permanece padrão e não reserva trabalhos V2; V2 exige capacidade e autorização.
- Intenção persistida antes de mutação; repetição idempotente e checkpoint com revisão.
- Timeout e reserva vencida não liberam um recurso com chamada possivelmente ativa.
- Confirmação humana permite reconciliação da intenção sem pressupor sucesso remoto.
- Continuação normal não consome falhas; tentativas e falta de avanço têm limites.
- Retomada manual abre nova rodada e conserva campanha, janela, mês e versão original.
- Aplicar instrução atual cria sucessora vinculada e impede retomar a origem substituída.
- Conclusão exige fase final, trilha técnica de snapshot, dados recentes e variantes
  elegíveis completas; oferta vazia ou cobertura parcial não recebem sucesso.
- Eventos omitem argumentos e resultados privados; falha de persistência interrompe a fase.
- Histórico preserva acesso às tentativas antigas por paginação e projeta campos seguros.

## Egress e limites da evidência

Um checkpoint sintético válido com 20 anúncios e 80 variantes ocupou 22.962 bytes.
Esse número mede somente o JSON compacto do fixture. Checkpoints têm teto de
256.000 bytes na representação UTF-8 de `jsonb::text`, compartilhado pelo contrato,
fila e CHECK do banco, incluindo espaços estruturais e expansão de expoentes;
o contrato também reserva espaço para os metadados de recuperação, sem gravar essa
projeção ou remover progresso. Eventos são limitados por fase/execução e detalhes
são paginados. A reconciliação
acrescenta leituras necessárias; consumo real e duração serão medidos no piloto.

Continuam pendentes a migration e o deploy no ambiente real, configuração da
credencial e do serviço V2 na VM, validação dos eventos do MCP instalado e o piloto
comercial autorizado. Um teste local ou o JSON do agente não comprova persistência
na Shopee. Consultar [o procedimento de ativação](automatizacao-worker-v2.md).
