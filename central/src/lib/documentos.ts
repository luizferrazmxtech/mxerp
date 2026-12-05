/** CPF/CNPJ, CEP e telefone: validação e máscaras (sem acesso ao banco: vai para o navegador também). */

export const digitos = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

/** CPF com 11 dígitos e dígitos verificadores corretos. */
export function cpfValido(valor: string) {
  const d = digitos(valor);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const n of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i);
    if (((soma * 10) % 11) % 10 !== Number(d[n])) return false;
  }
  return true;
}

/** CNPJ com 14 dígitos e dígitos verificadores corretos. */
export function cnpjValido(valor: string) {
  const d = digitos(valor);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  for (const n of [12, 13]) {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(d[i]) * ((n - 1 - i) % 8 + 2);
    const resto = soma % 11;
    if ((resto < 2 ? 0 : 11 - resto) !== Number(d[n])) return false;
  }
  return true;
}

/** Mensagem de erro do CPF/CNPJ, ou null se estiver certo. */
export function erroDocumento(valor: string) {
  const d = digitos(valor);
  if (d.length === 11) return cpfValido(d) ? null : "CPF inválido: os dígitos verificadores não conferem";
  if (d.length === 14) return cnpjValido(d) ? null : "CNPJ inválido: os dígitos verificadores não conferem";
  return "Informe um CPF (11 dígitos) ou CNPJ (14 dígitos)";
}

/** 000.000.000-00 ou 00.000.000/0000-00 conforme a quantidade de dígitos digitados. */
export function mascaraDocumento(valor: string) {
  const d = digitos(valor).slice(0, 14);
  if (d.length <= 11) return d.replace(/^(\d{3})(\d)/, "$1.$2").replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3").replace(/\.(\d{3})(\d{1,2})$/, ".$1-$2");
  return d.replace(/^(\d{2})(\d)/, "$1.$2").replace(/^(\d{2})\.(\d{3})(\d)/, "$1.$2.$3").replace(/\.(\d{3})(\d)/, ".$1/$2").replace(/(\d{4})(\d{1,2})$/, "$1-$2");
}

export function mascaraCep(valor: string) {
  const d = digitos(valor).slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

export function mascaraTelefone(valor: string) {
  const d = digitos(valor).slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

/** "Poli Modas Ltda." → "polimodas": nome interno (banco e sistema), só letras minúsculas e números, começando com letra. */
export function sugerirSlug(nome: string) {
  const base = nome.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/\b(ltda|me|epp|eireli|s\/?a|sa|mei|cia|comercio|servicos|de|da|do|das|dos|e)\b\.?/g, " ")
    .replace(/[^a-z0-9]/g, "")
    .replace(/^[0-9]+/, "");
  return base.slice(0, 30);
}
