import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { sqlDaLoja } from "@/lib/empresa/loja";

const TABELAS = { venda: "Venda", os: "OrdemServico", orcamento: "Orcamento", compra: "Compra", contrato: "Contrato" } as const;

/**
 * Centros de custo já usados nos documentos da empresa atual (opções do filtro das listas e dos formulários), em
 * ordem alfabética. Antes cada lista e cada formulário lia a tabela inteira de vendas/OS/orçamentos/compras só para
 * montar essa lista de meia dúzia de nomes. Aqui o banco pula de um nome para o próximo pelo índice
 * (<Tabela>_centroCusto_idx): o custo é o número de centros diferentes, não o de documentos.
 */
export async function centrosDeCustoUsados(documento: keyof typeof TABELAS): Promise<string[]> {
  const t = Prisma.raw(`"${TABELAS[documento]}"`);
  const loja = await sqlDaLoja(`"empresaId"`);
  const rows = await prisma.$queryRaw<{ c: string }[]>`
    WITH RECURSIVE r AS (
      (SELECT "centroCusto" c FROM ${t} WHERE "centroCusto" IS NOT NULL${loja} ORDER BY "centroCusto" LIMIT 1)
      UNION ALL
      SELECT (SELECT "centroCusto" FROM ${t} WHERE "centroCusto" IS NOT NULL AND "centroCusto" > r.c${loja} ORDER BY "centroCusto" LIMIT 1)
        FROM r WHERE r.c IS NOT NULL
    ) SELECT c FROM r WHERE c IS NOT NULL`;
  return rows.map((x) => x.c);
}
