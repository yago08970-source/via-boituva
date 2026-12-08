#!/bin/bash
# Via — gera o APK Android (sideload, sem Play Store)
# Pré-requisitos: Node.js 22+, Java 17 (JDK) e Android SDK com
# platforms;android-34 e build-tools;34.0.0 (ver README.md, passo 3).
# Antes de rodar: edite capacitor/server-url.txt com o endereço do servidor
# (ex.: https://via-boituva.onrender.com). Sem isso, o app aponta para localhost.
set -e
cd "$(dirname "$0")"

SERVER_URL="$(cat capacitor/server-url.txt 2>/dev/null | tr -d ' \n' || true)"
if [ -z "$SERVER_URL" ]; then
  echo "ERRO: edite capacitor/server-url.txt com o endereço do servidor."
  echo "Exemplo: https://via-boituva.onrender.com"
  exit 1
fi
echo "Servidor do app: $SERVER_URL"

: "${ANDROID_HOME:=$HOME/Android/sdk}"
export ANDROID_HOME
export PATH="$PATH:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools"
command -v java >/dev/null || { echo "ERRO: Java 17 não encontrado. Instale: sudo apt-get install -y openjdk-17-jdk-headless"; exit 1; }
[ -d "$ANDROID_HOME/platforms/android-34" ] || { echo "ERRO: Android SDK android-34 não encontrado. Rode: sdkmanager \"platforms;android-34\" \"build-tools;34.0.0\" \"platform-tools\""; exit 1; }

echo "== Instalando Capacitor (só na primeira vez) =="
npm install --no-audit --no-fund @capacitor/core@^7 @capacitor/cli@^7 @capacitor/android@^7

echo "== Configurando projeto Android =="
cat > capacitor.config.json <<EOF
{
  "appId": "br.com.via.boituva",
  "appName": "Via",
  "webDir": "public",
  "server": { "url": "$SERVER_URL", "cleartext": false },
  "android": { "allowMixedContent": false }
}
EOF
if [ ! -d android ]; then
  npx cap add android
fi
npx cap sync android
# Em máquinas com pouca memória ou CA customizada (ex.: proxy deste VM),
# ajuste o heap e o truststore do daemon Gradle no projeto gerado.
if [ -n "${ANDROID_TRUSTSTORE:-}" ] && [ -f "$ANDROID_TRUSTSTORE" ]; then
  sed -i "s|^org.gradle.jvmargs=.*|org.gradle.jvmargs=-Xmx1024m -Djavax.net.ssl.trustStore=$ANDROID_TRUSTSTORE -Djavax.net.ssl.trustStorePassword=changeit|" android/gradle.properties
fi

echo "== Gerando APK (debug) =="
# O projeto Android do Capacitor fica em ./android (não em ./capacitor)
cd android
# Em redes com proxy autenticado (ex.: este VM), o Gradle precisa das
# configurações de proxy. Elas são lidas das variáveis de ambiente
# https_proxy/HTTPS_PROXY em tempo de execução — nunca coloque senhas aqui.
GRADLE_ARGS="--no-daemon -Dorg.gradle.jvmargs=-Xmx1536m"
if [ -n "${https_proxy:-${HTTPS_PROXY:-}}" ]; then
  PROXY_URL="${https_proxy:-$HTTPS_PROXY}"
  read -r PHOST PPORT PUSER PPASS <<<"$(python3 -c "
from urllib.parse import urlparse
import os
u = urlparse(os.environ.get('https_proxy') or os.environ.get('HTTPS_PROXY') or '')
print(u.hostname or '', u.port or '', u.username or '', u.password or '')
")"
  if [ -n "$PHOST" ]; then
    GRADLE_ARGS="$GRADLE_ARGS -DsystemProp.http.proxyHost=$PHOST -DsystemProp.http.proxyPort=$PPORT -DsystemProp.https.proxyHost=$PHOST -DsystemProp.https.proxyPort=$PPORT -DsystemProp.http.nonProxyHosts=localhost|127.0.0.1"
    [ -n "$PUSER" ] && GRADLE_ARGS="$GRADLE_ARGS -DsystemProp.http.proxyUser=$PUSER -DsystemProp.http.proxyPassword=$PPASS -DsystemProp.https.proxyUser=$PUSER -DsystemProp.https.proxyPassword=$PPASS"
  fi
fi
# Truststore customizado (só quando existir, ex.: CA do proxy deste VM).
# Vai para ~/.gradle/gradle.properties (fora do projeto) e o -Dorg.gradle.jvmargs
# da linha de comando é removido nesse caso para não sobrescrevê-lo.
if [ -n "${ANDROID_TRUSTSTORE:-}" ] && [ -f "$ANDROID_TRUSTSTORE" ]; then
  mkdir -p ~/.gradle
  grep -q "javax.net.ssl.trustStore" ~/.gradle/gradle.properties 2>/dev/null || \
    printf 'org.gradle.jvmargs=-Xmx1536m -Djavax.net.ssl.trustStore=%s -Djavax.net.ssl.trustStorePassword=changeit\n' "$ANDROID_TRUSTSTORE" >> ~/.gradle/gradle.properties
  GRADLE_ARGS="${GRADLE_ARGS/ -Dorg.gradle.jvmargs=-Xmx1536m/}"
fi
# O download da distribuição do Gradle (feito pelo wrapper) usa as JVM options
# do GRADLE_OPTS — sem isso ele tenta conexão direta e falha atrás de proxy.
GRADLE_OPTS=""
if [ -n "${PHOST:-}" ]; then
  GRADLE_OPTS="$GRADLE_OPTS -Dhttps.proxyHost=$PHOST -Dhttps.proxyPort=$PPORT -Dhttp.proxyHost=$PHOST -Dhttp.proxyPort=$PPORT"
  [ -n "${PUSER:-}" ] && GRADLE_OPTS="$GRADLE_OPTS -Dhttps.proxyUser=$PUSER -Dhttps.proxyPassword=$PPASS -Dhttp.proxyUser=$PUSER -Dhttp.proxyPassword=$PPASS"
fi
if [ -n "${ANDROID_TRUSTSTORE:-}" ] && [ -f "$ANDROID_TRUSTSTORE" ]; then
  GRADLE_OPTS="$GRADLE_OPTS -Djavax.net.ssl.trustStore=$ANDROID_TRUSTSTORE -Djavax.net.ssl.trustStorePassword=changeit"
fi
export GRADLE_OPTS
# shellcheck disable=SC2086
./gradlew assembleDebug $GRADLE_ARGS -q
APK="app/build/outputs/apk/debug/app-debug.apk"
echo
echo "APK GERADO: $(pwd)/$APK"
ls -lh "$APK"
echo
echo "Passe esse arquivo para o celular e toque nele para instalar."
echo "Para release assinado (distribuição): ./gradlew assembleRelease (exige keystore — ver README)."
