import { prisma } from "@/lib/db";
import { lojaAtual, nomeLoja } from "@/lib/empresa/atual";
import type { CanalMotor } from "./canais";
import { integracao } from "./motor";

/**
 * As telas de um canal (anúncios, custos, publicação, atendimento, promoções) são da empresa ligada a ele. Com outra
 * empresa escolhida no topo do menu, não mostram nada dela (regra do multiempresa): só o aviso para trocar de empresa.
 */
export async function lojaDoCanal(canal: CanalMotor) {
  const [r, atual] = await Promise.all([integracao(canal), lojaAtual()]);
  const empresa = r?.empresaId ? await prisma.empresa.findUnique({ where: { id: r.empresaId }, select: { nomeFantasia: true, razaoSocial: true } }) : null;
  return { r, liberado: !r?.empresaId || !atual || atual.id === r.empresaId, empresaCanal: empresa ? nomeLoja(empresa) : null };
}
