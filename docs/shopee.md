# Shopee no MXERP

Pedido pago na Shopee vira venda no MXERP (baixa o estoque e lança a conta a receber com vencimento previsto para o
repasse). Quando a Shopee repassa o dinheiro, a conta é baixada sozinha na conta "Shopee" e a diferença para o repasse
(comissão, taxa fixa, cupom da loja) é lançada como despesa paga em "Tarifas de marketplace".

Também há: análise dos anúncios (ganhando/perdendo, margem, sugestão de preço), envio de estoque, publicação de produto
(um ou em lote), calculadora de preço, avaliações, chat, devoluções e promoções. Nada que muda preço, entra em promoção
ou devolve venda acontece sem alguém confirmar na tela. Nota fiscal e etiqueta continuam manuais na Central do Vendedor.

## 1. Criar o app na Shopee Open Platform (uma vez)

1. Entre em https://open.shopee.com com a conta da loja e cadastre-se como desenvolvedor (**Seller / ERP próprio**).
   A Shopee pode levar alguns dias para aprovar o cadastro.
2. Em **App Management › Create App**, escolha o tipo **ERP System** (ou "Seller In House System"), dê um nome (ex.: MXERP) e envie.
3. Quando o app ficar **Live**, copie o **Live Partner ID** e a **Live Partner Key** (a de teste só funciona no sandbox).
4. Em **Redirect URL Domain**, cadastre `https://erp.mxtech.inf.br`.
5. **Push** (opcional, recomendado): em **Push Mechanism**, cole a URL que aparece em Vendas › Marketplaces › Shopee e
   marque *Order status update*, *Buyer cancel order*, chat e devoluções.
6. **Chat**: a API de mensagens (Seller Chat) precisa ser liberada pela Shopee para o app. Sem isso, a aba Mensagens só
   mostra o link para a Central do Vendedor; o resto funciona normalmente.

## 2. Configurar no MXERP

Vendas › Marketplaces › Shopee (só o administrador, na empresa que vende na Shopee):

1. Cole Partner ID, Partner Key e a URL de redirecionamento (`https://erp.mxtech.inf.br/api/shopee/callback`).
2. **Pedidos a partir de**: a data em que o MXERP passa a cuidar dos pedidos. Os anteriores ficam de fora.
3. Confira os custos (imposto, embalagem, margem mínima) e a tabela de comissão. A tabela padrão é a de vendedor CNPJ em
   2026; confira na Central do Vendedor e ajuste se mudar. Vendedor CPF com mais de 450 pedidos em 90 dias: informe a
   taxa extra por item.
4. Salve e clique em **Conectar com a Shopee**. Entre na conta e autorize **a loja** (não a conta principal).
   Se a página final não for o ERP, copie o endereço inteiro (tem `?code=…&shop_id=…`) e cole em "Concluir conexão" (vale 10 minutos).
5. Clique em **Sincronizar agora** e depois em Anúncios › **Importar anúncios**.

## 3. No dia a dia

- O agendador busca pedidos e repasses de hora em hora. Com o push, o pedido entra na hora.
- **Produtos**: o item do pedido é ligado ao produto pelo SKU (da variação ou do anúncio) = código, código de barras ou
  código da variação. O que não casar aparece em Anúncios da Shopee: informe o código e os pedidos parados viram venda.
- **Cancelamento** antes do repasse cancela a venda (devolve estoque, apaga a conta a receber). Depois do repasse, o
  pedido mostra um aviso para fazer a devolução.
- **Devoluções**: aparecem em Atendimento › Devoluções com a prévia do que muda; só cancelam/devolvem a venda depois de
  confirmar. Aceitar a devolução na Shopee também pede confirmação.
- **Promoções**: escolha o anúncio e o preço; o MXERP mostra a margem nesse preço e só cria o desconto depois do OK.
- **Avisos no WhatsApp**: pedido novo de atendimento, devolução e o resumo diário, para os números da configuração.
- **Nota fiscal e etiqueta**: emitir à mão. Pedido "Aguardando nota fiscal" na Shopee precisa da NF-e informada na Central do Vendedor.

Tudo foi testado com uma Shopee simulada. Na primeira conexão real, confira um repasse com o extrato da carteira da Shopee.
