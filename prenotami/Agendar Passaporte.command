#!/bin/zsh
# Duplo clique para iniciar o assistente (abre no Terminal e fica rodando).
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
uv run agendar_passaporte.py "$@"
echo
echo "O assistente parou. Pode fechar esta janela."
read -r
