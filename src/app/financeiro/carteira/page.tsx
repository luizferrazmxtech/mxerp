import Link from "next/link";
import { prisma } from "@/lib/db";
import { diaSP, rotuloMesCurto } from "@/lib/datas";
import { carteiraEmAberto, chaveMes, creditosFornecedores, fechamentosCarteira } from "@/lib/compras/carteira";
import { brl, data } from "@/lib/ui/format";
import { Bloco, Pagina } from "@/components/ui/Pagina";
import BotaoExcluir from "@/components/ui/BotaoExcluir";
import FormAcao from "@/components/financeiro/FormAcao";
import { criarCreditoAcao, desfazerFechamentoAcao, fecharCarteiraAcao, passarParaCarteiraAcao, salvarCarteiraAcao } from "./acoes";

export const dynamic = "force-dynamic";
export const metadata = { title: "Carteira de fornecedores" };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const nomeDe = (p: { nome: string; fantasia: string | null }) => p.fantasia || p.nome;

export default async function Carteira() {
  const [abertos, fechamentos, creditos, configs, fornecedores, formas] = await Promise.all([
    carteiraEmAberto(),
    fechamentosCarteira(),
    creditosFornecedores(),
    prisma.fornecedorCarteira.findMany({ include: { fornecedor: { select: { nome: true, fantasia: true } } } }),
    prisma.pessoa.findMany({ where: { fornecedor: true, ativo: true }, select: { id: true, nome: true, fantasia: true }, orderBy: { nome: "asc" } }),
    prisma.formaPagamento.findMany({ where: { ativa: true }, select: { id: true, nome: true, boletoInter: true }, orderBy: { nome: "asc" } }),
  ]);
  const totalAberto = abertos.reduce((s, g) => s + g.total, 0);
  const formaBoleto = formas.find((f) => /boleto/i.test(f.nome) && !f.boletoInter)?.id ?? "";
  const mesAnterior = (() => { const h = diaSP(); return chaveMes(new Date(Date.UTC(h.getUTCFullYear(), h.getUTCMonth() - 1, 1))); })();
  const opcoesFornecedor = fornecedores.map((f) => <option key={f.id} value={f.id}>{nomeDe(f)}{f.fantasia && f.fantasia !== f.nome ? ` (${f.nome})` : ""}</option>);

  return (
    <Pagina titulo="Carteira de fornecedores" icone="carrinho" trilha={[{ rotulo: "Financeiro", href: "/financeiro" }, { rotulo: "Carteira de fornecedores" }]}>
      <div className="mb-3 grid gap-3 md:grid-cols-3">
        <div className="cartao p-4"><div className="text-xs text-slate-500">Em carteira, a fechar ({abertos.length} mês/fornecedor)</div><div className="text-xl font-semibold">{brl(totalAberto)}</div><div className="text-[12px] text-slate-500">Já está no fluxo de caixa como previsão parcelada</div></div>
        <div className="cartao p-4"><div className="text-xs text-slate-500">Crédito com fornecedores (maquininha)</div><div className="text-xl font-semibold">{brl(creditos.reduce((s, c) => s + c.saldo, 0))}</div><div className="text-[12px] text-slate-500">Abate compras pagas com a forma &quot;Crédito …&quot;</div></div>
        <div className="cartao p-4"><div className="text-xs text-slate-500">Fornecedores que fazem carteira</div><div className="text-xl font-semibold">{configs.filter((c) => c.ativa).length}</div></div>
      </div>

      <Bloco icone="carrinho" titulo={<>Carteira <b>em aberto</b></>} subtitulo="Compras de fornecedores que fazem carteira, juntadas por mês (dia 1 ao último dia). Ao fechar, vira um só financeiro parcelado sem juros nas contas a pagar.">
        {!abertos.length && <p className="text-[13px] text-slate-500">Nenhuma compra em carteira esperando fechamento.</p>}
        <div className="grid gap-3">
          {abertos.map((g) => (
            <div key={`${g.fornecedorId}:${g.mes}`} className="rounded border border-slate-200 p-3">
              <div className="mb-2 flex flex-wrap items-baseline gap-2">
                <b>{g.fornecedor}</b><span className="text-slate-500">{rotuloMesCurto(g.mes)}</span>
                <span className="ml-auto text-lg font-semibold">{brl(g.total)}</span>
              </div>
              <div className="mb-3 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-slate-600">
                {g.compras.map((c) => <Link key={c.id} href={`/compras/${c.id}`} className="hover:underline">Compra nº {c.numero}{c.nfe ? ` (NF ${c.nfe})` : ""} · {data(c.data)} · {brl(c.valor)}</Link>)}
              </div>
              <FormAcao acao={fecharCarteiraAcao} limpar={false} className="grid items-end gap-3 md:grid-cols-5" botao="Fechar carteira" classeBotao="btn">
                <input type="hidden" name="fornecedorId" value={g.fornecedorId} /><input type="hidden" name="mes" value={g.mes} />
                <label><span className="rotulo obrig">Parcelas (sem juros)</span>
                  <select name="parcelas" defaultValue={g.parcelas} className="campo">{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}x de {brl(Math.round((g.total / (i + 1)) * 100) / 100)}</option>)}</select></label>
                <label><span className="rotulo obrig">1º vencimento</span><input type="date" name="primeiroVencimento" required defaultValue={iso(g.primeiroVencimento)} className="campo" /></label>
                <label className="md:col-span-2"><span className="rotulo">Forma de pagamento</span>
                  <select name="formaPagamentoId" defaultValue={formaBoleto} className="campo"><option value="">—</option>{formas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}</select></label>
              </FormAcao>
            </div>
          ))}
        </div>
      </Bloco>

      <Bloco icone="lista" titulo={<>Carteiras <b>fechadas</b></>} subtitulo="As parcelas ficam nas contas a pagar. Desfazer devolve as compras para a carteira em aberto (só sem parcela paga ou com boleto).">
        <div className="overflow-x-auto">
          <table className="tabela">
            <thead><tr><th>Fornecedor</th><th>Mês</th><th>Compras</th><th>Parcelas</th><th className="text-right">Total</th><th className="w-16 text-right">Ações</th></tr></thead>
            <tbody>
              {fechamentos.map((f) => (
                <tr key={f.id} id={`f-${f.id}`}>
                  <td className="font-medium">{f.fornecedorNome}<div className="text-[11px] text-slate-500">Fechada em {data(f.createdAt)}{f.usuarioNome ? ` por ${f.usuarioNome}` : ""}</div></td>
                  <td>{rotuloMesCurto(chaveMes(f.mes))}</td>
                  <td className="text-[12px]">{f.compras.map((c, i) => <span key={c.id}>{i ? ", " : ""}<Link href={`/compras/${c.id}`} className="hover:underline">nº {c.numero}</Link></span>)}</td>
                  <td className="text-[12px]">{f.lancamentos.map((l) => <div key={l.id}><Link href={`/financeiro/lancamentos/${l.id}`} className="hover:underline">{l.parcela}/{f.parcelas} · {data(l.vencimento)} · {brl(Number(l.valor))}</Link>{l.pagoEm && <span className="ml-1 text-emerald-700">pago</span>}</div>)}</td>
                  <td className="text-right">{brl(f.total)}</td>
                  <td className="text-right"><BotaoExcluir acao={desfazerFechamentoAcao.bind(null, f.id)} pergunta={`Desfazer o fechamento da carteira ${f.fornecedorNome} ${rotuloMesCurto(chaveMes(f.mes))}? As ${f.parcelas} parcelas saem das contas a pagar.`} /></td>
                </tr>
              ))}
              {!fechamentos.length && <tr><td colSpan={6} className="py-6 text-center text-slate-500">Nenhuma carteira fechada ainda.</td></tr>}
            </tbody>
          </table>
        </div>
      </Bloco>

      <Bloco icone="editar" titulo={<>Fornecedores que <b>fazem carteira</b></>} subtitulo="Vale só para esta empresa. Parcelas e 1ª parcela são o padrão da previsão no fluxo de caixa; no fechamento você escolhe o número real de parcelas.">
        <table className="tabela mb-3">
          <thead><tr><th>Fornecedor</th><th>Parcelas (previsão)</th><th>1ª parcela</th><th>Situação</th></tr></thead>
          <tbody>
            {configs.map((c) => <tr key={c.id} className={c.ativa ? "" : "opacity-50"}><td className="font-medium">{nomeDe(c.fornecedor)}</td><td>{c.parcelas}x</td><td>{c.diasPrimeira} dias depois do fim do mês</td><td>{c.ativa ? "Faz carteira" : "Desligada"}</td></tr>)}
            {!configs.length && <tr><td colSpan={4} className="py-4 text-center text-slate-500">Nenhum fornecedor marcado ainda.</td></tr>}
          </tbody>
        </table>
        <FormAcao acao={salvarCarteiraAcao} limpar={false} className="grid items-end gap-3 md:grid-cols-6" botao="Salvar" classeBotao="btn">
          <label className="md:col-span-2"><span className="rotulo obrig">Fornecedor</span><select name="fornecedorId" required className="campo"><option value="">Escolha…</option>{opcoesFornecedor}</select></label>
          <label><span className="rotulo">Parcelas (previsão)</span><input name="parcelas" type="number" min={1} max={24} defaultValue={10} className="campo" /></label>
          <label><span className="rotulo">1ª parcela (dias após o fim do mês)</span><input name="diasPrimeira" type="number" min={0} max={120} defaultValue={30} className="campo" /></label>
          <label><span className="rotulo">Situação</span><select name="ativa" className="campo"><option value="1">Faz carteira</option><option value="0">Desligada</option></select></label>
        </FormAcao>
        <hr className="my-4 border-slate-200" />
        <p className="mb-2 text-[13px] text-slate-600">Compras já lançadas com contas a pagar soltas (ex.: as de novembro): passe para a carteira. As contas a pagar em aberto dessas compras saem e o valor entra na carteira do mês.</p>
        <FormAcao acao={passarParaCarteiraAcao} limpar={false} className="grid items-end gap-3 md:grid-cols-6" botao="Passar para a carteira" classeBotao="btn-sec">
          <label className="md:col-span-2"><span className="rotulo obrig">Fornecedor</span><select name="fornecedorId" required className="campo"><option value="">Escolha…</option>{configs.filter((c) => c.ativa).map((c) => <option key={c.id} value={c.fornecedorId}>{nomeDe(c.fornecedor)}</option>)}</select></label>
          <label><span className="rotulo obrig">Mês das compras</span><input type="month" name="mes" required defaultValue={mesAnterior} className="campo" /></label>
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
