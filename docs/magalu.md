# Magalu no MXERP

Usa o mesmo motor do TikTok Shop e da Amazon (`src/lib/marketplaces/motor`), com o adaptador
`src/lib/marketplaces/magalu/magalu.ts` (Open API do Magalu Marketplace, https://developers.magalu.com).

- **Pedido aprovado** vira venda no MXERP: baixa o estoque e lança a conta a receber com vencimento previsto para o
  repasse (padrão 30 dias, ajustável). Pedido Novo espera o pagamento; Cancelado antes do repasse cancela a venda.
- **Repasse**: quando todas as transações do pedido na Análise Financeira ficam pagas ao vendedor (`concluded`), a
  conta é baixada na conta "Magalu", na data da última transação, e a diferença (comissão, tarifa por item, frete,
  promoções) vira despesa paga em "Tarifas de marketplace".
- **Anúncios** (pelo SKU do portfólio): importar, ligar ao produto, análise de margem, mudar preço, enviar estoque e
  pausar/ativar, tudo com confirmação. Estoque de SKU do Fulfillment Magalu não é enviado daqui.
- **Publicar produto novo** (Marketplaces › Magalu › Publicar): o MXERP procura a categoria pelas palavras do título
  (ou pelo nome que você digitar), mostra os campos da categoria (variação e ficha técnica, obrigatórios com *) e cria
  o SKU com título, descrição, marca (campo extra "Marca" do produto), EAN, NCM, peso, medidas e fotos, já com preço
  e estoque. As fotos vão por um link protegido do ERP (`/api/marketplaces/foto/…`, assinado): por isso a URL de
  redirecionamento precisa ser o endereço https do ERP. O anúncio passa pela análise do Magalu antes de aparecer.
  O lote não publica no Magalu sozinho, porque a categoria precisa ser escolhida.
- **Promoções**: "Preço Promocional" de autosserviço por SKU, com data de início e fim e a margem simulada antes de criar.
- **Perguntas dos anúncios** (Atendimento › Perguntas): entram de hora em hora (ou na hora, pelo aviso), com aviso no
  WhatsApp, e são respondidas daqui. A resposta passa pela moderação da Magalu.
- **Chat**: na Magalu a conversa acontece dentro de um atendimento (SAC) aberto pelo comprador. O pedido aparece com
  mensagem não lida quando há atendimento esperando você, e a mensagem enviada daqui vai para esse atendimento.
- **Devoluções e cancelamentos**: vêm dos atendimentos de troca/devolução e de cancelamento. Quando a Magalu autoriza o
  reembolso, a tela propõe cancelar a venda (antes do repasse) ou lançar a devolução e o estorno, só com confirmação.
- **Avisos na hora**: ao conectar, o MXERP se inscreve nos avisos da Magalu (webhook v1) com o endereço
  `https://…/api/marketplaces/magalu/notificacoes/<token>`. Cada aviso vem assinado (HMAC-SHA256) e é conferido com o
  segredo que a Magalu devolve na inscrição (guardado cifrado). Pedido e entrega entram na hora; atendimento e
  pergunta disparam a atualização do atendimento.

## O que fica de fora

- Chat: só dentro de um atendimento aberto pelo comprador; não dá para começar conversa pelo pedido.
- Devoluções: aprovar, recusar e agendar a coleta é no Portal do Seller (aqui só o lançamento no MXERP).
- Data do depósito: a Magalu não informa; vale a data da última transação paga do pedido.
- Avisos na hora: precisam do endereço https do ERP. Repasses continuam na busca de hora em hora.
- Avaliações dos compradores e visitas dos anúncios: a API não informa.
- NF-e e etiqueta continuam manuais.

## 1. Criar o app (uma vez)

A Magalu não tem tela para criar o app: é pelo programa `idm` (ID Magalu), rodado na VPS.

1. Entre na VPS e baixe o `idm` para Linux na página de lançamentos indicada em
   https://developers.magalu.com/docs/first-steps/create-an-application/create-application, renomeie para `idm` e rode
   `chmod +x idm`.
2. `./idm login` mostra um link: abra no navegador, entre com a **mesma conta do Portal do Seller** e aceite
   "Criar client" e "Atualizar client".
3. Crie o app (troque o domínio se o seu for outro):

   ```bash
   ./idm client create \
     --name "MXERP" \
     --description "ERP da loja" \
     --terms-of-use "https://erp.mxtech.inf.br" \
     --privacy-term "https://erp.mxtech.inf.br" \
     --redirect-uris "https://erp.mxtech.inf.br/api/marketplaces/magalu/callback" \
     --audience "https://api.magalu.com https://services.magalu.com" \
     --scopes "open:order-order-seller:read open:order-delivery-seller:read open:order-invoice-seller:read open:portfolio-skus-seller:read open:portfolio-skus-seller:write open:portfolio-prices-seller:read open:portfolio-prices-seller:write open:portfolio-stocks-seller:read open:portfolio-stocks-seller:write open:order-financial-report-seller:read open:promotion-promotions-seller:read open:promotion-skus-seller:read open:tickets-seller:read open:tickets-seller:write open:ticket-messages-seller:read open:ticket-messages-seller:write open:ticket-returns-seller:read services:questions-seller:read services:questions-seller:write open:onboarding:write"
   ```

   Se o `idm` recusar algum escopo, rode `./idm scopes list` (ou `./idm --help`), tire o que não existir e anote os
   escopos usados: eles vão no campo "Escopos do app" da configuração.
4. O comando mostra o **Client ID** e o **Client Secret**. Guarde os dois.

Para criar e tirar produtos de promoção, a Magalu pode exigir escopos de escrita de promoção liberados para o app. Se a
tela de Promoções mostrar "sem permissão", veja na lista de escopos do `idm` os de promoção com `:write`, inclua no app
(`./idm client update`) e no campo "Escopos do app", e conecte de novo.

## 2. Conectar no MXERP

1. Marketplaces › **Magalu** › Configuração: cole o Client ID e o Client Secret, confira a URL de redirecionamento
   (`https://erp.mxtech.inf.br/api/marketplaces/magalu/callback`), escolha a empresa, a conta "Magalu" e a data
   "importar pedidos a partir de". Salve.
2. Clique em **Conectar**: entre com a conta do Portal do Seller, escolha a loja e autorize. A página volta sozinha
   para o MXERP com a loja conectada.
3. Ajuste a comissão (faixas) pela tabela do seu contrato e os dias até o repasse.
4. Em **Anúncios**, clique em Importar e ligue os anúncios que não casaram pelo SKU.

## Já tinha conectado antes das perguntas e do atendimento?

O app precisa dos escopos novos (atendimento, mensagens, devoluções, perguntas e `open:onboarding:write` para os
avisos). Inclua no app pelo `idm` (mesmo comando de criar, com `update` no lugar de `create`, ou pela ajuda do `idm`),
deixe o campo "Escopos do app" em branco (ou atualize, se preencheu) e clique em **Conectar** de novo: é na conexão
que o MXERP se inscreve nos avisos.
