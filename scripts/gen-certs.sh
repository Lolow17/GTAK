#!/usr/bin/env bash
# Génère une autorité de certification (CA) GTAK locale + le certificat HTTPS du serveur.
# Usage : bash scripts/gen-certs.sh [adresse-ip-ou-nom ...]
# Les IP du réseau local de la machine sont ajoutées automatiquement.
set -euo pipefail
DIR="${GTAK_DATA:-$(cd "$(dirname "$0")/.." && pwd)/data}/certs"
mkdir -p "$DIR"
chmod 700 "$DIR"
cd "$DIR"

if [[ ! -f ca.key ]]; then
  echo "→ Création de l'autorité de certification GTAK (valable 10 ans)"
  openssl genrsa -out ca.key 4096 2>/dev/null
  openssl req -x509 -new -key ca.key -sha256 -days 3650 -out ca.crt -subj "/CN=GTAK CA locale/O=GTAK"
  chmod 600 ca.key
fi

SAN="DNS:localhost,IP:127.0.0.1"
IPS=$( (hostname -I 2>/dev/null || ipconfig getifaddr en0 2>/dev/null || true) | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' || true)
for ip in $IPS "$@"; do
  if [[ "$ip" =~ ^[0-9.]+$ ]]; then SAN="$SAN,IP:$ip"; else SAN="$SAN,DNS:$ip"; fi
done

echo "→ Certificat serveur pour : $SAN"
openssl genrsa -out server.key 2048 2>/dev/null
openssl req -new -key server.key -out server.csr -subj "/CN=GTAK serveur"
cat > server.ext <<EXT
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=$SAN
EXT
# 825 jours max : limite imposée par iOS pour les certificats serveur.
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt -days 825 -sha256 -extfile server.ext 2>/dev/null
rm -f server.csr server.ext
chmod 600 server.key
echo "✔ Certificats créés dans $DIR"
echo "  Sur chaque iPhone : ouvrir https://<ip-du-serveur>:8443/ca.crt dans Safari, installer le profil,"
echo "  puis Réglages > Général > Informations > Réglages des certificats > activer « GTAK CA locale »."
