import Link from "@/components/Link";
import { prisma } from "@/lib/db";
import { garantirPadroes } from "@/lib/financeiro/padroes";
import { exigirUsuario } from "@/lib/auth/atual";
import { caixaAberto, resumoCaixa } from "@/lib/pdv/caixa";
import { pode } from "@/lib/auth/permissoesAcao";
import { brl, dataSP, horaSP } from "@/lib/ui/format";
import Icone from "@/components/Icone";
import Pdv from "./Pdv";
import { pixPagSeguroAtivo } from "@/lib/pagseguro/pagseguro";
import { pixInterAtivo } from "@/lib/financeiro/pixInter";
import AbrirCaixa from "./AbrirCaixa";
import FecharCaixa from "./FecharCaixa";
import MovimentoCaixa from "./MovimentoCaixa";
import { lojaAtual, nomeLoja, MSG_SEM_BALCAO } from "@/lib/empresa/atual";
import { temParAVista } from "@/lib/itens/precoForma";
import { tabelasDaForma } from "@/lib/veiculos/precos";

const cnpjFmt = (c: string) => c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");

export const dynamic = "force-dynamic";
export const metadata = { title: "PDV" };

export default async function PdvPage({ searchParams }: { searchParams: Promise<{ acao?: string; voltar?: string }> }) {
  const u = await exigirUsuario();
  const caixa = await caixaAberto(u.id);
  const loja = await lojaAtual();
  const empresa = loja ? { id: loja.id, nome: nomeLoja(loja), cnpj: cnpjFmt(loja.cnpj) } : null;
  // empresa só de serviços: nada de PDV (se ficou um caixa aberto por engano, só dá para fechá-lo)
  if (loja && !loja.vendaBalcao) {
    return (
      <div className="flex min-h-[calc(100vh-50px)] flex-col items-center px-4 pt-10">
        <section className="cartao w-full max-w-[475px] p-5 text-center">
          <Icone nome="alerta" size={28} className="mx-auto text-amber-600" />
          <h1 className="mt-2 text-[17px] font-semibold">{empresa?.nome} não faz venda balcão</h1>
          <p className="mt-1 text-[13px] text-slate-600">{MSG_SEM_BALCAO}</p>
          {caixa && (
            <p className="mt-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
              O caixa {caixa.numero ?? ""} ficou aberto nesta empresa. <Link href={`/vendas/caixas/${caixa.id}`} className="font-semibold underline">Ver e fechar o caixa</Link>
            </p>
          )}
          <Link href="/" className="btn-sec mt-4 inline-block">Voltar ao início</Link>
        </section>
      </div>
    );
  }
  if (!caixa) return <AbrirCaixa empresa={empresa} />;
  const { acao, voltar } = await searchParams;
  // sangria/reforço/fechar abertos pela lista de vendas balcão voltam para lá
  const volta = voltar?.startsWith("/vendas/") ? voltar : undefined;
  await prisma.$transaction((tx) => garantirPadroes(tx));
  const formas = await prisma.formaPagamento.findMany({ where: { ativa: true }, orderBy: { nome: "asc" } });
  const ordem = ["Dinheiro", "PIX", "PIX (PagSeguro)", "Cartão de débito", "Cartão de débito (PagSeguro)", "Cartão de crédito", "Cartão de crédito (PagSeguro)"];
  formas.sort((a, b) => (ordem.indexOf(a.nome) + 1 || 99) - (ordem.indexOf(b.nome) + 1 || 99));
  const resumo = await resumoCaixa(caixa.id);
  const pixAtivo = await pixPagSeguroAtivo();
  const pixInter = !!(await pixInterAtivo());
  const contas = acao === "sangria" || acao === "suprimento" || acao === "reforco"
    ? await prisma.contaBancaria.findMany({ where: { ativa: true, NOT: { nome: "Caixa" } }, orderBy: { nome: "asc" }, select: { id: true, nome: true } })
    : [];
  const movs = resumo.movimentos.length > 0 && (
    <div className="space-y-0.5 border-t pt-1">
      {resumo.movimentos.map((m) => (
        <div key={m.id} className="flex justify-between text-slate-600">
          <span>{m.tipo === "SANGRIA" ? "Sangria" : "Reforço"} {horaSP(m.createdAt)}{m.motivo ? ` · ${m.motivo}` : ""}</span>
          <span>{m.tipo === "SANGRIA" ? "−" : "+"}{brl(m.valor)}</span>
        </div>
      ))}
    </div>
  );
  return (
    <>
      <Pdv formas={formas.map((f) => ({ id: f.id, nome: f.nome, diasPrazo: f.diasPrazo, pix: pixAtivo && f.pagseguro && f.tPag === "17", pixInter: pixInter && !f.pagseguro && f.tPag === "17", tPag: f.tPag, taxa: Number(f.taxa), taxas: f.taxas, precoAVista: f.precoAVista }))} podeDesconto={await pode(u.papel, "pdv.desconto")} podeSangria={await pode(u.papel, "pdv.sangria")} podeCancelar={await pode(u.papel, "pdv.cancelar")} temTabelas={temParAVista(await tabelasDaForma())} podeNfce={["ADMIN", "GERENTE", "OPERADOR", "CAIXA"].includes(u.papel)} empresa={empresa}
        caixa={{ numero: caixa.numero, operador: (await prisma.usuario.findUnique({ where: { id: caixa.usuarioId }, select: { nome: true } }))?.nome ?? "", abertoEm: `${dataSP(caixa.abertoEm)} ${horaSP(caixa.abertoEm)}`, vendas: resumo.vendas, total: resumo.total }} />
      {acao === "fechar" && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-3 pt-10 sm:p-4 sm:pt-20">
          <div className="cartao w-full max-w-md shadow-xl">
            <div className="flex items-center border-b px-4 py-3">
              <h3 className="text-[16px]">Fechar o <b>caixa</b></h3>
              <Link href={volta ?? "/pdv"} className="ml-auto text-slate-500 hover:text-black" aria-label="Fechar"><Icone nome="fechar" /></Link>
            </div>
            <div className="space-y-1 border-b p-4 text-[13px]">
              <div className="flex justify-between"><span>Caixa nº</span><span>{caixa.numero ?? "—"}</span></div>
              <div className="flex justify-between"><span>Abertura ({dataSP(caixa.abertoEm)} {horaSP(caixa.abertoEm)})</span><span>{brl(caixa.valorAbertura)}</span></div>
              {resumo.porForma.map(([f, v]) => <div key={f} className="flex justify-between"><span>{f}</span><span>{brl(v)}</span></div>)}
              <div className="flex justify-between border-t pt-1 font-semibold"><span>{resumo.vendas} venda(s)</span><span>{brl(resumo.total)}</span></div>
              {movs}
              <div className="flex justify-between text-marca-escura"><span>Dinheiro esperado na gaveta</span><span>{brl(resumo.dinheiroEsperado)}</span></div>
            </div>
            <div className="p-4"><FecharCaixa caixaId={caixa.id} linhas={resumo.esperadoPorForma.map(({ forma, esperado }) => ({ forma, esperado }))} /></div>
          </div>
        </div>
      )}
      {(acao === "sangria" || acao === "suprimento" || acao === "reforco") && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-3 pt-10 sm:p-4 sm:pt-20">
          <div className="cartao w-full max-w-md shadow-xl">
            <div className="flex items-center border-b px-4 py-3">
              <h3 className="text-[16px]"><b>{acao === "sangria" ? "Sangria" : "Reforço"}</b> do caixa</h3>
              <Link href={volta ?? "/pdv"} className="ml-auto text-slate-500 hover:text-black" aria-label="Fechar"><Icone nome="fechar" /></Link>
            </div>
            {movs && <div className="border-b p-4 text-[13px]">{movs}</div>}
            <div className="p-4"><MovimentoCaixa tipo={acao === "sangria" ? "SANGRIA" : "SUPRIMENTO"} contas={contas} disponivel={resumo.dinheiroEsperado} voltar={volta} /></div>
          </div>
        </div>
      )}
    </>
  );
}
