import { prisma } from "@/lib/db";
import { lojaAtual, nomeLoja } from "@/lib/empresa/atual";
import { integracaoShopee } from "./shopee";

/**
 * As telas da Shopee (anúncios, custos, publicação, atendimento, promoções) são da empresa ligada à Shopee. Com outra
 * empresa escolhida no topo do menu, não mostram nada dela (regra do multiempresa): só o aviso para trocar de empresa.
 */
export async function lojaDaShopee() {
  const [r, atual] = await Promise.all([integracaoShopee(), lojaAtual()]);
  const empresa = r?.empresaId ? await prisma.empresa.findUnique({ where: { id: r.empresaId }, select: { nomeFantasia: true, razaoSocial: true } }) : null;
  return { r, liberado: !r?.empresaId || !atual || atual.id === r.empresaId, empresaShopee: empresa ? nomeLoja(empresa) : null };
}
