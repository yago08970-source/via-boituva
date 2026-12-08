#!/bin/bash
# Via — teste ponta a ponta do servidor (dados marcados TESTE, nunca dados reais)
# Uso: PORT=3000 bash test-flow.sh   (com o servidor já rodando: node server.js)
set -e
BASE="${BASE_URL:-http://localhost:${PORT:-3000}}"
echo "== Via teste em $BASE =="
rm -f /tmp/via-test.log

# 1) Passageiro TESTE
PASS=$(curl -s -X POST "$BASE/api/passengers" -H 'Content-Type: application/json' \
  -d '{"name":"Passageiro TESTE","cpf":"11122233344","phone":"15900000000"}')
echo "Passageiro: $PASS"
PID=$(echo "$PASS" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).id))")

# 2) Motorista TESTE (Iago de teste — HB20 branco, dados fictícios TESTE)
DRV=$(curl -s -X POST "$BASE/api/drivers" -H 'Content-Type: application/json' \
  -d '{"name":"Motorista TESTE","phone":"15900000001","carModel":"HB20 branco (TESTE)","plate":"TST0A00","cpf":"99988877766","cnh":"TESTE-00001"}')
echo "Motorista: $DRV"
DID=$(echo "$DRV" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).id))")

# 3) Admin aprova
curl -s -X POST "$BASE/api/drivers/$DID/status" -H 'Content-Type: application/json' -d '{"status":"approved"}' > /dev/null
echo "Motorista aprovado."

# 4) Recarga R$ 50,00 via Pix
curl -s -X POST "$BASE/api/drivers/$DID/credit" -H 'Content-Type: application/json' -d '{"amountCents":5000}' | tee /tmp/via-test.log
grep -q '"creditCents":5000' /tmp/via-test.log && echo "OK recarga: saldo R$ 50,00" || (echo "FALHOU recarga"; exit 1)

# 5) Motorista online + posição em Boituva
curl -s -X POST "$BASE/api/drivers/$DID/online" -H 'Content-Type: application/json' -d '{"online":true}' > /dev/null
curl -s -X POST "$BASE/api/drivers/$DID/location" -H 'Content-Type: application/json' -d '{"lat":-23.2831,"lng":-47.6717}' > /dev/null
echo "Motorista online em Boituva."

# 6) Corrida de 5 km (distância informada p/ teste não depender de internet/OSRM)
RIDE=$(curl -s -X POST "$BASE/api/rides" -H 'Content-Type: application/json' \
  -d "{\"passengerId\":$PID,\"fromLat\":-23.2831,\"fromLng\":-47.6717,\"toLat\":-23.24,\"toLng\":-47.67,\"fromLabel\":\"Centro — Boituva\",\"toLabel\":\"Destino TESTE\",\"distanceKm\":5,\"payment\":\"pix\"}")
echo "Corrida: $RIDE"
RID=$(echo "$RIDE" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(j.id); if(j.fareCents!==1500){console.error('TARIFA ERRADA, esperado 1500, veio '+j.fareCents);process.exit(1)}})")
echo "OK tarifa: 5 km = R$ 15,00 (R$ 5 + 5 x R$ 2)"

# 7) Aceitar, iniciar e concluir
curl -s -X POST "$BASE/api/rides/$RID/accept" -H 'Content-Type: application/json' -d "{\"driverId\":$DID}" > /dev/null
curl -s -X POST "$BASE/api/rides/$RID/advance" -H 'Content-Type: application/json' -d '{"action":"start"}' > /dev/null
curl -s -X POST "$BASE/api/rides/$RID/advance" -H 'Content-Type: application/json' -d '{"action":"complete"}' > /dev/null
echo "Corrida aceita, iniciada e concluída."

# 8) Conferir abatimento: saldo deve ser R$ 35,00
OV=$(curl -s "$BASE/api/overview")
echo "$OV" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);const d=j.drivers[0];const r=j.rides[0];console.log('Saldo final:',d.creditCents,'centavos | corrida:',r.status,'| tarifa:',r.fareCents);if(d.creditCents!==3500){console.error('FALHOU: saldo esperado 3500');process.exit(1)}if(r.status!=='completed'){console.error('FALHOU: corrida não concluída');process.exit(1)}console.log('OK — crédito caiu de R$ 50,00 para R$ 35,00')})"

# 9) Rota de rua (OSRM) — pode falhar sem internet; não quebra o teste
curl -s "$BASE/api/route?fromLat=-23.2831&fromLng=-47.6717&toLat=-23.24&toLng=-47.67" | head -c 400; echo
echo "== TESTE CONCLUÍDO COM SUCESSO =="
