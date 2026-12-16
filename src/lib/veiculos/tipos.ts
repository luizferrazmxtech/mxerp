/**
 * Loja de veículos (personalização por segmento da empresa): tabelas e tipos que a tela usa.
 * Arquivo sem prisma: pode ser importado em componente "use client".
 */

export const SEGMENTO_VEICULOS = "VEICULOS";
export const SEGMENTOS = [
  { valor: "", nome: "Padrão (comércio e serviços)" },
  { valor: SEGMENTO_VEICULOS, nome: "Loja de veículos" },
] as const;

export const CONDICOES = [
  { valor: "NOVO", nome: "0 km (novo)" },
  { valor: "SEMINOVO", nome: "Seminovo" },
  { valor: "USADO", nome: "Usado" },
] as const;

export const TIPOS_VEICULO = [
  { valor: "AUTOMOVEL", nome: "Automóvel" },
  { valor: "CAMINHONETE", nome: "Caminhonete / SUV" },
  { valor: "UTILITARIO", nome: "Utilitário" },
  { valor: "MOTOCICLETA", nome: "Moto" },
  { valor: "CAMINHAO", nome: "Caminhão" },
  { valor: "OUTRO", nome: "Outro" },
] as const;

export const CAMBIOS = [
  { valor: "MANUAL", nome: "Manual" },
  { valor: "AUTOMATICO", nome: "Automático" },
  { valor: "AUTOMATIZADO", nome: "Automatizado" },
  { valor: "CVT", nome: "CVT" },
] as const;

/** tpComb da NF-e (tabela RENAVAM). */
export const COMBUSTIVEIS = [
  { valor: "16", nome: "Flex (álcool/gasolina)" },
  { valor: "02", nome: "Gasolina" },
  { valor: "01", nome: "Álcool" },
  { valor: "03", nome: "Diesel" },
  { valor: "15", nome: "Gás natural veicular" },
  { valor: "17", nome: "Gasolina/álcool/GNV" },
  { valor: "18", nome: "Híbrido (gasolina/elétrico)" },
  { valor: "04", nome: "Gasogênio" },
  { valor: "05", nome: "Gás metano" },
  { valor: "06", nome: "Elétrico (fonte interna)" },
  { valor: "07", nome: "Elétrico (fonte externa)" },
] as const;

/** cCorDENATRAN da NF-e. */
export const CORES_DENATRAN = [
  { valor: "01", nome: "Amarela" }, { valor: "02", nome: "Azul" }, { valor: "03", nome: "Bege" }, { valor: "04", nome: "Branca" },
  { valor: "05", nome: "Cinza" }, { valor: "06", nome: "Dourada" }, { valor: "07", nome: "Grená" }, { valor: "08", nome: "Laranja" },
  { valor: "09", nome: "Marrom" }, { valor: "10", nome: "Prata" }, { valor: "11", nome: "Preta" }, { valor: "12", nome: "Rosa" },
  { valor: "13", nome: "Roxa" }, { valor: "14", nome: "Verde" }, { valor: "15", nome: "Vermelha" }, { valor: "16", nome: "Fantasia" },
] as const;

export const TP_OP = [
  { valor: "1", nome: "1 – Venda concessionária" },
  { valor: "2", nome: "2 – Faturamento direto para consumidor final" },
  { valor: "3", nome: "3 – Venda direta para grandes consumidores" },
  { valor: "0", nome: "0 – Outros" },
] as const;

export const TP_REST = [
  { valor: "0", nome: "0 – Não há" },
  { valor: "1", nome: "1 – Alienação fiduciária" },
  { valor: "2", nome: "2 – Arrendamento mercantil" },
  { valor: "3", nome: "3 – Reserva de domínio" },
  { valor: "4", nome: "4 – Penhor de veículos" },
  { valor: "9", nome: "9 – Outras" },
] as const;

export const COND_VEIC = [
  { valor: "1", nome: "1 – Acabado" },
  { valor: "2", nome: "2 – Inacabado" },
  { valor: "3", nome: "3 – Semiacabado" },
] as const;

/** Opcionais mais comuns (dá para digitar outros). */
export const OPCIONAIS = [
  "Ar-condicionado", "Direção hidráulica", "Direção elétrica", "Vidros elétricos", "Travas elétricas", "Alarme", "Airbag", "Freio ABS",
  "Câmera de ré", "Sensor de estacionamento", "Central multimídia", "Bancos de couro", "Rodas de liga leve", "Teto solar",
  "Piloto automático", "Computador de bordo", "Chave presencial", "Faróis de LED", "Retrovisores elétricos", "Engate",
] as const;

/** Formulário (aba Veículo do produto): tudo texto, como o resto do formulário. */
export type DadosVeiculo = {
  condicao: string; tipo: string; marca: string; modelo: string; versao: string; anoFabricacao: string; anoModelo: string;
  placa: string; chassi: string; renavam: string; cor: string; corDenatran: string; combustivel: string; km: string; cambio: string;
  portas: string; numeroMotor: string; potencia: string; cilindradas: string; lotacao: string; opcionais: string[]; observacoes: string;
  codigoFipe: string; valorFipe: string; dataEntrada: string;
  tpOp: string; codigoCor: string; tpPint: string; tpVeic: string; espVeic: string; condVin: string; condVeic: string; cMod: string;
  cmt: string; distEixos: string; numeroSerie: string; tpRest: string;
};

export const VEICULO_VAZIO: DadosVeiculo = {
  condicao: "USADO", tipo: "AUTOMOVEL", marca: "", modelo: "", versao: "", anoFabricacao: "", anoModelo: "",
  placa: "", chassi: "", renavam: "", cor: "", corDenatran: "", combustivel: "16", km: "", cambio: "", portas: "", numeroMotor: "",
  potencia: "", cilindradas: "", lotacao: "", opcionais: [], observacoes: "", codigoFipe: "", valorFipe: "", dataEntrada: "",
  tpOp: "0", codigoCor: "", tpPint: "", tpVeic: "", espVeic: "", condVin: "N", condVeic: "1", cMod: "", cmt: "", distEixos: "", numeroSerie: "", tpRest: "0",
};

const so = (s: string) => s.replace(/[^0-9A-Za-z]/g, "").toUpperCase();

/** Placa no formato antigo (ABC1234) ou Mercosul (ABC1D23): só letras e números, maiúsculas. */
export const normalizarPlaca = (s: string) => so(s).slice(0, 7);
export const placaValida = (s: string) => /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(normalizarPlaca(s));
/** Placa para mostrar: ABC-1234 (antiga) ou ABC1D23 (Mercosul). */
export const placaFmt = (s: string | null | undefined) => {
  const p = normalizarPlaca(s ?? "");
  return /^[A-Z]{3}\d{4}$/.test(p) ? `${p.slice(0, 3)}-${p.slice(3)}` : p;
};

/** Chassi (VIN): 17 caracteres, sem I, O e Q. */
export const normalizarChassi = (s: string) => so(s);
export const chassiValido = (s: string) => /^[A-HJ-NPR-Z0-9]{17}$/.test(normalizarChassi(s));

/** RENAVAM: 11 dígitos com dígito verificador (os antigos de 9 dígitos ganham zeros à esquerda). */
export function renavamValido(s: string) {
  const d = s.replace(/\D/g, "").padStart(11, "0");
  if (!/^\d{11}$/.test(d) || /^0+$/.test(d)) return false;
  const pesos = [3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const soma = pesos.reduce((s, p, i) => s + p * Number(d[i]), 0);
  const dv = (soma * 10) % 11 % 10;
  return dv === Number(d[10]);
}

const nomeDe = <T extends readonly { valor: string; nome: string }[]>(lista: T, v: string | null | undefined) => lista.find((x) => x.valor === v)?.nome ?? "";
export const nomeCombustivel = (v: string | null | undefined) => nomeDe(COMBUSTIVEIS, v);
export const nomeCambio = (v: string | null | undefined) => nomeDe(CAMBIOS, v);
export const nomeCondicao = (v: string | null | undefined) => nomeDe(CONDICOES, v);
export const nomeTipo = (v: string | null | undefined) => nomeDe(TIPOS_VEICULO, v);

/** Nome do produto sugerido para o veículo: "Marca Modelo Versão 2020/2021 Prata - ABC1D23". */
export function nomeSugerido(v: Pick<DadosVeiculo, "marca" | "modelo" | "versao" | "anoFabricacao" | "anoModelo" | "cor" | "placa">) {
  const ano = v.anoFabricacao && v.anoModelo ? `${v.anoFabricacao}/${v.anoModelo}` : v.anoModelo || v.anoFabricacao;
  const base = [v.marca, v.modelo, v.versao, ano, v.cor].map((x) => (x ?? "").trim()).filter(Boolean).join(" ");
  const placa = placaFmt(v.placa);
  return placa ? `${base} - ${placa}` : base;
}
