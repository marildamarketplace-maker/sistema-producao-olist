import DetalhesExecucao from "@/components/automatizacao/execucao-detalhes";

export default async function ExecucaoPage({ params }: { params: Promise<{ execucaoId: string }> }) {
  const { execucaoId } = await params;
  return <DetalhesExecucao execucaoId={execucaoId} />;
}
