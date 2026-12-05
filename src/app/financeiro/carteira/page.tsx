import Link from "@/components/Link";
import { prisma } from "@/lib/db";
import { diaSP, somarDias } from "@/lib/datas";
import { somarMeses } from "@/lib/financeiro/lancamentos";
import { carteiraEmAberto, creditosFornecedores, fechamentosCarteira, formasDeCarteira } from "@/lib/compras/carteira";
import { brl, data } from "@/lib/ui/format";
import { Bloco, Pagina } from "@/components/ui/Pagina";
import BotaoExcluir from "@/components/ui/BotaoExcluir";
import FormAcao from "@/components/financeiro/FormAcao";
import { criarCreditoAcao, desfazerFechamentoAcao, parcelarCarteiraAcao, passarParaCarteiraAcao } from "./acoes";

export const dynamic = "force-dynamic";
export const metadata = { title: "Carteira de fornecedores" };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const nomeDe = (p: { nome: string; fantasia: string | null }) => p.fantasia || p.nome;

export default async function Carteira() {
  const formasCarteira = await formasDeCarteira();
  const [abertos, fechamentos, creditos, fornecedores, formas] = await Promise.all([
    carteiraEmAberto(),
    fechamentosCarteira(),
    creditosFornecedores(),
    prisma.pessoa.findMany({ where: { fornecedor: true, ativo: true }, select: { id: true, nome: true, fantasia: true }, orderBy: { nome: "asc" } }),
    prisma.formaPagamento.findMany({ where: { ativa: true, carteiraFornecedor: false }, select: { id: true, nome: true }, orderBy: { nome: "asc" } }),
  ]);
  const totalAberto = abertos.reduce((s, g) => s + g.total, 0);
  const formaBoleto = formas.find((f) => /^boleto$/i.test(f.nome))?.id ?? formas.find((f) => /boleto/i.test(f.nome))?.id ?? "";
  const hoje = diaSP();
  const primeiro = somarDias(hoje, 30);
  const inicioMesPassado = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - 1, 1));
  const opcoesFornecedor = fornecedores.map((f) => <option key={f.id} value={f.id}>{nomeDe(f)}{f.fantasia && f.fantasia !== f.nome ? ` (${f.nome})` : ""}</option>);

  return (
    <Pagina titulo="Carteira de fornecedores" icone="carrinho" trilha={[{ rotulo: "Financeiro", href: "/financeiro" }, { rotulo: "Carteira de fornecedores" }]}>
      <div className="mb-3 grid gap-3 md:grid-cols-3">
        <div className="cartao p-4"><div className="text-xs text-slate-500">Em carteira, a negociar ({abertos.length} fornecedor{abertos.length === 1 ? "" : "es"})</div><div className="text-xl font-semibold">{brl(totalAberto)}</div><div className="text-[12px] text-slate-500">Aparece no fluxo de caixa à parte, sem data</div></div>
        <div className="cartao p-4"><div className="text-xs text-slate-500">Crédito com fornecedores (maquininha)</div><div className="text-xl font-semibold">{brl(creditos.reduce((s, c) => s + c.saldo, 0))}</div><div className="text-[12px] text-slate-500">Abate compras pagas com a forma &quot;Crédito …&quot;</div></div>
        <div className="cartao p-4"><div className="text-xs text-slate-500">Como lançar a compra na carteira</div><div className="text-[13px]">Forma de pagamento <b>{formasCarteira.map((f) => f.nome).join(" ou ") || "Carteira do fornecedor"}</b>: a compra não gera conta a pagar.</div><Link href="/financeiro/formas-pagamento" className="text-[12px] text-marca hover:underline">Marcar outra forma como carteira</Link></div>
      </div>

      <Bloco icone="carrinho" titulo={<>Saldo em <b>carteira</b> por fornecedor</>} subtitulo="Compras lançadas com a forma de carteira, ainda sem acordo. Quando negociar com o fornecedor, marque as compras, informe as parcelas e clique em Juntar e parcelar: vira as contas a pagar.">
        {!abertos.length && <p className="text-[13px] text-slate-500">Nenhuma compra em carteira.</p>}
        <div className="grid gap-3">
          {abertos.map((g) => (
            <details key={g.fornecedorId} className="rounded border border-slate-200 p-3" open={abertos.length <= 3}>
              <summary className="flex cursor-pointer flex-wrap items-baseline gap-2">
                <b>{g.fornecedor}</b><span className="text-[12px] text-slate-500">{g.compras.length} compra{g.compras.length === 1 ? "" : "s"}</span>
                <span className="ml-auto text-lg font-semibold">{brl(g.total)}</span>
              </summary>
              <FormAcao acao={parcelarCarteiraAcao} limpar={false} className="mt-3 grid items-end gap-3 md:grid-cols-5" botao="Juntar e parcelar" classeBotao="btn">
                <input type="hidden" name="fornecedorId" value={g.fornecedorId} />
                <div className="overflow-x-auto md:col-span-5">
                  <table className="tabela">
                    <thead><tr><th className="w-8"></th><th>Compra</th><th>Data</th><th>NF-e</th><th className="text-right">Valor</th></tr></thead>
                    <tbody>{g.compras.map((c) => (
                      <tr key={c.id}>
                        <td><input type="checkbox" name="compraIds" value={c.id} defaultChecked aria-label={`Incluir a compra nº ${c.numero}`} /></td>
                        <td><Link href={`/compras/${c.id}`} className="hover:underline">Compra nº {c.numero}</Link></td><td>{data(c.data)}</td><td>{c.nfe ?? "—"}</td><td className="text-right">{brl(c.valor)}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
                <label><span className="rotulo obrig">Parcelas (sem juros)</span>
                  <select name="parcelas" defaultValue={10} className="campo">{Array.from({ length: 24 }, (_, i) => <option key={i} value={i + 1}>{i + 1}x</option>)}</select></label>
                <label><span className="rotulo obrig">1º vencimento</span><input type="date" name="primeiroVencimento" required defaultValue={iso(primeiro)} className="campo" /></label>
                <label className="md:col-span-2"><span className="rotulo">Forma de pagamento das parcelas</span>
                  <select name="formaPagamentoId" defaultValue={formaBoleto} className="campo"><option value="">—</option>{formas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}</select></label>
                <p className="text-[11px] text-slate-500 md:col-span-5">As compras marcadas são somadas e divididas igualmente; as parcelas vencem todo mês a partir do 1º vencimento (ex.: 10x de {brl(Math.round((g.total / 10) * 100) / 100)} com todas marcadas, a última em {data(somarMeses(primeiro, 9))}).</p>
              </FormAcao>
            </details>
          ))}
        </div>
      </Bloco>

      <Bloco icone="lista" titulo={<>Carteiras <b>parceladas</b></>} subtitulo="As parcelas ficam nas contas a pagar. Desfazer devolve as compras para a carteira (só sem parcela paga, conciliada ou com boleto).">
        <div className="overflow-x-auto">
          <table className="tabela">
            <thead><tr><th>Fornecedor</th><th>Compras</th><th>Parcelas</th><th className="text-right">Total</th><th className="w-16 text-right">Ações</th></tr></thead>
            <tbody>
              {fechamentos.map((f) => (
                <tr key={f.id} id={`f-${f.id}`}>
                  <td className="font-medium">{f.fornecedorNome}<div className="text-[11px] text-slate-500">Parcelada em {data(f.data)}{f.usuarioNome ? ` por ${f.usuarioNome}` : ""}</div></td>
                  <td className="text-[12px]">{f.compras.map((c, i) => <span key={c.id}>{i ? ", " : ""}<Link href={`/compras/${c.id}`} className="hover:underline">nº {c.numero}</Link></span>)}</td>
                  <td className="text-[12px]">{f.lancamentos.map((l) => <div key={l.id}><Link href={`/financeiro/lancamentos/${l.id}`} className="hover:underline">{l.parcela}/{f.parcelas} · {data(l.vencimento)} · {brl(Number(l.valor))}</Link>{l.pagoEm && <span className="ml-1 text-emerald-700">pago</span>}</div>)}</td>
                  <td className="text-right">{brl(f.total)}</td>
                  <td className="text-right"><BotaoExcluir acao={desfazerFechamentoAcao.bind(null, f.id)} pergunta={`Desfazer o parcelamento da carteira ${f.fornecedorNome}? As ${f.parcelas} parcelas saem das contas a pagar e as compras voltam para a carteira.`} /></td>
                </tr>
              ))}
              {!fechamentos.length && <tr><td colSpan={5} className="py-6 text-center text-slate-500">Nenhuma carteira parcelada ainda.</td></tr>}
            </tbody>
          </table>
        </div>
      </Bloco>

      <Bloco icone="editar" titulo={<>Passar compras já lançadas para a <b>carteira</b></>} subtitulo="Para compras que entraram com contas a pagar soltas (ex.: as de novembro). As contas em aberto dessas compras saem e o valor entra na carteira do fornecedor. Compra com parte paga, conciliada ou com boleto fica de fora.">
        <FormAcao acao={passarParaCarteiraAcao} limpar={false} className="grid items-end gap-3 md:grid-cols-6" botao="Passar para a carteira" classeBotao="btn-sec">
          <label className="md:col-span-2"><span className="rotulo obrig">Fornecedor</span><select name="fornecedorId" required className="campo"><option value="">Escolha…</option>{opcoesFornecedor}</select></label>
          <label><span className="rotulo obrig">Compras de</span><input type="date" name="de" required defaultValue={iso(inicioMesPassado)} className="campo" /></label>
          <label><span className="rotulo obrig">até</span><input type="date" name="ate" required defaultValue={iso(hoje)} className="campo" /></label>
        </FormAcao>
      </Bloco>

      <Bloco icone="dinheiro" titulo={<>Crédito com fornecedor <b>(maquininha)</b></>} subtitulo="Recebimento na maquininha do fornecedor cai como crédito com ele, já sem a taxa. Para abater, lance a compra dele com a forma &quot;Crédito …&quot;: sai do saldo na hora e não vai para a carteira. Esse saldo fica fora do fluxo de caixa.">
        <table className="tabela mb-3">
          <thead><tr><th>Conta</th><th>Fornecedor</th><th className="text-right">Saldo</th><th className="w-16 text-right">Extrato</th></tr></thead>
          <tbody>
            {creditos.map((c) => <tr key={c.id}><td className="font-medium">{c.nome}</td><td>{c.fornecedor}</td><td className={`text-right ${c.saldo < 0 ? "text-red-600" : ""}`}>{brl(c.saldo)}</td><td className="text-right"><Link href={`/financeiro/fluxo?conta=${c.id}`} className="text-marca hover:underline">Ver</Link></td></tr>)}
            {!creditos.length && <tr><td colSpan={4} className="py-4 text-center text-slate-500">Nenhuma maquininha de fornecedor cadastrada.</td></tr>}
          </tbody>
        </table>
        <FormAcao acao={criarCreditoAcao} limpar={false} className="grid items-end gap-3 md:grid-cols-6" botao="Criar conta e formas" classeBotao="btn-sec">
          <label className="md:col-span-2"><span className="rotulo obrig">Fornecedor da maquininha</span><select name="fornecedorId" required className="campo"><option value="">Escolha…</option>{opcoesFornecedor}</select></label>
          <p className="text-[12px] text-slate-500 md:col-span-3">Cria a conta &quot;Crédito &lt;fornecedor&gt;&quot;, as formas &quot;Maquininha &lt;fornecedor&gt; crédito/débito&quot; com a tabela de taxas da Route 66 (editável em <Link href="/financeiro/formas-pagamento" className="text-marca hover:underline">Formas de pagamento</Link>) e a forma &quot;Crédito &lt;fornecedor&gt;&quot; para pagar compras dele.</p>
        </FormAcao>
      </Bloco>
    </Pagina>
  );
}
