import type { IntegracaoMarketplace } from "@prisma/client";
import type { RespostaHttp, TransporteHttp } from "../mercadolivre";
import type { CanalMotor } from "./canais";

/**
 * O que cada marketplace do motor precisa saber fazer. O motor (motor.ts, anuncios.ts, atendimento.ts, extras.ts)
 * cuida de todo o resto: venda, financeiro, estoque, vínculos, análise, avisos e as telas.
 * Tudo que vem da API chega aqui já "traduzido" para os tipos abaixo.
 */

export type DepsMotor = { transporte?: TransporteHttp; agora?: Date };

export class MarketplaceError extends Error {}

/** Tokens devolvidos pelo marketplace (expiraEm = quando o access token deixa de valer). */
export type Tokens = { access: string; refresh?: string | null; expiraEm: Date; refreshExpiraEm?: Date | null };

/** Conexão pronta para chamar a API: integração (com os tokens decifrados) + transporte. */
export type Conexao = {
  r: IntegracaoMarketplace; transporte: TransporteHttp; token: () => Promise<string>; renovar: () => Promise<void>;
  extras: Record<string, string>;
};

export type ItemNorm = {
  anuncioId: string; variacaoId: string; titulo: string; variacao?: string | null; sku: string | null; quantidade: number; precoUnit: number;
};

/** Situação do pedido traduzida: PAGO = já pode virar venda. */
export type PedidoNorm = {
  externoId: string; situacao: "AGUARDANDO_PAGAMENTO" | "PAGO" | "CANCELADO"; situacaoExterna: string; criadoEm: Date; pagoEm: Date | null;
  comprador: { id: string | null; apelido: string | null; nome: string | null; documento: string | null };
  itens: ItemNorm[]; totalPago: number | null; recado: string | null; motivoCancelamento: string | null;
  /** frase para o histórico da venda quando a situação muda ("enviado", "entregue"…) */
  marcaHistorico?: string | null;
  dados: unknown;
};

export type RepasseNorm = { externoId: string; liquido: number; liberadoEm: Date; detalhe: { rotulo: string; valor: number }[] };

export type AnuncioNorm = {
  anuncioId: string; variacaoId: string; titulo: string; sku: string | null; status: string | null; preco: number; estoque: number | null;
  categoriaId?: string | null; imagem?: string | null; permalink?: string | null; vendidosTotal?: number | null; visitasTotal?: number | null;
};

export type VisitaNorm = { anuncioId: string; variacaoId: string; dia: string; visitas: number };

export type ConversaNorm = { compradorId: string; naoLidas: number; conversaId: string };

export type DevolucaoNorm = {
  externoId: string; pedidoExterno: string | null; tipo: string; situacao: string; aberta: boolean; reembolsada: boolean; motivo: string | null; detalhe: string | null;
  valor: number | null; abertaEm: Date; atualizadaEm: Date; dados: unknown;
};

export type AvaliacaoNorm = { externoId: string; anuncioId: string; texto: string; nota: number | null; data: Date; comprador: string | null; pedido: string | null; resposta: string | null };

export type PromocaoNorm = { promocaoId: string; nome: string | null; tipo: string; inicio: Date | null; fim: Date | null; noAr: boolean; anuncioId: string; precoOriginal: number | null; precoPromo: number | null };

export type CategoriaNorm = { id: string; nome: string };
export type AtributoNorm = { id: string; nome: string; obrigatorio: boolean; valores: { id: string; nome: string }[] };

export type ProdutoPublicar = {
  id: string; codigo: string; nome: string; descricao: string; gtin: string | null; ncm: string | null; cest: string | null; origem: number; marca: string;
  pesoKg: number; medidas: { altura: number; largura: number; comprimento: number } | null; fotos: { id: string; nome: string; tipo: string; dados: Uint8Array }[];
};
export type DadosPublicar = { titulo: string; categoriaId: string; preco: number; quantidade: number; descricao: string; atributos: Record<string, string> };

export type AdaptadorMarketplace = {
  canal: CanalMotor;
  /** endereço para a pessoa autorizar o app (state = proteção contra link antigo) */
  linkAutorizacao(r: IntegracaoMarketplace, state: string): string;
  /** tira o código do endereço final colado (ou da volta direta para o ERP) */
  lerRetorno(colado: string): { code: string; state: string | null; contaId?: string | null };
  trocarCodigo(r: IntegracaoMarketplace, code: string, transporte: TransporteHttp): Promise<Tokens>;
  renovarToken(r: IntegracaoMarketplace, refresh: string, transporte: TransporteHttp): Promise<Tokens>;
  /** depois de ter o token: qual loja foi autorizada (e dados extras dela, como o "cipher" do TikTok) */
  loja(c: Conexao, contaId?: string | null): Promise<{ contaId: string; contaNome: string; extras?: Record<string, string> }>;

  pedidosAlterados(c: Conexao, de: Date, ate: Date): Promise<PedidoNorm[]>;
  pedidos(c: Conexao, ids: string[]): Promise<PedidoNorm[]>;
  /** repasses liberados no período (ou nada, se a API não dá: aí só a previsão) */
  repasses?(c: Conexao, de: Date, ate: Date): Promise<RepasseNorm[]>;

  anuncios(c: Conexao): Promise<AnuncioNorm[]>;
  alterarPreco(c: Conexao, a: { anuncioId: string; variacaoId: string }, preco: number): Promise<void>;
  /** `preco` = preço salvo do anúncio (a Amazon precisa dele para reativar a oferta); `variacaoId` = o que a Shein pausa (SKC) */
  pausar(c: Conexao, anuncioId: string, pausar: boolean, preco?: number, variacaoId?: string): Promise<void>;
  enviarEstoque(c: Conexao, a: { anuncioId: string; variacaoId: string }, qtd: number): Promise<void>;

  /** visitas por dia de cada anúncio (dia = AAAA-MM-DD), para a análise ganhando/perdendo */
  visitas?(c: Conexao, de: Date, ate: Date): Promise<VisitaNorm[]>;

  categorias?(c: Conexao, titulo: string): Promise<CategoriaNorm[]>;
  atributos?(c: Conexao, categoriaId: string): Promise<AtributoNorm[]>;
  publicar?(c: Conexao, d: DadosPublicar, p: ProdutoPublicar, atributos: AtributoNorm[]): Promise<{ anuncioId: string; status?: string }>;

  conversas?(c: Conexao): Promise<ConversaNorm[] | { semPermissao: string }>;
  enviarMensagem?(c: Conexao, compradorId: string, texto: string): Promise<void>;
  avaliacoes?(c: Conexao): Promise<AvaliacaoNorm[]>;
  responderAvaliacao?(c: Conexao, externoId: string, texto: string): Promise<void>;
  devolucoes?(c: Conexao, de: Date, ate: Date): Promise<DevolucaoNorm[]>;
  aceitarDevolucao?(c: Conexao, d: { externoId: string; tipo: string; dados: unknown }): Promise<void>;

  promocoes?(c: Conexao): Promise<PromocaoNorm[]>;
  criarPromocao?(c: Conexao, d: { anuncioId: string; variacoes: string[]; preco: number; inicio: Date; fim: Date; nome: string; limite: number }): Promise<{ promocaoId: string }>;
  sairPromocao?(c: Conexao, promocaoId: string, anuncioId: string): Promise<void>;

  /**
   * Aviso (webhook) do marketplace: confere a assinatura e diz o que mudou. `null` = assinatura inválida (404).
   */
  notificacao(r: IntegracaoMarketplace, cabecalhos: Headers, corpoCru: string): { pedido?: string; atendimento?: boolean; outraLoja?: boolean; tipo?: string } | null;
};

/**
 * Cabeçalho pedido ao transporte para devolver o corpo em base64 (arquivo binário, ex.: relatório compactado).
 * O transporte tira o cabeçalho antes de mandar.
 */
export const BINARIO = "x-mxerp-binario";

/** Lê JSON sem quebrar. */
export function json<T>(r: RespostaHttp): T | null {
  try { return JSON.parse(r.corpo) as T; } catch { return null; }
}
