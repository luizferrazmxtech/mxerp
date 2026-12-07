import fs from "node:fs";
import tls from "node:tls";
import path from "node:path";
import forge from "node-forge";

/**
 * Certificado A1 para a NFS-e da Central. Cópia enxuta de src/lib/fiscal/certificado.ts do MXERP: a Central é
 * construída só com a pasta central/ (não importa código de ../src).
 */
export type Certificado = {
  pfx: Buffer;
  senha: string;
  chavePrivadaPem: string;
  certificadoPem: string;
  /** titular + cadeia, em PEM: usado na conexão TLS */
  cadeiaPem: string;
  /** certificado em base64 sem cabeçalho, para o <X509Certificate> */
  certificadoB64: string;
  cnpj: string | null;
  validoAte: Date;
};

/** Usa a chave e os certificados já abertos (PEM): o OpenSSL 3 recusa .pfx antigos (RC2/3DES). */
export function opcoesTls(cert: Pick<Certificado, "chavePrivadaPem" | "cadeiaPem">) {
  return { key: cert.chavePrivadaPem, cert: cert.cadeiaPem };
}

/** Confere se o certificado serve para abrir a conexão segura (antes de gastar um número de DPS). */
export function conferirTls(cert: Pick<Certificado, "chavePrivadaPem" | "cadeiaPem">) {
  try {
    tls.createSecureContext(opcoesTls(cert));
  } catch (e) {
    throw new Error(`O certificado não pode ser usado na conexão com a NFS-e Nacional: ${(e as Error).message}`);
  }
}

let cacheCa: string[] | null = null;
/** Autoridades do Node + cadeia ICP-Brasil (ca-icp-brasil/icp-brasil.pem), que a NFS-e Nacional usa. */
export function autoridadesSefaz(): string[] {
  if (cacheCa) return cacheCa;
  const extras = [path.join(process.cwd(), "ca-icp-brasil", "icp-brasil.pem"), process.env.SEFAZ_CA_FILE]
    .filter((f): f is string => !!f && fs.existsSync(f))
    .map((f) => fs.readFileSync(f, "utf8"));
  cacheCa = [...tls.rootCertificates, ...extras];
  return cacheCa;
}

/** Erro antes de qualquer dado chegar à NFS-e Nacional: a DPS com certeza não foi enviada. */
export class NaoEnviadoError extends Error {}

/** Lê um certificado A1 (.pfx/.p12). */
export function lerCertificado(pfx: Buffer, senha: string): Certificado {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(pfx.toString("binary")), false, senha);
  } catch {
    throw new Error("Não foi possível abrir o certificado: confira o arquivo .pfx e a senha");
  }
  const keyBag =
    p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0] ??
    p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]?.[0];
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
  if (!keyBag?.key || !certBags.length) throw new Error("Certificado sem chave privada ou sem certificado");
  const certs = certBags.map((b) => b.cert!).filter(Boolean);
  const titular = certs.find((c) => !certs.some((o) => o !== c && o.issuer.hash === c.subject.hash)) ?? certs[0];
  const certificadoPem = forge.pki.certificateToPem(titular);
  const cnpjAttr = titular.subject.attributes.find((a) => typeof a.value === "string" && /:\d{14}$/.test(a.value as string));
  return {
    pfx,
    senha,
    chavePrivadaPem: forge.pki.privateKeyToPem(keyBag.key),
    certificadoPem,
    cadeiaPem: [titular, ...certs.filter((c) => c !== titular)].map((c) => forge.pki.certificateToPem(c)).join(""),
    certificadoB64: certificadoPem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, ""),
    cnpj: cnpjAttr ? String(cnpjAttr.value).slice(-14) : null,
    validoAte: titular.validity.notAfter,
  };
}
