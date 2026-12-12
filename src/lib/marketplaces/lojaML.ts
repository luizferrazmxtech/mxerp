import { prisma } from "@/lib/db";
import { lojaAtual, nomeLoja } from "@/lib/empresa/atual";
import { integracaoML } from "./mercadolivre";

/**
 * Anúncios, custos e publicação são da empresa ligada ao Mercado Livre. Com outra empresa escolhida no topo do menu,
 * as telas não mostram nada dela (regra do multiempresa): mostram só o aviso para trocar de empresa.
 */
export async function lojaDoML() {
  const [r, atual] = await Promise.all([integracaoML(), lojaAtual()]);
  const empresa = r?.empresaId ? await prisma.empresa.findUnique({ where: { id: r.empresaId }, select: { nomeFantasia: true, razaoSocial: true } }) : null;
  return { r, liberado: !r?.empresaId || !atual || atual.id === r.empresaId, empresaML: empresa ? nomeLoja(empresa) : null };
}
