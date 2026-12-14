# TikTok Shop no MXERP

Funciona igual à Shopee: pedido pago no TikTok Shop vira venda no MXERP (baixa o estoque e lança a conta a receber com
vencimento previsto para o repasse). Quando o TikTok repassa, a conta é baixada sozinha na conta "TikTok Shop" e a
diferença para o valor da venda (comissão, taxa de envio, afiliados, ajustes) é lançada como despesa paga em
"Tarifas de marketplace", com o detalhe do extrato.

Também há: anúncios (importar, ligar ao produto, análise de margem, envio de estoque, mudar preço/pausar com
confirmação), publicação de produto (um ou em lote), calculadora de preço, chat com o comprador, devoluções e
cancelamentos (com prévia e confirmação) e promoções de preço fixo (com a margem simulada antes de criar). Nota fiscal e
etiqueta continuam manuais no Seller Center.

O TikTok Shop é o primeiro marketplace do "motor" (`src/lib/marketplaces/motor`): Amazon, Magalu e Shein vão usar as
mesmas telas e regras, mudando só o adaptador da API (`src/lib/marketplaces/tiktok/tiktok.ts`).

## O que a API do TikTok não deixa fazer

- **Avaliações**: não há API para ler ou responder. Responda pelo Seller Center.
- **Visitas dos anúncios**: não vêm pela API, então a análise mostra vendas e margem, sem conversão.
- **Chat**: precisa da permissão *Customer Service* no app. Sem ela, a aba Chat mostra o link para o Seller Center.
- **Afiliados e lives**: o MXERP não gerencia; a comissão de afiliado aparece descontada no repasse.

## 1. Criar o app no TikTok Shop Partner Center (uma vez)

1. Entre em https://partner.tiktokshop.com com o e-mail da empresa e cadastre-se como **desenvolvedor** (região
   **Brasil**, tipo "seller in-house"/app próprio). O TikTok pode pedir os dados da empresa e levar alguns dias para aprovar.
2. Em **App & Service › Create app**, escolha **Custom app** (app para a própria loja), dê um nome (ex.: MXERP) e envie.
3. Na página do app, copie **App Key**, **App Secret** e o **Service ID** (ou o link de autorização inteiro).
4. Em **Redirect URL**, cadastre `https://erp.mxtech.inf.br/api/marketplaces/tiktok/callback`.
5. Em **API scopes / Permissions**, peça: Shop Authorized Information, Order Information, Product Basic,
   Finance Information, Return and Refund, Logistics Basic, Promotion e Customer Service.
6. **Webhooks** (recomendado): cole a URL que aparece em Vendas › Marketplaces › TikTok Shop e marque
   *Order status change*, *Cancellation status change*, *Return status change* e as de mensagem do chat.

## 2. Configurar no MXERP

Vendas › Marketplaces › TikTok Shop (só o administrador, na empresa que vende no TikTok):

1. Cole App Key, App Secret, Service ID e a URL de redirecionamento acima.
2. **Pedidos a partir de**: a data em que o MXERP passa a cuidar dos pedidos. Os anteriores ficam de fora.
3. Confira os custos (imposto, embalagem, margem mínima) e a tabela de comissão. A padrão é a de julho/2026:
   até R$ 50, 10% + R$ 4 por item; acima, 6% + R$ 6, mais 6% do Programa de Taxa de Envio (já somados: 16% e 12%).
   Se a sua loja tiver outra taxa, ajuste.
4. Salve e clique em **Conectar com o TikTok Shop**. Entre com a conta da loja do Brasil e autorize.
   Se a página final não for o ERP, copie o endereço inteiro (tem `?code=…`) e cole em "Concluir conexão".
5. Clique em **Sincronizar agora** e depois em Anúncios › **Importar anúncios**.

## 3. No dia a dia

- O agendador (`/api/marketplaces/sincronizar`) busca pedidos e repasses de hora em hora, manda o estoque (se ligado),
  atualiza o atendimento e, uma vez por dia, analisa os anúncios e manda o resumo no WhatsApp. Com o webhook, o pedido entra na hora.
- **Produtos**: o item do pedido é ligado ao produto pelo SKU do vendedor = código, código de barras ou código da
  variação. O que não casar aparece em Anúncios › Sem produto: informe o código e os pedidos parados viram venda.
- **Cancelamento** antes do repasse cancela a venda (devolve estoque, apaga a conta a receber).
- **Devoluções e cancelamentos pedidos pelo comprador**: aparecem em Atendimento com a prévia do que muda; aceitar no
  TikTok e devolver/cancelar a venda no MXERP pedem confirmação.
- **Promoções**: escolha o anúncio e o preço; o MXERP mostra a margem nesse preço e só cria a promoção depois do OK.

Tudo foi testado com um TikTok Shop simulado (`tests/tiktok.test.ts`). Na primeira conexão real, confira um repasse
com o extrato financeiro do Seller Center.
