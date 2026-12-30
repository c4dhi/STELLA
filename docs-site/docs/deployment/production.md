---
sidebar_position: 2
title: "🏭 Production Deployment"
---

# Production Deployment Guide

This guide walks you through deploying STELLA on a production server with GPU support, Kubernetes (K3s), and LiveKit for real-time voice interactions. To update a server that already runs Stella, see [Upgrading Stella](./upgrading.md).

:::warning
STELLA uses Caddy as its sole reverse proxy. Do **not** install nginx. All TLS termination and routing is handled by Caddy via the [STELLA_livekit](https://github.com/c4dhi/STELLA_livekit) repository.
:::

## Prerequisites

- A Linux server (Ubuntu 24.04 recommended) with a supported NVIDIA GPU (L4 or T4). Intel/AMD, or ARM: every image is built on the server for its own processor. ARM is supported, but the first full deployment on such a server is still pending
- NVIDIA drivers and CUDA toolkit installed
- A domain name with DNS access
- At least 100GB root disk + an external volume (400GB+ recommended)
- **Node.js** 20.19+, 22.12+ or 24+ on the host: `./scripts/start-k8s.sh` runs the database migration there with Prisma 7. Check with `node --version`. The GitHub deploy workflows install Node 26 themselves

## 1. External Volume Setup

The root disk is typically too small for container images and Kubernetes data. Mount an external volume first:

```bash
# Format the volume (only if fresh — this erases data)
sudo mkfs.ext4 /dev/sdb

# Mount it
sudo mkdir -p /mnt/data
sudo mount /dev/sdb /mnt/data

# Persist across reboots
echo '/dev/sdb /mnt/data ext4 defaults 0 2' | sudo tee -a /etc/fstab

# Verify
df -h /mnt/data
```

Create directories for Docker and Kubernetes:

```bash
sudo mkdir -p /mnt/data/docker /mnt/data/kubelet /mnt/data/containerd
```

## 2. Docker Installation

Configure Docker to use the external volume **before** installation:

```bash
sudo mkdir -p /etc/docker
cat <<EOF | sudo tee /etc/docker/daemon.json
{
  "data-root": "/mnt/data/docker"
}
EOF
```

Install Docker:

```bash
curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
sh /tmp/get-docker.sh
sudo systemctl enable docker
```

## 3. Kubernetes (K3s) Installation

Install K3s with the kubelet data directory pointed at the external volume:

```bash
curl -sfL https://get.k3s.io | INSTALL_K3S_EXEC="--kubelet-arg=root-dir=/mnt/data/kubelet" sh -
```

Verify:

```bash
kubectl get nodes
```

### crictl configuration (relocated data-dir)

Standalone `crictl` (used by the deploy scripts' housekeeping, not the `k3s crictl` wrapper) only auto-detects K3s's containerd socket when K3s runs with its default data-dir. With the kubelet data-dir relocated above, point it at K3s's own socket explicitly:

```bash
cat <<EOF | sudo tee /etc/crictl.yaml
runtime-endpoint: unix:///run/k3s/containerd/containerd.sock
image-endpoint: unix:///run/k3s/containerd/containerd.sock
EOF
```

Without this file, `crictl` prints a config warning instead of a socket error — the deploy scripts detect that and skip the related cleanup step with a warning rather than failing the deploy, but the untagged-digest backlog then only clears on a rebuilt host once this step is done by hand.

## 4. GPU Verification

Confirm the GPU is detected and drivers are working:

```bash
nvidia-smi
```

This should display the GPU model, VRAM, driver version, and CUDA version.

## 5. LiveKit & Caddy Deployment

STELLA uses [STELLA_livekit](https://github.com/c4dhi/STELLA_livekit) to manage its LiveKit server, Caddy reverse proxy, and Redis. Caddy is the **only** reverse proxy — do not install nginx or any other web server.

### 5.1 Clone the Repository

```bash
cd ~
git clone https://github.com/c4dhi/STELLA_livekit.git
cd STELLA_livekit
```

### 5.2 Configuration

The repository contains the following configuration files that need to be customized for your deployment:

**`caddy.yaml`** — Caddy reverse proxy configuration. Update all domain references to match your domain. Caddy handles automatic TLS certificate provisioning via Let's Encrypt and routes traffic to STELLA services using Layer 4 SNI-based routing on port 443.

The Caddy config should include routes for:

| Subdomain | Proxies To | Service |
|-----------|------------|---------|
| `frontend.yourdomain.com` | `localhost:8080` | STELLA Web UI |
| `backend.yourdomain.com` | `localhost:3000` | STELLA API |
| `livekit.yourdomain.com` | `localhost:7880` | LiveKit Server |
| `livekit-v1.yourdomain.com` | `localhost:7880` | LiveKit Server (alt) |
| `livekit-turn.yourdomain.com` | `localhost:5349` | TURN Server |

:::danger Security
Do **not** add a database route to Caddy. PostgreSQL must never be exposed publicly. Access the database only via SSH tunnel or `kubectl port-forward`.
:::

**`livekit.yaml`** — LiveKit server configuration. Update the TURN domain and generate new API keys:

```bash
# Generate new API keys
docker run --rm livekit/generate
```

:::warning
Generate unique API keys for production. Never reuse development keys.
:::

**`redis.conf`** — Redis configuration. The default binds to localhost only, which is correct for production.

### 5.3 Start the Stack

```bash
cd ~/STELLA_livekit
docker compose -p livekit-prod up -d
```

Verify all three containers are running:

```bash
docker ps
```

You should see exactly three containers: Caddy, LiveKit, and Redis. All use `network_mode: host`, meaning they share the host's network namespace directly.

:::tip
Always use the `-p` (project name) flag with docker compose to avoid conflicts between environments. Use `livekit-prod` for production and `livekit-dev` for development.
:::

## 6. DNS Configuration

Create A records pointing to your server's public IP:

| Record | Type | Value |
|--------|------|-------|
| `frontend.yourdomain.com` | A | `<your-public-ip>` |
| `backend.yourdomain.com` | A | `<your-public-ip>` |
| `livekit.yourdomain.com` | A | `<your-public-ip>` |
| `livekit-v1.yourdomain.com` | A | `<your-public-ip>` |
| `livekit-turn.yourdomain.com` | A | `<your-public-ip>` |

Caddy will automatically obtain TLS certificates once DNS propagates and ports 80/443 are reachable.

## 7. Firewall / Security Group Rules

Open the following inbound ports:

| Port | Protocol | Purpose |
|------|----------|---------|
| 22 | TCP | SSH |
| 80 | TCP | HTTP (ACME/Let's Encrypt certificate challenges) |
| 443 | TCP | HTTPS (all web traffic + WebSocket) |
| 7881 | TCP | LiveKit WebRTC signaling |
| 3478 | UDP | TURN NAT traversal |
| 50000-60000 | UDP | WebRTC media streams |

## 8. STELLA Application Deployment

Once the infrastructure is running, deploy the STELLA application to K3s.

### 8.1 Clone and Configure

```bash
git clone <your-repo-url> ~/stella_backend
cd ~/stella_backend
```

### 8.2 Run the Setup Wizard

The setup wizard configures all required environment variables (database credentials, LiveKit keys, API keys, GPU settings, etc.):

```bash
./scripts/start-k8s.sh --setup --production
```

### Sharing the machine with other software

STELLA normally expects a server of its own: a deploy removes all untagged Docker images and old build cache, and changes the NVIDIA container settings. If other software, such as a language model server, runs on the same machine, set two values in `.env` before the first deploy:

```bash
SHARED_HOST=true          # leave the other software's images and settings alone
SPEECH_GPU_UUID=GPU-...   # the GPU for speech; IDs: nvidia-smi -L
```

With `SHARED_HOST=true` a deploy:

- removes only images STELLA built. Untagged leftovers of agent images, which the backend builds while STELLA runs, stay and slowly fill the disk. List them with `docker images --filter dangling=true`
- does not trim Docker's build cache, only shows its size. To shrink it yourself: `docker buildx prune`
- does not move or restart Docker, even with `STELLA_DATA_ROOT` set (K3s and the volumes still go there)
- does not install, reconfigure or restart anything of NVIDIA's. Install `nvidia-container-toolkit` 1.18 or newer yourself; its default mode keeps the GPU in running pods across a `systemctl daemon-reload`

K3s itself still changes the machine's network rules and uses ports 6443 and 10250. Check that nothing else needs them.

### 8.3 Deploy

```bash
./scripts/start-k8s.sh --production
```

This will:
1. Build all Docker images (backend, frontend, STT, TTS, agents)
2. Import images into K3s containerd
3. Apply Kubernetes manifests to the `ai-agents` namespace
4. Wait for all pods to become ready (the backend gets up to 600 s, since it runs its database migrations first)
5. Clean up: remove the image generation that has just aged out and any untagged Docker images, and trim the build cache
6. Hand the port-forwards to systemd and start the health check (below)

**Port-forwards are system services (since 2.3.0).** Caddy reaches STELLA on `127.0.0.1:8080` (frontend) and `127.0.0.1:3000` (backend), which are `kubectl port-forward`s into the cluster. A `--production` deploy on Linux installs one systemd unit for each: `stella-ai-agents-port-forward-frontend`, `-backend` and `-postgres` (the database stays on loopback, for SSH tunnels). They start on boot, restart whenever kubectl exits, and don't depend on the shell that ran the deploy or on any git checkout. Before 2.3.0 they were loops started from the deploy's shell, so a reboot left the site down until the next deploy. The deploy needs passwordless `sudo` for this; without it, it falls back to the old loops and says so. `./scripts/start-k8s.sh --stop` stops the units and keeps them off across a reboot until the next deploy.

**Health check.** The `stella-ai-agents-health.timer` runs every minute. If `:8080` or `:3000` doesn't answer, it restarts that forward. If one is still down on two runs in a row, it alerts once, and when everything answers again it says so once. While a deploy is running it stays quiet, since the pods are meant to be down; a deploy that died half-way stops silencing it after an hour. After a reboot its first run is 15 minutes in, since the pods take several minutes to start. The alert always goes to the journal (`journalctl -u stella-ai-agents-health`) and shows in `systemctl --failed`. Set `STELLA_ALERT_WEBHOOK_URL` in `.env.production` to have it posted to a Slack, Mattermost, Teams or Google Chat incoming webhook as well; the deploy writes it to `/etc/stella/ai-agents-health.env`, readable by root only.

```bash
systemctl status 'stella-ai-agents-*'          # forwards and health check
journalctl -u stella-ai-agents-health -n 20    # what the check saw
```

**Disk use (since 1.5.0).** Each deploy keeps two image generations of each Stella service: the one running and the one before it, for rollback. After a healthy rollout it removes the generation that has just aged out. Base images (postgres, LiveKit, Redis, CUDA) and agent images' `latest` and `cfg-*` tags are never touched. The build cache is trimmed towards 50 GB on every deploy, failed ones included, by removing entries older than a week and then older than a day. If it is still above 50 GB, the deploy prints a warning, as it does when the image disk is 85% full or more. Images from before 1.5.0 are not swept: the backlog shrinks by one generation per deploy.

### 8.4 Useful Commands

```bash
# List all pods
kubectl get pods -n ai-agents

# Stream pod logs
kubectl logs -f <pod-name> -n ai-agents

# Pod details and events
kubectl describe pod <pod-name> -n ai-agents

# Restart a deployment
kubectl rollout restart deployment/<name> -n ai-agents

# Check service endpoints
kubectl get svc -n ai-agents
```

## 9. Security Checklist

- [ ] **No nginx installed** — Caddy is the only reverse proxy
- [ ] PostgreSQL is **not** exposed via Caddy or any public route
- [ ] Database access is only available via SSH tunnel or `kubectl port-forward`
- [ ] Unique LiveKit API keys generated for production
- [ ] SSH access restricted to known IPs (if possible)
- [ ] TLS 1.2+ only (Caddy enforces this by default)
- [ ] No unnecessary Docker containers running (`docker ps` shows only expected services)
- [ ] Docker data stored on external volume, not root disk
- [ ] Only one docker compose project running per server (no duplicate deployments)

## 10. Troubleshooting

### Containers won't start (port conflict)

Check what's already using a port:

```bash
sudo ss -tlnp | grep :<port>
```

If an old deployment is running, stop it before starting the new one. Always use explicit project names with docker compose (`-p` flag) to avoid conflicts between environments.

### Multiple deployments fighting over ports

If you see duplicate containers (e.g., two Caddy or two Redis instances), you likely have more than one docker compose project running. Stop all livekit-related containers and start fresh:

```bash
docker stop $(docker ps -q --filter "name=livekit")
docker rm $(docker ps -aq --filter "name=livekit")
cd ~/STELLA_livekit
docker compose -p livekit-prod up -d
```

### Ghost containers that won't delete

If `docker rm` fails with "No such container":

```bash
sudo systemctl stop docker.socket docker
sudo find /var/lib/docker/containers -name "<container-id>*" -exec rm -rf {} +
sudo systemctl start docker
```

### Agent pods fail with "sudo: not found"

The K3s binary and containerd socket must be mounted into the session-management-server pod. This is handled automatically by the K8s manifests. If you see this error, redeploy:

```bash
./scripts/start-k8s.sh --production --rebuild
```

### Redis or LiveKit restart-looping

Usually a port conflict. With `network_mode: host`, all containers share the host's ports. Ensure only one instance of each service is running:

```bash
docker ps | grep -E "redis|livekit"
```

### TLS certificates not provisioning

Caddy needs ports 80 and 443 reachable from the internet, and DNS records must resolve to your server's public IP. Verify:

```bash
# Check Caddy logs for ACME errors
docker logs livekit-prod-caddy-1

# Verify DNS resolution
dig frontend.yourdomain.com
```

### GPU not detected

Verify the NVIDIA drivers and container toolkit are installed:

```bash
nvidia-smi
docker run --rm --gpus all nvidia/cuda:12.0-base nvidia-smi
```

### GPU gone from running pods: "Failed to initialize NVML: Unknown Error"

`nvidia-smi` works on the host, but inside the STT or TTS pod it prints `Failed to initialize NVML: Unknown Error`, and the services fall back to CPU or fail. It usually starts right after a `systemctl daemon-reload`, which unattended-upgrades also runs.

The cause is the NVIDIA Container Toolkit's legacy mode under K3s with the systemd cgroup driver: a reload takes the GPU devices away from containers that are already running. In CDI mode the devices are in each container's own spec, and a reload leaves them alone.

The deploy script sets CDI mode by itself (not with [`SHARED_HOST=true`](#sharing-the-machine-with-other-software)): it writes the device list with `nvidia-ctk cdi generate` to `/var/run/cdi/nvidia.yaml`, moves an old `/etc/cdi/nvidia.yaml` aside, sets `mode = "cdi"` in `/etc/nvidia-container-runtime/config.toml`, restarts K3s once and recreates the pods. It also enables the toolkit's `nvidia-cdi-refresh` units: `/var/run` is cleared at every boot, and `nvidia-cdi-refresh.service` writes the spec again at boot, while `nvidia-cdi-refresh.path` rewrites it when the driver changes. If the spec can't be written and none exists, the deploy switches back to legacy mode so the GPU pods can still start. Check the result:

```bash
grep -E '^\s*mode' /etc/nvidia-container-runtime/config.toml   # mode = "cdi"
sudo nvidia-ctk cdi list                                         # nvidia.com/gpu=all and one per GPU
systemctl is-enabled nvidia-cdi-refresh.service nvidia-cdi-refresh.path   # enabled, enabled
kubectl -n ai-agents exec deploy/stt-service -c stt-service -- nvidia-smi -L
```

If the deploy warns that `nvidia-ctk could not write a CDI spec`, the server stays in legacy mode. Some drivers make `nvidia-ctk cdi generate` crash (driver 565.57.01 with toolkit 1.19.1 aborts with `free(): invalid pointer`). Then:

- **Right away:** restart the GPU pods to give them the GPU back: `kubectl -n ai-agents rollout restart deploy/stt-service deploy/tts-service deploy/session-management-server`.
- **For good:** upgrade the driver (580 works) and redeploy, so the script can switch to CDI mode.

Keep only one NVIDIA spec across `/etc/cdi` and `/var/run/cdi`: an older copy names the same devices, possibly with an older driver's files.

### STT service shows "unknown" status

The Whisper large-v3 model (~3GB) takes a few minutes to load into GPU memory on first startup. Check the logs:

```bash
kubectl logs -n ai-agents -l app=stt-service --tail=20
```

Wait for the `Model loaded successfully` message before expecting the service to respond.

### PVC resize errors

If you see `persistentvolumeclaims is forbidden: only dynamically provisioned pvc can be resized`, the PVC was created with a different storage size. Either match the manifest to the existing size, or delete and recreate:

```bash
kubectl delete pvc <pvc-name> -n ai-agents
./scripts/start-k8s.sh --production
```

Note: Deleting a model PVC will trigger a re-download of the models on next startup.

### Checking which process owns a port

If something unexpected is running on a port, check if it's a host process or a container:

```bash
# Find the PID
sudo ss -tlnp | grep :<port>

# Check if it's a container process
cat /proc/<PID>/cgroup
```

If the cgroup output contains a Docker container ID, the process is running inside a container, even though it appears as a host process (this is expected with `network_mode: host`).

## See Also

- [Kubernetes Architecture](./kubernetes.md)
- [Production Checklist](./production-checklist.md)
- [LiveKit Production](../integration/livekit-production.md)
- [Monitoring](./monitoring.md)
