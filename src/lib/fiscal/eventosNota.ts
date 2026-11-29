/** Nome do evento da nota pelo código (NF-e/NFC-e e NFS-e nacional), para as telas não mostrarem só o número. */
const NOMES: Record<string, string> = {
  "110110": "Carta de correção",
  "110111": "Cancelamento",
  "110112": "Cancelamento por substituição",
  "101101": "Cancelamento de NFS-e",
  "101103": "Solicitação de análise fiscal para cancelamento",
  "105102": "Cancelamento de NFS-e por substituição",
  "105104": "Cancelamento deferido por análise fiscal",
  "105105": "Cancelamento indeferido por análise fiscal",
  "202201": "Confirmação do prestador",
  "203202": "Confirmação do tomador",
  "204203": "Confirmação do intermediário",
  "205204": "Confirmação tácita",
  "202205": "Rejeição do prestador",
  "203206": "Rejeição do tomador",
  "204207": "Rejeição do intermediário",
  "205208": "Anulação da rejeição",
  "305101": "Cancelamento de NFS-e por ofício",
  "305102": "Bloqueio de NFS-e por ofício",
  "305103": "Desbloqueio de NFS-e por ofício",
};

export function nomeEvento(tipo: string, sequencia = 1) {
  const nome = NOMES[tipo] ?? `Evento ${tipo}`;
  return tipo === "110110" ? `${nome} ${sequencia}` : nome;
}

const MOTIVO_NFSE: Record<string, string> = { "1": "Erro na emissão", "2": "Serviço não prestado", "9": "Outros" };

/** Motivo gravado no XML do evento (NFS-e: cMotivo + xMotivo; NF-e: xJust/xCorrecao), para eventos antigos sem texto. */
export function motivoDoXml(xml: string | null): string | null {
  if (!xml) return null;
  const tag = (n: string) => xml.match(new RegExp(`<(?:\\w+:)?${n}>([^<]*)</(?:\\w+:)?${n}>`))?.[1]?.trim() || null;
  const c = tag("cMotivo");
  // xMotivo só no evento da NFS-e (junto do cMotivo): no da NF-e é a resposta da SEFAZ ("Evento registrado...")
  const x = tag("xJust") ?? tag("xCorrecao") ?? (c ? tag("xMotivo") : null);
  const cod = c ? MOTIVO_NFSE[c] : null;
  return [cod, x].filter(Boolean).join(": ") || null;
}
