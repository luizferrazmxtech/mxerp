import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { usuarioAtual } from "@/lib/auth/atual";
import { Pagina } from "@/components/ui/Pagina";
import { tabelasDasFinanceiras } from "@/lib/veiculos/financeiras";
import { exigirLojaDeVeiculos } from "@/lib/veiculos/guarda";
import { listarVeiculos } from "@/lib/veiculos/lista";
import { NEGOCIACAO_EDITAVEL, type DadosNegociacao } from "@/lib/veiculos/negocio";
import { negociacaoCompleta } from "@/lib/veiculos/negociacoes";
import { tabelasDeUso } from "@/lib/veiculos/precos";
import { placaFmt } from "@/lib/veiculos/tipos";
import { vistoriasParaTroca } from "@/lib/veiculos/vistorias";
import FormNegociacao, { type VeiculoProposta } from "./FormNegociacao";

const n2 = (v: unknown) => Number(v ?? 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const titulo = (l: { marca: string | null; modelo: string | null; versao: string | null; anoModelo: number | null; nome: string }) => [l.marca, l.modelo, l.versao, l.anoModelo].filter(Boolean).join(" ") || l.nome;

/** Formulário da proposta. `veiculoId` (vindo da ficha ou do card do veículo) já escolhe o veículo. */
export default async function PaginaFormNegociacao({ id, veiculoId, vistoriaId }: { id?: string; veiculoId?: string; vistoriaId?: string }) {
  await exigirLojaDeVeiculos();
  const u = await usuarioAtual();
  const n = id ? await negociacaoCompleta(id) : null;
  if (id && !n) notFound();
  if (n && !NEGOCIACAO_EDITAVEL.has(n.situacao)) redirect(`/veiculos/negociacoes/${n.id}`);
  const trocas = n?.pagamentos.map((p) => p.vistoriaId).filter((x): x is string => !!x) ?? [];
  const [{ linhas }, tabelas, financeiras, vistorias, vendedores] = await Promise.all([
    listarVeiculos({ sit: "todos", o: "nome" }), tabelasDeUso(), tabelasDasFinanceiras(n?.pagamentos.find((p) => p.financeiraId)?.financeiraId),
    vistoriasParaTroca(trocas[0] ?? vistoriaId), prisma.usuario.findMany({ where: { ativo: true }, select: { id: true, nome: true }, orderBy: { nome: "asc" } }),
  ]);
  // só o que está no pátio entra em proposta nova; na edição, o veículo da proposta continua na lista
  const veiculos: VeiculoProposta[] = linhas.filter((l) => l.situacao === "estoque" || l.situacao === "reservado" || l.produtoId === n?.produtoId)
    .map((l) => ({ id: l.produtoId, titulo: titulo(l), placa: l.placa ? placaFmt(l.placa) : null, avista: l.avista, parcelado: l.parcelado, situacao: l.situacao }));
  const escolhido = veiculos.find((v) => v.id === veiculoId);
  const vistoria = vistorias.find((v) => v.id === vistoriaId);
  const inicial: DadosNegociacao = n ? {
    produtoId: n.produtoId, clienteId: n.clienteId ?? "", interessado: n.interessado ?? "", telefone: n.telefone ?? "", vendedorId: n.vendedorId ?? u?.id ?? "",
    tabela: n.tabela === "PARCELADO" ? "PARCELADO" : "AVISTA", valorProposta: n2(n.valorProposta), validade: n.validade ? n.validade.toISOString().slice(0, 10) : "", observacoes: n.observacoes ?? "",
    pagamentos: n.pagamentos.map((p) => ({
      tipo: p.tipo, valor: n2(p.valor), observacao: p.observacao ?? "", vistoriaId: p.vistoriaId ?? undefined, financeiraId: p.financeiraId ?? undefined, retorno: p.retorno ?? undefined,
      prazo: p.prazo ? String(p.prazo) : undefined, coeficiente: p.coeficiente ? Number(p.coeficiente).toLocaleString("pt-BR", { maximumFractionDigits: 8 }) : undefined, vezes: p.vezes ? String(p.vezes) : undefined,
    })),
  } : {
    produtoId: escolhido?.id ?? "", clienteId: "", interessado: "", telefone: "", vendedorId: u?.id ?? "", tabela: "AVISTA", valorProposta: escolhido ? n2(escolhido.avista) : "", validade: "", observacoes: "",
    pagamentos: vistoria ? [{ tipo: "TROCA", valor: vistoria.valorAvaliado ? n2(vistoria.valorAvaliado) : "", vistoriaId: vistoria.id }] : [],
  };
  return (
    <Pagina titulo={n ? `Editar proposta nº ${n.numero}` : "Nova proposta"} icone="negociacao"
      trilha={[{ rotulo: "Veículos", href: "/veiculos" }, { rotulo: "Negociações", href: "/veiculos/negociacoes" }, { rotulo: n ? "Editar" : "Adicionar" }]}>
      <FormNegociacao inicial={inicial} id={id} cliente={n?.cliente ? { id: n.cliente.id, nome: n.cliente.nome } : null} veiculos={veiculos} financeiras={financeiras} vistorias={vistorias}
        vendedores={vendedores} temTabelas={!!tabelas.parcelado} />
    </Pagina>
  );
}
