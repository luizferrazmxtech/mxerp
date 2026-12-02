import type { PapelUsuario } from "@prisma/client";
import { prisma } from "@/lib/db";
import { podeAcessar } from "@/lib/auth/permissoes";
import { origemConta } from "@/lib/financeiro/lista";
import { origemPelaDescricao } from "@/lib/financeiro/origem";

export type LinkOrigem = { href: string; rotulo: string; icone: string; documento: boolean };

type Linha = { id: string; descricao: string; origemTipo: string | null; origemId: string | null; empresaId: string | null; transferencia?: boolean };

/**
 * Para onde leva cada lançamento do fluxo de caixa: o documento que gerou a conta (venda, venda balcão, OS, compra;
 * a devolução abre a venda dela) e, sem documento ou sem permissão para a tela dele, a própria conta financeira.
 * O prisma já só enxerga a empresa escolhida, então um documento de outra empresa nunca vira link.
 */
export async function linksDeOrigem(linhas: Linha[], papel: PapelUsuario): Promise<Map<string, LinkOrigem>> {
  // conta trazida do Gestão Click ainda sem o documento ligado: acha a venda/OS/compra pelo número da descrição
  const achadas = await origemPelaDescricao(linhas);
  const devIds = [...new Set(linhas.filter((l) => l.origemTipo === "DEVOLUCAO" && l.origemId).map((l) => l.origemId!))];
  const devs = devIds.length ? await prisma.devolucao.findMany({ where: { id: { in: devIds } }, select: { id: true, vendaId: true, numero: true } }) : [];
  const devDe = new Map(devs.map((d) => [d.id, d]));

  const links = new Map<string, LinkOrigem>();
  for (const l of linhas) {
    // previsão da carteira de fornecedor (ainda não é conta): abre a tela da carteira
    if (l.origemTipo === "PREVISAO_CARTEIRA") {
      links.set(l.id, { href: "/financeiro/carteira", rotulo: "Ver carteira de fornecedores", icone: "carrinho", documento: true });
      continue;
    }
    const d = achadas.get(l.id) ?? l;
    let o: { href: string; rotulo: string; icone: string } | null = origemConta({ id: l.id, origemTipo: d.origemTipo, origemId: d.origemId });
    if (!o && d.origemTipo === "DEVOLUCAO" && d.origemId) {
      const dev = devDe.get(d.origemId);
      if (dev) o = { href: `/vendas/${dev.vendaId}?conta=${l.id}`, rotulo: `Ver venda da devolução nº ${dev.numero}`, icone: "carrinho" };
    }
    if (o && podeAcessar(papel, o.href.split("?")[0])) links.set(l.id, { ...o, documento: true });
    else links.set(l.id, {
      href: `/financeiro/lancamentos/${l.id}`,
      rotulo: l.transferencia ? "Ver lançamento da transferência" : "Ver conta",
      icone: l.transferencia ? "transferir" : "financeiro",
      documento: false,
    });
  }
  return links;
}
