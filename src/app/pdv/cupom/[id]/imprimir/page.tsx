import { notFound } from "next/navigation";
import { exigirUsuario } from "@/lib/auth/atual";
import { dadosCupom } from "@/lib/pdv/cupom";
import BotaoImprimir from "@/components/orcamentos/BotaoImprimir";
import BotaoVoltar from "./BotaoVoltar";

export const dynamic = "force-dynamic";
export const metadata = { title: "Cupom de conferência" };

const n2 = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtd = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 3 });
const doc = (d: string | null | undefined) => !d ? "" : d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4") : d;
const quando = (d: Date) => `${d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} ${d.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" })}`;

const Linha = ({ e, d, forte }: { e: React.ReactNode; d: React.ReactNode; forte?: boolean }) => (
  <div className={`flex justify-between gap-2 ${forte ? "text-[15px] font-bold" : ""}`}><span>{e}</span><span className="whitespace-nowrap">{d}</span></div>
);
const Tracejado = () => <div className="my-1.5 border-t border-dashed border-black" />;

/**
 * Cupom de conferência (NÃO fiscal) da venda, para bobina térmica de 80 mm (Bematech MP-4200, Elgin i9 e parecidas),
 * impresso pelo navegador. Só texto preto, sem cinza, porque a térmica não imprime tons.
 * ?embutido=1: sem a barra de botões (o PDV mostra a página dentro da janela do fim da venda).
 */
export default async function CupomConferencia({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ embutido?: string }> }) {
  await exigirUsuario();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const c = await dadosCupom(id);
  if (!c) notFound();
  const e = c.empresa;
  return (
    <div className="bg-white">
      <style>{"@media print { @page { size: 80mm auto; margin: 3mm 2mm } html, body { background: #fff } }"}</style>
      {!sp.embutido && (
        <div className="no-print mx-auto flex max-w-[420px] flex-wrap items-center gap-2 p-4 pb-2">
          <BotaoVoltar />
          <BotaoImprimir />
        </div>
      )}
      <div className="cupom mx-auto w-[72mm] bg-white px-0.5 py-2 font-sans text-[12px] font-medium leading-snug text-black">
        {e && (
          <div className="text-center">
            <div className="text-[14px] font-bold uppercase">{e.nome}</div>
            {e.razao !== e.nome && <div>{e.razao}</div>}
            <div>CNPJ {doc(e.cnpj)}{e.ie ? ` · IE ${e.ie}` : ""}</div>
            {e.endereco && <div>{e.endereco}</div>}
            {e.telefone && <div>Fone {e.telefone}</div>}
          </div>
        )}
        <Tracejado />
        <div className="text-center text-[13px] font-bold">CUPOM DE CONFERÊNCIA</div>
        <div className="text-center font-bold">NÃO É DOCUMENTO FISCAL</div>
        {c.cancelada && <div className="mt-1 text-center text-[14px] font-bold">*** VENDA CANCELADA ***</div>}
        <Tracejado />
        <Linha e={<b>Venda nº {c.numero}</b>} d={quando(c.data)} />
        {(c.caixa != null || c.operador) && <Linha e={c.caixa != null ? `Caixa ${c.caixa}` : ""} d={c.operador ? `Operador: ${c.operador}` : ""} />}
        <div>Cliente: {c.cliente ? `${c.cliente.nome}${c.cliente.documento ? ` · ${doc(c.cliente.documento)}` : ""}` : "Consumidor final"}</div>
        <Tracejado />
        <div className="flex justify-between font-bold"><span>Item · Descrição</span><span>Total</span></div>
        <div className="space-y-1">
          {c.itens.map((i, k) => (
            <div key={k}>
              <div>{String(k + 1).padStart(3, "0")} {i.codigo} {i.nome}</div>
              <Linha e={<span className="pl-6">{qtd(i.quantidade)} {i.unidade} x {n2(i.valorUnit)}{i.desconto > 0 ? ` (−${n2(i.desconto)})` : ""}</span>} d={n2(i.total)} />
            </div>
          ))}
        </div>
        <Tracejado />
        <Linha e={`Qtd. de itens ${c.itens.length}`} d="" />
        {(c.desconto > 0 || c.frete > 0) && <Linha e="Subtotal R$" d={n2(c.subtotal)} />}
        {c.desconto > 0 && <Linha e="Desconto R$" d={`−${n2(c.desconto)}`} />}
        {c.frete > 0 && <Linha e="Frete R$" d={n2(c.frete)} />}
        <Linha forte e="TOTAL R$" d={n2(c.total)} />
        {c.pagamentos.length > 0 && <Tracejado />}
        {c.pagamentos.map((p, k) => <Linha key={k} e={`${p.forma}${p.parcelas > 1 ? ` (${p.parcelas}x)` : ""}`} d={n2(p.valor)} />)}
        {c.troco > 0 && <Linha e="Troco R$" d={n2(c.troco)} />}
        {c.observacoes && (<><Tracejado /><div className="whitespace-pre-wrap">{c.observacoes}</div></>)}
        <Tracejado />
        {c.nfce && <div className="text-center">NFC-e nº {c.nfce.numero} emitida para esta venda</div>}
        <div className="text-center">Obrigado pela preferência!</div>
        <div className="text-center">Impresso em {quando(new Date())}</div>
      </div>
    </div>
  );
}
