# Agenda Inteligente

Agendamento online com painel da profissional. O site e os apps Android e iOS usam o mesmo servidor e a mesma agenda. O servidor não tem dependências externas: só Node.js e SQLite.

## Rodar

Requer Node.js 22.13 ou mais novo.

```bash
npm start
```

- Agendamento: http://localhost:3000
- Painel: http://localhost:3000/admin

Na primeira execução, o terminal mostra o e-mail e a senha do painel. Para definir você mesma, informe `ADMIN_EMAIL` e `ADMIN_PASSWORD` antes de iniciar pela primeira vez. Testes: `npm test`.

## O que ela faz

- **Entende português:** a cliente escreve "sexta à tarde" e vê só o que serve. No painel, "Ana sexta 14h corte e escova longo" já preenche o atendimento.
- **Atendente virtual:** conversa no site e no app, faz orçamento, marca, troca e cancela horários e informa preços e expediente. O que não souber aparece no **Radar**. Sem IA, segue regras fixas e não custa nada por mensagem. Com IA, conversa de forma natural: `bash deploy/ligar-ia.sh` liga modelos abertos na cota grátis da Cloudflare (uma prova escolhe o melhor); `bash deploy/ligar-ia.sh paga` usa a Anthropic.
- **Comando de voz:** no painel, toque no microfone e diga "marca a Ana sexta às 14h", "faz um orçamento para a Bia", "aprenda que aceitamos Pix" ou "responde à Carla que pode". Cada mudança vira um cartão para confirmar.
- **Conversa por voz:** fale com a assistente do painel sem usar as mãos e interrompa quando quiser. Tudo roda com programas abertos na sua GPU: Qwen 2.5 no Ollama pensa, faster-whisper ouve e Kokoro fala, com voz feminina. Ligue com `sudo bash deploy/ligar-voz.sh`.
- **Comandos aprendidos:** diga "quando eu disser fecha a loja, bloqueie o resto do dia" e confirme. Fica guardado no SQLite da agenda e aparece em **Ajustes**.
- **Combina procedimentos** no mesmo horário. Tempo e preço somam sozinhos e podem variar com o comprimento do cabelo.
- **Sugere horários** que encostam em outros atendimentos e impede horário duplo, mesmo com dois pedidos ao mesmo tempo.
- **Remarca fácil:** no painel, arraste o atendimento (no celular, segure e arraste). A cliente também troca o próprio horário pelo site ou app.
- **Forma o preço:** com suas despesas, horas, taxas e material, mostra o preço mínimo, o sugerido e a margem de cada procedimento.
- **Acompanha o atendimento:** iniciar, registrar o que foi feito, receber em uma ou mais formas e já marcar a próxima visita.
- **Caixa:** recebido por dia, semana ou mês, taxas, material, o que mais rendeu e quem ficou devendo.
- **Radar:** pedidos a confirmar, atendimentos por concluir, clientes na época de voltar e lista de espera. Ao cancelar, mostra quem combina com a vaga.
- **Espelho de IA:** a cliente mostra um exemplo, envia a foto de hoje e vê aquele cabelo nela antes de agendar. Ela escolhe entre as opções e pede ajustes por escrito, como "franja mais curta". Exige uma máquina com GPU; veja [gpu/README.md](gpu/README.md).
- **WhatsApp:** abre a conversa com a mensagem pronta. O envio é feito por você, sem custo de API.
- **Calendário:** link para assinar a agenda no Google Agenda ou no iPhone.

Os procedimentos, horários e acréscimos por comprimento iniciais são exemplos. Ajuste em **Serviços** e **Ajustes** antes de divulgar.

## Publicar no VPS (Hostinger)

```
Webapp, Android e iOS  ->  HTTPS (Caddy)  ->  agenda (Node.js + SQLite)  ->  backup diário
```

Antes, crie no DNS do domínio um registro **A** (por exemplo `agenda`) com o IP do VPS. Depois, no terminal do VPS:

```bash
git clone https://github.com/Murinoi-Development/AGENDA-INTELIGENTE.git agenda
```
```bash
cd agenda && sudo bash deploy/instalar.sh
```

O instalador pergunta o domínio e o e-mail, liga o HTTPS e mostra a senha do primeiro acesso. Se já houver outro site, ele não é alterado: com Nginx, o instalador oferece criar só o endereço da agenda e desfaz se algo falhar; com outro servidor web, mostra o que encontrou.

Para publicar dentro de um site que já existe, como `seusite.com/agenda`, use `sudo DOMAIN=seusite.com BASE_PATH=/agenda bash deploy/instalar.sh`. Se o VPS usa Traefik em Docker, o instalador faz a ligação sozinho, sem alterar os outros sites; com Nginx, encaminhe o caminho com o trecho de `deploy/nginx-caminho.conf`.

| Tarefa | Comando, dentro da pasta `agenda` |
| --- | --- |
| Atualizar sozinho a cada mudança no GitHub | `sudo bash deploy/atualizar-sozinho.sh` (uma vez) |
| Ligar ou testar o espelho na GPU | `sudo bash deploy/ligar-gpu.sh` |
| Atualizar agora, à mão | `git pull && sudo bash deploy/instalar.sh` |
| Esqueci a senha | `sudo docker compose exec app node server/senha.js` |
| Ver mensagens do servidor | `sudo docker compose logs --tail 50 app` |

**Backup:** o servidor guarda uma cópia por dia, por 14 dias. Como elas ficam no mesmo VPS, baixe uma regularmente em **Ajustes > Cópia de segurança**. Para restaurar:

```bash
sudo docker compose stop app
```
```bash
cat minha-copia.db | sudo docker compose run --rm -T app sh -c 'cat > data/nova.db && rm -f data/agenda.db-wal data/agenda.db-shm && mv data/nova.db data/agenda.db'
```
```bash
sudo docker compose start app
```

**Privacidade da IA:** quando ligada, o texto das conversas vai para a Cloudflare (ou para a Anthropic, na opção paga), sem telefones. Preço ou horário que não exista na agenda é barrado antes de a cliente ler. Reservas, preços e cancelamentos são sempre validados pela agenda e confirmados por uma pessoa. O uso da cota (ou o gasto) e o limite por dia ficam em **Ajustes > Atendente virtual**.

**Privacidade da conversa por voz:** voz e textos vão só para a GPU da sua conta na Modal, sem passar por OpenAI, Google ou outra empresa de IA, e o programa não grava nada. A GPU liga quando você chama e desliga 2 minutos depois da última fala; a conversa termina após 1 minuto de silêncio ou 15 minutos. Se a GPU falhar, o pedido segue pela IA configurada em `ligar-ia.sh`, se houver, ou pelas regras fixas. Nada muda na agenda sem a sua confirmação.

**Avisos:** ative em **Ajustes**, no navegador do celular ou computador. No iPhone, primeiro adicione o painel à Tela de Início. O app da cliente lembra do horário um dia e duas horas antes.

## Apps Android e iOS

O site já pode ser instalado pelo navegador ("Adicionar à tela inicial"). Para gerar os apps, publique o site com HTTPS, confira o endereço em `agenda.url` no arquivo `mobile/package.json` e rode:

```bash
cd mobile
npm ci
npm run android
```

Isso abre o projeto **Agenda Inteligente** no Android Studio. Em um Mac, troque `android` por `ios` para abrir no Xcode. Depois é só apertar Run. No Xcode, para usar um iPhone de verdade, escolha antes sua conta em **Signing & Capabilities**.

Para testar no emulador sem publicar, deixe `npm start` rodando na pasta do projeto e, em outro terminal, rode `npm run android:teste` em `mobile`. Essa versão só serve para teste.

Para abrir direto pelos programas, rode antes `npm ci` e `npm run sync`:

- Android Studio: pasta `mobile/android`. Se aparecer "Module not specified", use **File > Sync Project with Gradle Files** e espere terminar antes do Run
- Xcode: `mobile/ios/App/Agenda Inteligente.xcodeproj`. O `App.xcodeproj` ao lado é só um atalho que o Capacitor exige; não apague.

Mudou algo em `public/`? Rode o mesmo comando para atualizar o app.

O GitHub Actions também gera um APK de teste a cada envio, em **Actions > agenda-android**. Defina antes a variável `API_URL` no repositório.

Antes de publicar nas lojas, escolha o identificador definitivo do app no lugar de `br.com.agendainteligente.app`; ele não pode mudar depois. É preciso ter conta de desenvolvedor na Google Play e na Apple.
