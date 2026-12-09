/**
 * NBS (Nomenclatura Brasileira de Serviços) na NFS-e nacional e sugestão do código pelo serviço.
 *
 * A correlação oficial "código de tributação nacional (item da LC 116) → NBS → cIndOp → cClassTrib" é o Anexo VIII
 * da documentação da reforma tributária da NFS-e (gov.br/nfse, v1.02.00, vigente a partir de 07/12/2026). Aqui ficam
 * as linhas dos códigos que o grupo usa (manutenção, assistência técnica, instalação e suporte de TI). Para os demais
 * códigos a sugestão vem dos serviços já cadastrados com o mesmo código de tributação nacional.
 * Fonte das linhas: Anexo VIII v1.02.00 (conferido em 09/12/2026).
 */

export type LinhaNbs = { nbs: string; descricao: string; cIndOp: string[]; cClassTrib: string };

const MANUTENCAO: [string, string, string?][] = [
  ["120011000", "Manutenção e reparação de produtos metálicos, exceto máquinas e equipamentos"],
  ["120012000", "Manutenção e reparação de computadores, periféricos e máquinas de escritório"],
  ["120013110", "Manutenção e reparação de veículos rodoviários motorizados"],
  ["120013120", "Manutenção e reparação de veículos rodoviários não motorizados"],
  ["120013200", "Manutenção e reparação de veículos sobre trilhos"],
  ["120013300", "Manutenção e reparação de embarcações"],
  ["120013410", "Manutenção e reparação de aeronaves, exceto motores"],
  ["120013420", "Manutenção e reparação de motores e turbinas aeronáuticos"],
  ["120013430", "Manutenção e reparação de foguetes e equipamentos aeroespaciais"],
  ["120013500", "Manutenção e reparação de veículos militares", "200044"],
  ["120013900", "Manutenção e reparação de outros equipamentos de transporte"],
  ["120014000", "Manutenção e reparação de plataformas de petróleo e gás"],
  ["120015000", "Manutenção e reparação de máquinas e equipamentos de uso industrial"],
  ["120016000", "Manutenção e reparação de máquinas e equipamentos de uso comercial"],
  ["120017000", "Manutenção e reparação de equipamentos de telecomunicações"],
  ["120018100", "Manutenção e reparação de aparelhos eletroeletrônicos de uso doméstico"],
  ["120018200", "Manutenção e reparação de instrumentos médico-hospitalares, odontológicos, ópticos e de precisão"],
  ["120018300", "Manutenção e reparação de equipamentos militares", "200044"],
  ["120018900", "Manutenção e reparação de outras máquinas e equipamentos"],
  ["120021000", "Reparação de produtos de couro, calçados, malas e bolsas"],
  ["120022000", "Reparação de relógios e joias"],
  ["120023000", "Reparação de móveis"],
  ["120024000", "Reparação de roupas e outros produtos têxteis"],
  ["120029000", "Reparação de outros bens de consumo"],
];
const ESTAB_OU_LOCAL = ["050101", "050102"];
const manutencao = (extra: [string, string, string?][] = []): LinhaNbs[] =>
  [...extra, ...MANUTENCAO].map(([nbs, descricao, cClassTrib]) => ({ nbs, descricao, cIndOp: ESTAB_OU_LOCAL, cClassTrib: cClassTrib ?? "000001" }));

const INSTALACAO: [string, string][] = [
  ["101061200", "Instalação de alarmes contra incêndio"],
  ["101061300", "Instalação de alarmes antifurto (alarme, CFTV, controle de acesso)"],
  ["101061400", "Instalação de antenas residenciais"],
  ["101061900", "Instalação elétrica não classificada em outras subposições"],
  ["101063100", "Instalação de equipamentos de aquecimento"],
  ["101063200", "Instalação de equipamentos de ventilação e ar condicionado"],
  ["101064000", "Instalação de gás"],
  ["101066000", "Instalação de elevadores, esteiras e escadas rolantes"],
  ["101069000", "Instalação não classificada em outras subposições"],
  ["101076000", "Instalação de cercas e grades"],
  ["120031000", "Instalação de produtos metálicos, exceto máquinas e equipamentos"],
  ["120032190", "Instalação de máquinas e equipamentos industriais"],
  ["120032200", "Instalação de computadores, periféricos e máquinas de escritório"],
  ["120032300", "Instalação de equipamentos de comunicação, rádio e televisão"],
  ["120032400", "Instalação de equipamentos médico-hospitalares, ópticos e de precisão"],
  ["120032690", "Instalação de equipamentos de transporte"],
  ["120032900", "Instalação de outras máquinas e equipamentos"],
];

/** Anexo VIII: código de tributação nacional (6 dígitos) → NBS aceitas. */
export const TABELA_NBS: Record<string, LinhaNbs[]> = {
  "010701": [
    { nbs: "115013000", descricao: "Suporte técnico em tecnologia da informação (TI)", cIndOp: ["050101", "050102", "100301"], cClassTrib: "000001" },
    { nbs: "115021000", descricao: "Desenvolvimento e instalação de programas não personalizados", cIndOp: ["100301"], cClassTrib: "000001" },
    { nbs: "115022000", descricao: "Desenvolvimento, adaptação e instalação de programas personalizados", cIndOp: ["100301"], cClassTrib: "000001" },
    { nbs: "115080000", descricao: "Manutenção de aplicativos e programas", cIndOp: ["100301"], cClassTrib: "000001" },
  ],
  "140101": manutencao([["118032900", "Limpeza especializada não classificada em outras subposições"]]),
  "140201": manutencao(),
  "140601": INSTALACAO.map(([nbs, descricao]) => ({ nbs, descricao, cIndOp: ESTAB_OU_LOCAL, cClassTrib: "000001" })),
};

/** 120012000 → 1.2001.20.00 */
export const fmtNbs = (c: string | null | undefined) => {
  const d = (c ?? "").replace(/\D/g, "");
  return /^\d{9}$/.test(d) ? d.replace(/^(\d)(\d{4})(\d{2})(\d{2})$/, "$1.$2.$3.$4") : (c ?? "");
};
export const nbsValida = (c: string | null | undefined) => /^1\d{8}$/.test((c ?? "").replace(/\D/g, ""));

const palavras = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter((p) => p.length > 3);
// sinônimos do dia a dia → palavras das descrições oficiais
const SINONIMOS: Record<string, string[]> = {
  computador: ["computadores"], computadores: ["computadores"], notebook: ["computadores"], micro: ["computadores"], informatica: ["computadores"], impressora: ["computadores", "escritorio"],
  servidor: ["computadores"], rede: ["computadores"], cftv: ["antifurto"], camera: ["antifurto"], cameras: ["antifurto"], alarme: ["alarmes", "antifurto"], acesso: ["antifurto"],
  interfone: ["comunicacao"], telefonia: ["telecomunicacoes", "comunicacao"], antena: ["antenas"], cerca: ["cercas"], eletrica: ["eletrica"], suporte: ["suporte"], sistema: ["programas"], software: ["programas"],
};

export type SugestaoNbs = LinhaNbs & { pontos: number; usadaEm?: number };

/**
 * NBS sugeridas para um serviço: as do Anexo VIII para o código de tributação nacional, ordenadas pela semelhança com
 * o nome/descrição do serviço, mais as NBS já usadas em serviços com o mesmo código (`usadas`: nbs → quantos serviços).
 */
export function sugerirNbs(cTribNac: string | null | undefined, texto: string, usadas: Record<string, number> = {}): SugestaoNbs[] {
  const cod = (cTribNac ?? "").replace(/\D/g, "");
  const ps = new Set(palavras(texto).flatMap((p) => [p, ...(SINONIMOS[p] ?? [])]));
  const oficiais: SugestaoNbs[] = (TABELA_NBS[cod] ?? []).map((l) => {
    const desc = palavras(l.descricao);
    return { ...l, pontos: desc.filter((p) => ps.has(p)).length * 2 + (usadas[l.nbs] ?? 0), usadaEm: usadas[l.nbs] };
  });
  const extras: SugestaoNbs[] = Object.entries(usadas).filter(([n]) => nbsValida(n) && !oficiais.some((o) => o.nbs === n))
    .map(([nbs, q]) => ({ nbs, descricao: "Usada em outros serviços com o mesmo código", cIndOp: [], cClassTrib: "", pontos: q, usadaEm: q }));
  return [...oficiais, ...extras].sort((a, b) => b.pontos - a.pontos);
}

export type TributacaoIbsCbs = { cIndOp: string; cst: string; cClassTrib: string; origem: string };

/**
 * cIndOp, CST e cClassTrib do grupo IBSCBS da DPS. Ordem: o que está no cadastro do serviço; a linha do Anexo VIII
 * para o código + NBS; o padrão da empresa (Configurações › Empresas › NFS-e); por fim tributação integral (000/000001).
 * O CST são os 3 primeiros dígitos do cClassTrib (tabela de classificação tributária do IBS/CBS).
 * `local`: onde o serviço é feito. Para os códigos de bem móvel (cIndOp 0501xx), "estabelecimento" = 050101 e
 * "cliente" (visita técnica) = 050102.
 */
export function tributacaoIbsCbs(a: {
  cTribNac: string | null | undefined; nbs: string | null | undefined; servico?: { cIndOp?: string | null; cClassTrib?: string | null };
  padrao?: { cIndOp?: string | null; cClassTrib?: string | null }; local?: "estabelecimento" | "cliente";
}): TributacaoIbsCbs {
  const so = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");
  const seis = (v: string | null | undefined) => (/^\d{6}$/.test(so(v)) ? so(v) : "");
  const linha = (TABELA_NBS[so(a.cTribNac)] ?? []).find((l) => l.nbs === so(a.nbs));
  let cIndOp = seis(a.servico?.cIndOp), origem = "serviço";
  if (!cIndOp && linha?.cIndOp.length) {
    const op = linha.cIndOp;
    cIndOp = op.includes("050101") && op.includes("050102") ? (a.local === "cliente" ? "050102" : "050101") : op.includes("100301") ? "100301" : op[0];
    origem = "Anexo VIII";
  }
  if (!cIndOp) { cIndOp = seis(a.padrao?.cIndOp) || "100301"; origem = seis(a.padrao?.cIndOp) ? "empresa" : "padrão"; }
  const cClassTrib = seis(a.servico?.cClassTrib) || linha?.cClassTrib || seis(a.padrao?.cClassTrib) || "000001";
  return { cIndOp, cst: cClassTrib.slice(0, 3), cClassTrib, origem };
}
