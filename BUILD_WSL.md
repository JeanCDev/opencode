# Guia: Build no WSL

## 1. Preparar o WSL

```bash
# Instalar WSL (se necessário)
wsl --install

# Abrir Ubuntu e configurar
```

## 2. Instalar Dependências no Ubuntu

```bash
# Atualizar
sudo apt update && sudo apt upgrade -y

# Instalar Bun
curl -fsSL https://bun.sh/install | bash

# Instalar dependências de build
sudo apt install -y build-essential cmake gcc g++

# Clonar projeto
git clone https://github.com/anomalyco/opencode.git
cd opencode
git checkout dev  # ou sua branch
```

## 3. Sincronizar Alterações do Windows

### Opção A: Git (Recomendado)

```bash
# No Windows: fazer commit e push
git add .
git commit -m "index tool implementation"
git push origin dev

# No WSL: pull
git pull origin dev
```

### Opção B: Compartilhamento de pasta (mais rápido para testes)

```bash
# Montar pasta Windows no WSL
# A pasta já está acessível em /mnt/d/Projetos/Meus Apps/opencode
cd /mnt/d/Projetos/Meus\ Apps/opencode
```

## 4. Instalar Dependências do Projeto

```bash
cd opencode
bun install
```

## 5. Build do opencode

```bash
# Build para Linux (funciona no WSL)
bun run build

# Para testar apenas Linux x64:
bun run build opencode-linux-x64

# Para testar Linux ARM64:
bun run build opencode-linux-arm64
```

## 6. Testar o Sistema de Index

```bash
# Após build, testar a tool /index
./dist/opencode-linux-x64 index
# ou
./dist/opencode-linux-arm64 index
```

## Notas

- O erro `Failed to extract executable for 'bun-linux-aarch64-v1.3.11'` ocorre porque o build tenta baixar Bun para ARM64 no Windows
- No WSL Ubuntu (x64), esse problema não ocorre
- O parcel/watcher precisa das dependências nativas: `sudo apt install -y build-essential cmake`
