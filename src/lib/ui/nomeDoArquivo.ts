/** Nome do arquivo que o servidor mandou no cabeçalho (Content-Disposition), ou o fim do endereço. */
export function nomeDoArquivo(cabecalho: string | null, url: string) {
  const estrela = cabecalho?.match(/filename\*=(?:UTF-8'')?([^;]+)/i)?.[1];
  if (estrela) { try { return decodeURIComponent(estrela.trim().replace(/^"|"$/g, "")); } catch { /* segue para o nome simples */ } }
  const simples = cabecalho?.match(/filename="?([^";]+)"?/i)?.[1];
  return simples?.trim() || new URL(url, "http://x").pathname.split("/").filter(Boolean).pop() || "arquivo";
}
