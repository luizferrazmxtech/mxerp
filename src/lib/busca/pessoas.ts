import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { contem, palavrasBusca } from "./palavras";

/**
 * Busca das listas (vendas, OS, orçamentos, compras, financeiro) pelo nome do cliente ou fornecedor.
 *
 * Do jeito direto ("o cliente do documento tem a palavra no nome"), o banco abria o cadastro do cliente de cada
 * documento da empresa e comparava o texto, um por um: o custo crescia com o histórico inteiro a cada busca. Aqui a
 * palavra é procurada primeiro no cadastro de pessoas, pelo índice de texto (migração indices_desempenho), e a lista
 * filtra pelos ids achados. O resultado é o mesmo: mesma comparação (ILIKE no nome e na fantasia, dígitos no
 * CPF/CNPJ). Palavra que casa com gente demais (mais de LIMITE) continua pelo caminho de antes.
 */
const LIMITE = 1000;

/** palavra da busca → ids das pessoas que casam com ela; null quando são mais de LIMITE. */
export type PessoasDaBusca = Map<string, string[] | null>;

const curinga = (s: string) => `%${s.replace(/[\\%_]/g, (c) => "\\" + c)}%`;

export async function pessoasDaBusca(q: string | null | undefined): Promise<PessoasDaBusca> {
  const achadas: PessoasDaBusca = new Map();
  await Promise.all([...new Set(palavrasBusca(q))].map(async (p) => {
    const d = p.replace(/\D/g, "");
    const doc = d.length >= 3 ? Prisma.sql` OR "documento" LIKE ${curinga(d)}` : Prisma.empty;
    const r = await prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Pessoa" WHERE "nome" ILIKE ${curinga(p)} OR "fantasia" ILIKE ${curinga(p)}${doc} LIMIT ${LIMITE + 1}`;
    achadas.set(p, r.length > LIMITE ? null : r.map((x) => x.id));
  }));
  return achadas;
}

/**
 * Condições "a pessoa do documento casa com a palavra" para o OR da busca: pelos ids já achados ou, sem eles, pelo
 * texto. `campoId` é a coluna do documento (clienteId, fornecedorId, pessoaId) e `relacao` o nome da relação.
 */
export function daPessoa<T>(achadas: PessoasDaBusca | undefined, p: string, campoId: string, relacao: string): T[] {
  const ids = achadas?.get(p);
  if (ids) return (ids.length ? [{ [campoId]: { in: ids } }] : []) as T[];
  const d = p.replace(/\D/g, "");
  return [{ [relacao]: { nome: contem(p) } }, { [relacao]: { fantasia: contem(p) } },
    ...(d.length >= 3 ? [{ [relacao]: { documento: { contains: d } } }] : [])] as T[];
}
