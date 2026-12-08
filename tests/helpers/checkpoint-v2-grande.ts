import { tamanhoPersistenciaCheckpointV2, type CheckpointV2 } from "../../src/lib/automatizacao/protocolo-v2";
import { tamanhoCheckpointJsonbV2 } from "../../src/lib/automatizacao/tamanho-checkpoint-v2";
import { agoraV2, checkpointTesteV2 } from "./automatizacao-v2";

/** Dados sintéticos; a grade máxima expõe a diferença entre JSON compacto e JSONB. */
export function checkpointGrandeV2(variantesPorAnuncio = 50): CheckpointV2 {
  const base = checkpointTesteV2();
  const candidatos = Array.from({ length: 20 }, (_, i) => ({ anuncioId: String(100 + i), sku: i === 0 ? "S".repeat(33) : "S",
    variantes: Array.from({ length: variantesPorAnuncio }, (_, j) => ({ varianteId: String(1000 + i * 50 + j), sku: "V", saldoFisico: 100, saldoPermitido: 100, precoOriginalCentavos: 1000 })),
  }));
  return { ...base, fase: "VERIFICAR", campanha: { ...base.campanha, id: "345678", capacidade: 20 }, candidatos,
    anunciosConfirmados: candidatos.map(a => ({ anuncioId: a.anuncioId, verificadoEm: agoraV2.toISOString(),
      variantes: a.variantes.map(v => ({ varianteId: v.varianteId, precoOriginalCentavos: 1000, precoOfertaCentavos: 850, estoqueCampanha: 100, habilitada: true, compraSemLimite: true })),
    })),
    observacoesRemotas: candidatos.map(a => ({ anuncioId: a.anuncioId, verificadoEm: agoraV2.toISOString(), estado: "CONFIRMADO", motivo: null })),
    ultimaVerificacaoEm: agoraV2.toISOString(),
  };
}

export function checkpointComTamanhoJsonbV2(bytes: number, checkpoint = checkpointGrandeV2(45)): CheckpointV2 {
  return preencherTamanho(bytes, checkpoint, tamanhoCheckpointJsonbV2);
}

export function checkpointComOrcamentoJsonbV2(bytes: number, checkpoint = checkpointGrandeV2(45)): CheckpointV2 {
  return preencherTamanho(bytes, checkpoint, tamanhoPersistenciaCheckpointV2);
}

function preencherTamanho(bytes: number, checkpoint: CheckpointV2, medir: (cp: CheckpointV2) => number): CheckpointV2 {
  const cp = structuredClone(checkpoint);
  let faltante = bytes - medir(cp);
  if (faltante < 0) throw new Error("Tamanho solicitado abaixo do fixture base.");
  for (const candidato of cp.candidatos) {
    for (const variante of candidato.variantes) {
      const quantidade = Math.min(faltante, 160 - variante.sku.length);
      variante.sku += "X".repeat(quantidade);
      faltante -= quantidade;
    }
  }
  if (faltante) throw new Error("O fixture não possui espaço para o tamanho solicitado.");
  return cp;
}
