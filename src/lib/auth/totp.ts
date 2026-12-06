import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Códigos de 6 dígitos que mudam a cada 30 segundos (TOTP, RFC 6238), os mesmos do Google Authenticator,
 * Microsoft Authenticator, Authy etc. Sem biblioteca: HMAC-SHA1 do número do intervalo.
 */
const PASSO_S = 30;
const ALFABETO = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32(buf: Buffer) {
  let bits = 0, valor = 0, saida = "";
  for (const b of buf) {
    valor = (valor << 8) | b;
    bits += 8;
    while (bits >= 5) { saida += ALFABETO[(valor >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) saida += ALFABETO[(valor << (5 - bits)) & 31];
  return saida;
}

export function deBase32(texto: string) {
  const limpo = texto.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, valor = 0;
  const bytes: number[] = [];
  for (const c of limpo) {
    valor = (valor << 5) | ALFABETO.indexOf(c);
    bits += 5;
    if (bits >= 8) { bytes.push((valor >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(bytes);
}

/** Segredo novo (160 bits, em base32, como os aplicativos esperam). */
export const gerarSegredo = () => base32(randomBytes(20));

export const passoAtual = (agora = Date.now()) => Math.floor(agora / 1000 / PASSO_S);

export function codigoDoPasso(segredo: string, passo: number) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(passo));
  const h = createHmac("sha1", deBase32(segredo)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, "0");
}

/**
 * Confere o código aceitando o intervalo anterior e o seguinte (relógio do celular um pouco adiantado ou atrasado).
 * Devolve o passo aceito, ou null. Código de um passo já usado (ultimoPasso) não vale de novo.
 */
export function conferirCodigo(segredo: string, codigo: string, ultimoPasso?: number | null, agora = Date.now()) {
  const c = codigo.replace(/\D/g, "");
  if (c.length !== 6) return null;
  const atual = passoAtual(agora);
  for (const p of [atual, atual - 1, atual + 1]) {
    if (ultimoPasso != null && p <= ultimoPasso) continue;
    if (timingSafeEqual(Buffer.from(codigoDoPasso(segredo, p)), Buffer.from(c))) return p;
  }
  return null;
}

/** Endereço que o QR code leva para o aplicativo (emissor e conta aparecem no aplicativo). */
export function enderecoOtpauth(segredo: string, conta: string, emissor = "MXTECH ERP") {
  const rotulo = encodeURIComponent(`${emissor}:${conta}`);
  return `otpauth://totp/${rotulo}?secret=${segredo}&issuer=${encodeURIComponent(emissor)}&algorithm=SHA1&digits=6&period=${PASSO_S}`;
}

/** Códigos de recuperação (para quando o celular some): 8 de uso único, guardados só como sha256. */
export function gerarCodigosRecuperacao(qtd = 8) {
  const codigos = Array.from({ length: qtd }, () => {
    const h = randomBytes(5).toString("hex");
    return `${h.slice(0, 5)}-${h.slice(5)}`;
  });
  return { codigos, hashes: codigos.map(hashRecuperacao) };
}
export const hashRecuperacao = (c: string) => createHash("sha256").update(c.toLowerCase().replace(/[^0-9a-f]/g, "")).digest("hex");
export const pareceRecuperacao = (c: string) => /^[0-9a-f]{5}-?[0-9a-f]{5}$/i.test(c.trim());
