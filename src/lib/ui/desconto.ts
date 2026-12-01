/**
 * Desconto de um item (produto ou serviço) para mostrar na impressão.
 * O subtotal já vem com o desconto; itens importados do Gestão Click podem ter o desconto só
 * embutido no subtotal (campo desconto = 0), então vale o maior entre o campo e qtd × unit − subtotal.
 */
export function descontoItem(i: { quantidade: unknown; valorUnit: unknown; desconto?: unknown; subtotal: unknown }): number {
  const embutido = Number(i.quantidade ?? 0) * Number(i.valorUnit ?? 0) - Number(i.subtotal ?? 0);
  const d = Math.max(Number(i.desconto ?? 0), embutido, 0);
  return Math.round(d * 100) / 100;
}

export const somaDescontos = (itens: Parameters<typeof descontoItem>[0][]) => Math.round(itens.reduce((t, i) => t + descontoItem(i), 0) * 100) / 100;
