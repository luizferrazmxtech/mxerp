import Link from "@/components/Link";
import { brl, qtd } from "@/lib/ui/format";

export type LinhaVariacao = {
  id: string; codigo: string; gtin: string | null; variacao: string; atributos: Record<string, string>; preco: number;
  fisico: number; reservado: number; disponivel: number; ativo: boolean;
};

/**
 * Estoque do produto com variações: grade (ex.: cores nas linhas × tamanhos nas colunas) com o disponível de cada
 * combinação, e a lista com código, código de barras, preço e estoque de cada variação.
 */
export default function VariacoesEstoque({ linhas, grades, unidade }: {
  linhas: LinhaVariacao[]; grades: { nome: string; variacoes: string[] }[]; unidade: string;
}) {
  const usadas = grades.filter((g) => linhas.some((l) => l.atributos[g.nome]));
  const [gl, gc] = usadas;
  const valores = (g: { nome: string; variacoes: string[] }) => {
    const nos = new Set(linhas.map((l) => l.atributos[g.nome]).filter(Boolean));
    return [...g.variacoes.filter((v) => nos.has(v)), ...[...nos].filter((v) => !g.variacoes.includes(v))];
  };
  const total = linhas.reduce((s, l) => s + l.fisico, 0);
  const disp = linhas.reduce((s, l) => s + l.disponivel, 0);

  return (
    <div className="space-y-3">
      <div className="cartao p-4 text-[13px]">
        <h3 className="mb-1 font-semibold">Estoque por variação</h3>
        <p className="mb-3 text-slate-600">Físico total {qtd(total)} {unidade} · Disponível {qtd(disp)} {unidade} · {linhas.length} variações</p>
        {usadas.length === 2 && (
          <div className="overflow-x-auto">
            <table className="tabela w-auto">
              <thead><tr><th>{gl.nome} \ {gc.nome}</th>{valores(gc).map((c) => <th key={c} className="text-center">{c}</th>)}<th className="text-right">Total</th></tr></thead>
              <tbody>
                {valores(gl).map((r) => {
                  const daLinha = linhas.filter((l) => l.atributos[gl.nome] === r);
                  return (
                    <tr key={r}>
                      <td className="font-medium">{r}</td>
                      {valores(gc).map((c) => {
                        const l = daLinha.find((x) => x.atributos[gc.nome] === c);
                        return <td key={c} className="text-center">{l
                          ? <Link href={`/produtos/${l.id}?aba=estoque`} title={`${l.codigo} · físico ${qtd(l.fisico)}, reservado ${qtd(l.reservado)}`}
                              className={`hover:underline ${!l.ativo ? "text-slate-400" : l.disponivel <= 0 ? "text-red-600" : "font-semibold"}`}>{qtd(l.disponivel)}</Link>
                          : <span className="text-slate-300">—</span>}</td>;
                      })}
                      <td className="text-right">{qtd(daLinha.reduce((s, l) => s + l.disponivel, 0))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-1 text-[12px] text-slate-500">Números = disponível (físico − reservado). Clique para abrir a variação.</p>
          </div>
        )}
      </div>
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead><tr><th>Variação</th><th>Código</th><th>Código de barras</th><th className="text-right">Preço</th><th className="text-right">Físico</th><th className="text-right">Reservado</th><th className="text-right">Disponível</th></tr></thead>
          <tbody>
            {linhas.map((l) => (
              <tr key={l.id} className={l.ativo ? "" : "text-slate-400"}>
                <td><Link href={`/produtos/${l.id}`} className="hover:underline">{l.variacao}</Link>{!l.ativo && <span className="ml-1 text-[11px]">(inativa)</span>}</td>
                <td>{l.codigo}</td><td>{l.gtin ?? ""}</td><td className="text-right">{brl(l.preco)}</td>
                <td className="text-right">{qtd(l.fisico)}</td><td className="text-right">{qtd(l.reservado)}</td>
                <td className={`text-right font-semibold ${l.disponivel <= 0 ? "text-red-600" : ""}`}>{qtd(l.disponivel)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] text-slate-500">Entradas e saídas são feitas em cada variação (compra, ajuste, inventário, venda e PDV). Para mudar códigos, preços ou incluir variações, edite este produto.</p>
    </div>
  );
}
