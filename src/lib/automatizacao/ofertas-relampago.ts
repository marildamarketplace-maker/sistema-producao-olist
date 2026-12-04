const marcador = "## Shopee: criação com preenchimento obrigatório (correção de ofertas vazias)";

export function corrigirInstrucaoOfertasVazias(markdown: string): string {
  if (markdown.includes(marcador)) return markdown;
  if (!markdown.includes("name: criar-ofertas-relampago-shopee-tiktok") || !markdown.includes("## Shopee")) {
    throw new Error("Habilidade incompatível com a correção de ofertas Shopee.");
  }
  return `${markdown.trimEnd()}

${marcador}
Esta seção prevalece sobre ambiguidades anteriores do fluxo Shopee. Preserve os limites
de período, calendário, saldo físico, desconto, variantes e os demais canais.

1. Antes de confirmar um horário, registre a lista atual, loja e início/fim do período.
   Prepare candidatos elegíveis do calendário com saldo físico positivo antes dessa ação.
   Sem candidatos comprovados, não confirme o horário nem crie uma campanha vazia.
2. Confirmar o horário pode CRIAR e reservar imediatamente uma oferta com zero produtos,
   antes da seleção de anúncios. Isso é apenas uma etapa intermediária, nunca conclusão.
   Registre o ID/link retornado e o período logo após a ação. Continue nessa mesma oferta
   para Adicionar produtos → Selecione, preencher variantes, habilitar e salvar.
3. Se o horário desaparecer das vagas e surgir na lista após sua confirmação, reconcilie
   com o estado anterior, o período e o ID/link retornado. Não trate automaticamente a
   oferta que acabou de criar como alheia. A sequência observada antes/depois é evidência
   de origem; registre-a no resultado para permitir retomada. Se realmente houver dúvida
   de concorrência ou resultado incerto, não duplique nem atribua a campanha por suposição.
4. Complete até a capacidade real do período (20 anúncios quando houver 20 vagas).
   Percorra as páginas do calendário e substitua candidatos inelegíveis por outros elegíveis
   dessa mesma fonte até preencher ou comprovar o esgotamento. Não pare no primeiro SKU,
   na primeira página ou após criar o cabeçalho. Não use produtos aleatórios nem aumente
   estoque geral. Quantidade menor exige informar capacidade, habilitados, páginas e motivos.
5. Selecionar anúncios não os habilita. Aplique 15%, estoque de campanha de 100 ou saldo
   permitido se menor, Atualizar selecionados e Habilitar, aguardando cada atualização.
   Confira as variantes elegíveis de todos os anúncios, inclusive fora da área visível,
   antes de Confirmar. Cópias exigem o mesmo preenchimento e conferência.
6. Reabra pela lista e confira a contagem de ANÚNCIOS HABILITADOS, além dos parâmetros
   persistidos das variantes. “Total disponível 20” é capacidade, não produtos incluídos;
   “Habilitar para Oferta Relâmpago 0” significa zero habilitados. O switch da campanha
   ligado, status Agendado e toast de sucesso não comprovam produtos ativos.
7. Se houver zero habilitados ou menos que o preenchimento preparado, corrija a MESMA
   oferta futura comprovadamente criada pela rotina, dentro da janela autorizada, e confira
   novamente. Não crie outra para contornar a falha. Preserve ofertas em andamento,
   encerradas, alheias ou fora da janela. Se persistir erro, registre ID/link, período,
   capacidade, habilitados confirmados, passo de parada e motivo; retorne concluida=false.
   Oferta criada vazia é pendência obrigatória mesmo quando os candidatos se esgotarem;
   não transforme zero habilitados em sucesso ou ausência de trabalho.
8. Na retomada, use também os IDs/períodos e as ações confirmadas do histórico para
   reconhecer ofertas próprias; confira o estado remoto antes de continuar. Um novo
   registro de habilidade não executa nem retenta a rotina e não corrige ofertas antigas.
`;
}
