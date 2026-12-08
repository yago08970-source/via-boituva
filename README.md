# Via — versão instalável (servidor próprio + APK)

App de corrida regional em Boituva, estilo Uber, com identidade própria Via.
**Sem Play Store:** você instala o APK direto no celular (sideload).

## O que tem aqui

- `server.js` — servidor próprio em Node.js, sem nenhuma dependência para instalar.
  Banco SQLite (`via.db`, criado sozinho na primeira vez que rodar).
- `public/` — o app (PWA): mapa em tela cheia centrado em Boituva, cartão
  inferior que puxa para cima, 3 lados ligados ao mesmo servidor:
  **Passageiro, Motorista e Admin**.
- `capacitor/` — configuração para gerar o APK Android.
- `test-flow.sh` — teste automático do fluxo completo (com dados TESTE).

## Regras do Via

- Só carro. Tarifa: **R$ 5,00 base + R$ 2,00 por km** (o admin pode mudar).
- Pagamento: **Pix ou dinheiro, direto ao motorista**.
- Motorista **recarrega crédito via Pix**; quando conclui uma corrida, o valor
  é **abatido do crédito dele**. Sem crédito suficiente, ele não consegue aceitar.
- Motorista só fica online depois que o **admin aprova** os documentos
  (CPF, CNH, foto, CRLV e foto do carro). Passageiro cadastra nome, CPF,
  telefone e foto; o admin pode bloquear/desbloquear.
- Segurança: avaliação após a corrida, histórico, botão **Compartilhar viagem**
  e botão **Emergência** (190 e 192).
- **Rota de rua real:** o servidor calcula a rota pelas ruas via OSRM
  (OpenStreetMap, gratuito). Se o roteador estiver fora do ar, usa uma rota
  estimada e avisa isso na tela. O tempo de chegada (ETA) é estimado a partir
  da posição GPS ao vivo do motorista, atualizada a cada 4 segundos.
- O primeiro motorista e admin é o **Iago**, carro HB20 branco. Cadastre os
  dados reais dele no app (nunca use CPF, CNH, placa ou telefone de verdade
  em arquivos de teste — os dados de teste aqui são fictícios e marcados TESTE).

## 1) Rodar no seu computador (teste rápido)

Pré-requisito: Node.js 22 ou mais novo (`node --version`).

```bash
cd via-instalavel
node server.js
```

Abra no navegador: **http://localhost:3000**

Para testar o fluxo inteiro com dados TESTE (em outro terminal, com o servidor rodando):

```bash
bash test-flow.sh
```

Ele cadastra passageiro TESTE e motorista TESTE, aprova, recarrega R$ 50,00,
pede corrida de 5 km (R$ 15,00), aceita, inicia, conclui e confere que o
crédito caiu para R$ 35,00. Depois apague o banco de teste para começar limpo:

```bash
pkill -f "node server.js"; rm -f via.db; node server.js
```

## 2) Colocar o servidor na internet (plano gratuito)

O celular do passageiro e o do motorista precisam alcançar o mesmo servidor.
Opções gratuitas para começar (todas têm limites — leia o plano antes):

- **Render (recomendado para começar):** plano free — o serviço "dorme" após
  ~15 min sem uso e demora ~1 min para acordar na primeira corrida do dia.
  1. Crie conta em render.com e um repositório com esta pasta no GitHub.
  2. New → Web Service → Build Command: *(deixe vazio)* → Start Command: `node server.js`.
  3. Variável de ambiente: `PORT` é definida sozinha pelo Render.
  4. O endereço fica tipo `https://via-boituva.onrender.com` — é esse endereço
     que vai no app (veja o passo 3, `VITE_API_URL` / `capacitor.config.ts`).
- **Railway:** plano free com créditos mensais (acabando, cobra). Deploy parecido.
- **Fly.io:** plano free pequeno. Alternativa se Render não servir.

Limites do grátis: pouca memória/CPU, o banco SQLite fica no disco do servidor
e **se perde se o serviço for recriado** — faça backup do arquivo `via.db`
regularmente (baixe-o de vez em quando). Quando o Via estiver ganhando dinheiro,
migre para um plano pago barato (VPS a partir de ~R$ 30/mês ou plano pago do
Render/Railway) e um banco gerenciado.

> Atenção: a recarga via Pix aqui **registra** a recarga no app, mas o dinheiro
> de verdade precisa ir para a chave Pix do Iago. Combine com o motorista: ele
> faz o Pix para a sua chave e você (ou o app, com o comprovante) confirma a
> recarga. Pix automático com confirmação instantânea exige uma conta de
> pagamentos (ex.: Mercado Pago, Gerencianet/Efi) — isso é um próximo passo,
> não vem neste pacote.

## 3) Gerar o APK e instalar no celular (sideload, sem Play Store)

Pré-requisitos no computador: Node.js 22+, **Java 17 (JDK)** e **Android SDK**
(com `platforms;android-34` e `build-tools;34.0.0`). No Linux:

```bash
# 1) Java
sudo apt-get install -y openjdk-17-jdk-headless unzip
# 2) Android SDK (linha de comando)
mkdir -p ~/Android/sdk/cmdline-tools
cd ~/Android/sdk/cmdline-tools
wget https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
unzip commandlinetools-linux-11076708_latest.zip
mv cmdline-tools latest
export ANDROID_HOME=~/Android/sdk
export PATH=$PATH:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools
yes | sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0"
# 3) Build do APK
cd via-instalavel
bash build-apk.sh
```

O script `build-apk.sh` faz: instala o Capacitor, cria o projeto Android
apontando para o endereço do servidor (edite `capacitor/server-url.txt` com o
endereço do passo 2, ex.: `https://via-boituva.onrender.com`), sincroniza e
gera o APK em `capacitor/android/app/build/outputs/apk/debug/app-debug.apk`.

**Instalar no Android:**
1. Passe o arquivo `app-debug.apk` para o celular (WhatsApp, cabo USB ou Drive).
2. Toque no arquivo no celular → permita **"Instalar apps desconhecidos"**
   quando o Android pedir (é só para este arquivo).
3. Abra o **Via**, permita o **GPS** e pronto.

> O APK gerado aqui é de **debug** (para testar). Para distribuir para muitas
> pessoas, gere um APK **release assinado** (`assembleRelease` + sua chave de
> assinatura) — o `build-apk.sh` tem o comando comentado.

### Status do APK neste VM (leia — sem enrolação)

O APK **não** foi gerado aqui. Cheguei até o último passo e travei num problema
deste ambiente, não do app:

- ✅ Java 17, Android SDK (platform-tools, android-34, build-tools 34.0.0),
  Capacitor e o projeto Android (`android/`) — tudo instalado/gerado e conferido.
- ✅ O app e o servidor foram testados e funcionam (ver `test-flow.sh`).
- ❌ O **Gradle não consegue se comunicar com o próprio daemon** neste VM:
  o daemon inicia, escuta em 127.0.0.1 e o cliente sempre falha com
  "Could not receive a message from the daemon" — testado com Gradle 8.11.1,
  JDK 17, heap de 1024 MB e 1536 MB, daemon persistente e daemon na mesma
  sessão. É uma limitação deste ambiente virtual, não do código do Via.
- Em um computador normal (Windows, Mac ou Linux), o `build-apk.sh` deve
  completar o build: o projeto Android já está gerado, então basta instalar
  Java 17 + Android SDK e rodar o script.
- Enquanto isso, use a **alternativa imediata do passo 4 (PWA)** — funciona hoje.

## 4) Alternativa imediata (sem APK): instalar como PWA

Se ainda não gerou o APK, dá para usar hoje: abra o endereço do servidor no
Chrome do celular → menu (⋮) → **"Adicionar à tela inicial"** (ou "Instalar
app"). Cria um ícone igual ao de app, abre em tela cheia e usa o GPS.
É o jeito mais rápido de testar em Boituva enquanto o APK não fica pronto.

## Privacidade e segurança

- Documentos (foto, CNH, CRLV) ficam **só no seu servidor** — não vão para
  nenhum serviço externo. Não compartilhe o `via.db` nem a pasta `uploads/`.
- O mapa usa OpenStreetMap e a rota usa o servidor público do OSRM (gratuito,
  com limite de uso). Para muitos usuários, considere hospedar seu próprio
  OSRM ou usar outro provedor de rotas.
- Este pacote é para começar em Boituva. Para operar de verdade, consulte um
  contador/advogado sobre CNPJ, notas, LGPD e seguro dos motoristas.
