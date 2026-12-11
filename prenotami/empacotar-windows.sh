#!/bin/sh
# Gera dist/AgendarPassaporte.zip para levar ao computador Windows.
# Converte .bat/.ps1/.txt para CRLF e põe BOM no .ps1 (o PowerShell 5 do Windows lê acentos errado sem BOM).
set -e
cd "$(dirname "$0")"
tmp=$(mktemp -d)
dst="$tmp/AgendarPassaporte"
mkdir -p "$dst" dist
cp agendar_passaporte.py "$dst/"
for f in windows/*; do
  nome=$(basename "$f")
  case "$nome" in
    *.ps1) printf '\357\273\277' > "$dst/$nome"; perl -pe 's/\r?\n/\r\n/' "$f" >> "$dst/$nome" ;;
    *.bat|*.txt) perl -pe 's/\r?\n/\r\n/' "$f" > "$dst/$nome" ;;
    *) cp "$f" "$dst/" ;;
  esac
done
rm -f dist/AgendarPassaporte.zip
(cd "$tmp" && zip -qr - AgendarPassaporte) > dist/AgendarPassaporte.zip
rm -rf "$tmp"
echo "Gerado: $(pwd)/dist/AgendarPassaporte.zip"
unzip -l dist/AgendarPassaporte.zip
