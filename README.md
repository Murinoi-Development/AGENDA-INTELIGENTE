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

- **Entende português:** a cliente escreve "sexta à tarde" e vê só o que serve. No painel, "Ana sexta 14h retorno" já preenche o atendimento.
- **Sugere horários** que encostam em outros atendimentos e evitam buracos inúteis.
- **Impede horário duplo**, mesmo com dois pedidos ao mesmo tempo.
- **Radar:** pedidos a confirmar, clientes na época de voltar e lista de espera. Ao cancelar, mostra quem combina com a vaga.
- **WhatsApp:** abre a conversa com a mensagem pronta. O envio é feito por você, sem custo de API.
- **Calendário:** link para assinar a agenda no Google Agenda ou no iPhone.

Os serviços e horários iniciais são exemplos. Ajuste em **Ajustes** antes de divulgar.

## Publicar

Use qualquer hospedagem que rode o `Dockerfile` e tenha **disco permanente** em `/app/data`, onde fica o banco. Rode uma única instância.

| Variável | Uso |
| --- | --- |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Primeiro acesso (senha com 10 caracteres ou mais) |
| `TRUST_PROXY=1` | Quando a hospedagem fornece o HTTPS na frente do app (o caso comum) |
| `PORT`, `DB_PATH`, `TIMEZONE` | Opcionais. Padrão: `3000`, `data/agenda.db`, `America/Sao_Paulo` |

Faça backup periódico do banco. Ele contém dados pessoais, então guarde a cópia em local seguro.

## Apps Android e iOS

O site já pode ser instalado pelo navegador ("Adicionar à tela inicial"). Para gerar os apps, publique o site com HTTPS e rode:

```bash
cd mobile
npm ci
API_URL=https://agenda.seudominio.com.br npm run android
```

Isso abre o projeto **Agenda Inteligente** no Android Studio. Em um Mac, troque `android` por `ios` para abrir no Xcode. Depois é só apertar Run. No Xcode, para usar um iPhone de verdade, escolha antes sua conta em **Signing & Capabilities**.

Para abrir direto pelos programas, rode antes `npm ci` e `API_URL=... npm run sync`:

- Android Studio: pasta `mobile/android`
- Xcode: `mobile/ios/App/Agenda Inteligente.xcodeproj`. O `App.xcodeproj` ao lado é só um atalho que o Capacitor exige; não apague.

Mudou algo em `public/`? Rode o mesmo comando para atualizar o app.

O GitHub Actions também gera um APK de teste a cada envio, em **Actions > agenda-android**. Defina antes a variável `API_URL` no repositório.

Antes de publicar nas lojas, escolha o identificador definitivo do app no lugar de `br.com.agendainteligente.app`; ele não pode mudar depois. É preciso ter conta de desenvolvedor na Google Play e na Apple.
