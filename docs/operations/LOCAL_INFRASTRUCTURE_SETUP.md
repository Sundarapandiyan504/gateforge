# GateForge — Local Infrastructure Setup (Intel Mac + Colima)

Last updated: 2026-12-25

Verified host prerequisites: Intel Core i7-1068NG7 (`x86_64`), 8 CPUs, 32 GB RAM, 288 GiB free disk, hardware virtualization `VMX`, Homebrew `6.0.13`.

## Install & Start Colima (Requires Owner Approval)

```bash
brew install docker docker-compose colima
colima start --cpu 4 --memory 4 --disk 20
docker context use colima
```

## Verify Runtime & Testcontainers

```bash
docker version
docker compose version
docker info
colima status

export DOCKER_HOST="unix://${HOME}/.colima/default/docker.sock"
export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock

pnpm test:integration
docker compose config
docker compose up -d --build
docker compose ps
```
