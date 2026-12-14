# Shein no MXERP

Usa o mesmo motor do TikTok Shop, da Amazon e da Magalu (`src/lib/marketplaces/motor`), com o adaptador
`src/lib/marketplaces/shein/shein.ts` (SHEIN Open Platform, https://open.sheincorp.com, loja de autogestão no Brasil).

- **Pedido** vira venda no MXERP (a Shein só repassa pedido já pago): baixa o estoque e lança a conta a receber com
  vencimento previsto para o repasse (padrão 30 dias, ajustável). Pedido reembolsado ou recusado na entrega antes do
  repasse cancela a venda. A Shein manda uma linha por unidade: o MXERP junta por SKU.
- **Comprador**: a Shein não informa nome nem CPF; todas as vendas vão para o cliente "Comprador Shein".
- **Repasse**: quando todas as contas de conferência do pedido (Finanças › conferência) ficam pagas, a conta é baixada
  na conta "Shein", na data do pagamento, e a diferença (comissão, taxa de serviço, cupons) vira despesa paga em
  "Tarifas de marketplace".
- **Anúncios** (um por SKU da Shein): importar, ligar ao produto pelo SKU do vendedor, análise de margem, mudar preço,
  enviar estoque (estoque virtual do armazém do vendedor) e pausar/ativar a SKC, tudo com confirmação. A Shein exige 20
  minutos entre duas mudanças de vitrine da mesma SKC, e mudança de preço pode passar por análise.
- **Publicar produto novo** (Marketplaces › Shein › Publicar): o MXERP procura a categoria pelas palavras do título na
  árvore de categorias da sua loja, mostra a variação principal (ex.: cor, obrigatória) e os campos da categoria e
  cria o produto com título, descrição, marca (se a marca do campo extra "Marca" estiver cadastrada na loja), EAN,
  peso, medidas, fotos, preço e estoque. As fotos vão por um link protegido do ERP: a Shein baixa e converte. Foto
  precisa ser quadrada (1:1, de 900 a 2200 px) ou 1340×1785 px, JPG/PNG, até 3 MB. O produto passa pela análise da
  Shein antes de aparecer. O lote não publica na Shein sozinho, porque a categoria precisa ser escolhida.
- **Devoluções**: os pedidos de pós-venda (devolução com reembolso, só reembolso, reenvio) aparecem em Atendimento.
  Quando a Shein aceita o reembolso, a tela propõe cancelar a venda (antes do repasse) ou lançar a devolução e o
  estorno, só com confirmação.

## O que fica de fora

- Chat com o comprador e avaliações: a API da Shein não tem.
- Avisos na hora (webhook): a Shein manda os avisos cifrados e a parte pública da documentação não explica como abrir.
  O MXERP busca pedidos e repasses de hora em hora.
- Promoções: a Shein trabalha com inscrição nas campanhas dela; a API tem, mas ainda não está no MXERP.
- Visitas dos anúncios: a API não informa.
- Aprovar ou recusar pós-venda e o envio (etiqueta, nota): no Seller Hub. NF-e e etiqueta continuam manuais.

## 1. Criar o app (uma vez)

1. Entre em https://open.sheincorp.com com a conta de desenvolvedor (se não tiver, cadastre como desenvolvedor
   próprio da loja, com o CNPJ).
2. Crie um aplicativo do tipo **autogestão (self-operated / ERP)** para o Brasil, com as permissões de pedidos,
   produtos, preço, estoque, finanças e pós-venda.
3. Em endereço de volta (redirect), cadastre `https://erp.mxtech.inf.br/api/marketplaces/shein/callback`.
4. Envie o app para análise da Shein. Depois de aprovado, copie o **App ID** e o **App Secret Key**.

## 2. Conectar no MXERP

1. Marketplaces › **Shein** › Configuração: cole o App ID e o App Secret Key, confira a URL de redirecionamento,
   escolha a empresa, a conta "Shein" e a data "importar pedidos a partir de". Salve.
2. Clique em **Autorizar na Shein**: entre com a conta do Seller Hub e autorize. A página volta sozinha para o MXERP
   com a loja conectada (o código vale 10 minutos).
3. Ajuste a comissão (faixas) e os dias até o repasse.
4. Em **Anúncios**, clique em Importar e ligue os anúncios que não casaram pelo SKU do vendedor.

## Detalhes técnicos

- Assinatura: `x-lt-signature = aleatório(5) + base64(hex(HMAC-SHA256(secretKey + aleatório, "openKeyId&timestamp&caminho")))`.
- O `secretKey` do get-by-token vem cifrado: AES-128-CBC, chave = App Secret, IV `space-station-de`.
- Datas das consultas no horário de Pequim (UTC+8), janelas de 48 horas para pedidos e pós-venda.
