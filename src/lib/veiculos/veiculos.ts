import { Prisma, type Veiculo } from "@prisma/client";
import { lerNumero } from "@/lib/itens/tipos";
import type { VeicProdNota } from "@/lib/fiscal/nfe";
import {
  chassiValido, normalizarChassi, normalizarPlaca, placaFmt, placaValida, renavamValido, nomeCombustivel, CORES_DENATRAN,
  type DadosVeiculo, VEICULO_VAZIO,
} from "./tipos";

type Tx = Prisma.TransactionClient;
const t = (s: string | undefined | null) => (s ?? "").trim() || null;
/** Números inteiros (km, ano, portas): "45.000" é 45 mil, não 45,0. */
const inteiro = (s: string | undefined | null) => {
  const d = (s ?? "").split(",")[0].replace(/\D/g, "");
  return d ? Number(d) : null;
};
const anoAtual = () => new Date().getFullYear();

/** Confere e converte o formulário do veículo nos campos do banco (erro com mensagem para a tela). */
export function lerVeiculo(d: DadosVeiculo) {
  const placa = t(d.placa) ? normalizarPlaca(d.placa) : null;
  if (placa && !placaValida(placa)) throw new Error(`Placa ${d.placa} inválida: use ABC1234 ou ABC1D23 (Mercosul)`);
  const chassi = t(d.chassi) ? normalizarChassi(d.chassi) : null;
  // chassi de 17 caracteres é obrigatório desde 1989; veículo antigo pode ter outro formato, então só o 0 km é barrado
  if (chassi && d.condicao === "NOVO" && !chassiValido(chassi)) throw new Error("Chassi inválido: o VIN tem 17 letras e números (sem I, O e Q)");
  if (chassi && chassi.length < 5) throw new Error("Chassi incompleto");
  const renavam = t(d.renavam)?.replace(/\D/g, "") || null;
  if (renavam && !renavamValido(renavam)) throw new Error(`RENAVAM ${d.renavam} inválido (dígito verificador não confere)`);
  const anoFabricacao = inteiro(d.anoFabricacao), anoModelo = inteiro(d.anoModelo);
  for (const a of [anoFabricacao, anoModelo]) if (a != null && (a < 1900 || a > anoAtual() + 2)) throw new Error(`Ano ${a} inválido`);
  if (anoFabricacao && anoModelo && (anoModelo < anoFabricacao || anoModelo > anoFabricacao + 1)) throw new Error("O ano do modelo deve ser o de fabricação ou o seguinte");
  const km = inteiro(d.km);
  if (km != null && km < 0) throw new Error("Quilometragem não pode ser negativa");
  const dataEntrada = t(d.dataEntrada) ? new Date(`${d.dataEntrada}T12:00:00-03:00`) : null;
  return {
    condicao: ["NOVO", "SEMINOVO", "USADO"].includes(d.condicao) ? d.condicao : "USADO", tipo: t(d.tipo) ?? "AUTOMOVEL",
    marca: t(d.marca), modelo: t(d.modelo), versao: t(d.versao), anoFabricacao, anoModelo, placa, chassi, renavam,
    cor: t(d.cor), corDenatran: t(d.corDenatran), combustivel: t(d.combustivel), km, cambio: t(d.cambio), portas: inteiro(d.portas),
    numeroMotor: t(d.numeroMotor), potencia: t(d.potencia), cilindradas: t(d.cilindradas), lotacao: inteiro(d.lotacao),
    opcionais: [...new Set((d.opcionais ?? []).map((o) => o.trim()).filter(Boolean))], observacoes: t(d.observacoes),
    codigoFipe: t(d.codigoFipe), valorFipe: lerNumero(d.valorFipe) == null ? null : new Prisma.Decimal(lerNumero(d.valorFipe)!),
    dataEntrada: dataEntrada && !isNaN(dataEntrada.getTime()) ? dataEntrada : null,
    tpOp: t(d.tpOp) ?? "0", codigoCor: t(d.codigoCor), tpPint: t(d.tpPint), tpVeic: t(d.tpVeic), espVeic: t(d.espVeic),
    condVin: d.condVin === "R" ? "R" : "N", condVeic: ["1", "2", "3"].includes(d.condVeic) ? d.condVeic : "1", cMod: t(d.cMod),
    cmt: lerNumero(d.cmt) == null ? null : new Prisma.Decimal(lerNumero(d.cmt)!), distEixos: t(d.distEixos), numeroSerie: t(d.numeroSerie), tpRest: t(d.tpRest) ?? "0",
  };
}

/** Grava (ou apaga, com `null`) o veículo do produto, recusando placa/chassi/RENAVAM que já estão em outro veículo. */
export async function salvarVeiculo(tx: Tx, produtoId: string, d: DadosVeiculo | null | undefined) {
  if (!d) {
    await tx.veiculo.deleteMany({ where: { produtoId } });
    return;
  }
  const v = lerVeiculo(d);
  for (const [campo, valor, rotulo] of [["placa", v.placa, "placa"], ["chassi", v.chassi, "chassi"], ["renavam", v.renavam, "RENAVAM"]] as const) {
    if (!valor) continue;
    const outro = await tx.veiculo.findFirst({ where: { [campo]: valor, NOT: { produtoId } }, select: { produto: { select: { codigo: true, nome: true } } } });
    if (outro) throw new Error(`O ${rotulo} ${valor} já está no veículo ${outro.produto.codigo} (${outro.produto.nome})`);
  }
  await tx.veiculo.upsert({ where: { produtoId }, create: { produtoId, ...v }, update: v });
}

/** Formulário a partir do banco. */
export function veiculoParaForm(v: Veiculo): DadosVeiculo {
  const s = (x: unknown) => (x == null ? "" : String(x));
  return {
    ...VEICULO_VAZIO,
    condicao: v.condicao, tipo: v.tipo, marca: s(v.marca), modelo: s(v.modelo), versao: s(v.versao), anoFabricacao: s(v.anoFabricacao), anoModelo: s(v.anoModelo),
    placa: s(v.placa), chassi: s(v.chassi), renavam: s(v.renavam), cor: s(v.cor), corDenatran: s(v.corDenatran), combustivel: s(v.combustivel),
    km: v.km == null ? "" : v.km.toLocaleString("pt-BR"), cambio: s(v.cambio), portas: s(v.portas), numeroMotor: s(v.numeroMotor), potencia: s(v.potencia),
    cilindradas: s(v.cilindradas), lotacao: s(v.lotacao), opcionais: v.opcionais, observacoes: s(v.observacoes), codigoFipe: s(v.codigoFipe),
    valorFipe: v.valorFipe == null ? "" : Number(v.valorFipe).toLocaleString("pt-BR", { minimumFractionDigits: 2 }),
    dataEntrada: v.dataEntrada ? v.dataEntrada.toISOString().slice(0, 10) : "",
    tpOp: v.tpOp, codigoCor: s(v.codigoCor), tpPint: s(v.tpPint), tpVeic: s(v.tpVeic), espVeic: s(v.espVeic), condVin: v.condVin, condVeic: v.condVeic,
    cMod: s(v.cMod), cmt: v.cmt == null ? "" : String(Number(v.cmt)).replace(".", ","), distEixos: s(v.distEixos), numeroSerie: s(v.numeroSerie), tpRest: v.tpRest,
  };
}

/** Grupo veicProd da NF-e (veículo novo). Campos obrigatórios que faltam viram erro antes de gastar o número da nota. */
export function veicProdDe(v: Veiculo, produto: { codigo: string; pesoLiquido?: unknown; pesoBruto?: unknown }): VeicProdNota {
  const faltam: string[] = [];
  const req = <T>(x: T | null | undefined, rotulo: string): T => {
    if (x == null || x === "") faltam.push(rotulo);
    return x as T;
  };
  const r: VeicProdNota = {
    tpOp: v.tpOp || "0", chassi: req(v.chassi, "chassi"), cCor: req(v.codigoCor || v.corDenatran, "código da cor"),
    xCor: req(v.cor, "cor"), pot: req(v.potencia, "potência (CV)"), cilin: req(v.cilindradas, "cilindradas"),
    pesoL: produto.pesoLiquido == null ? null : Number(produto.pesoLiquido), pesoB: produto.pesoBruto == null ? null : Number(produto.pesoBruto),
    nSerie: v.numeroSerie || "0", tpComb: req(v.combustivel, "combustível"), nMotor: req(v.numeroMotor, "número do motor"),
    CMT: Number(v.cmt ?? 0), dist: req(v.distEixos, "distância entre eixos"), anoMod: req(v.anoModelo, "ano do modelo"), anoFab: req(v.anoFabricacao, "ano de fabricação"),
    tpPint: req(v.tpPint, "tipo de pintura"), tpVeic: req(v.tpVeic, "tipo de veículo (RENAVAM)"), espVeic: req(v.espVeic, "espécie (RENAVAM)"),
    VIN: v.condVin || "N", condVeic: v.condVeic || "1", cMod: req(v.cMod, "código marca/modelo (RENAVAM)"),
    cCorDENATRAN: req(v.corDenatran, "cor DENATRAN"), lota: req(v.lotacao, "lotação"), tpRest: v.tpRest || "0",
  };
  if (faltam.length) throw new Error(`Veículo novo ${produto.codigo}: preencha na aba Veículo do produto (dados da NF-e) ${faltam.join(", ")}`);
  return r;
}

/** Informações adicionais do item (infAdProd) para o veículo usado/seminovo: o que identifica o veículo no documento. */
export function infAdProdVeiculo(v: Veiculo) {
  const ano = v.anoFabricacao && v.anoModelo ? `${v.anoFabricacao}/${v.anoModelo}` : v.anoModelo ?? v.anoFabricacao;
  const corDen = CORES_DENATRAN.find((c) => c.valor === v.corDenatran)?.nome;
  return [
    v.marca || v.modelo ? `Marca/modelo: ${[v.marca, v.modelo, v.versao].filter(Boolean).join(" ")}` : "",
    ano ? `Ano fab/mod: ${ano}` : "",
    v.placa ? `Placa: ${placaFmt(v.placa)}` : "",
    v.chassi ? `Chassi: ${v.chassi}` : "",
    v.renavam ? `RENAVAM: ${v.renavam}` : "",
    v.cor || corDen ? `Cor: ${v.cor || corDen}` : "",
    v.combustivel ? `Combustível: ${nomeCombustivel(v.combustivel) || v.combustivel}` : "",
    v.numeroMotor ? `Motor: ${v.numeroMotor}` : "",
    v.km != null ? `Km: ${v.km.toLocaleString("pt-BR")}` : "",
  ].filter(Boolean).join(" | ").slice(0, 500);
}

/** Veículo novo (0 km) usa o grupo veicProd; usado e seminovo vão como mercadoria com os dados nas informações do item. */
export const ehNovo = (v: Pick<Veiculo, "condicao">, produtoEspecifico?: string | null) => v.condicao === "NOVO" || produtoEspecifico === "Veículo novo";
