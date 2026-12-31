---
title: Install Uniffy on a virtual machine
description: Install Uniffy on an Ubuntu server with the k3s installer. Covers requirements, server size, certificates, settings, and checks after installation.
sidebar:
  label: Virtual Machine
  order: 1
---

The installer sets up a complete Uniffy deployment on one Ubuntu server. It installs k3s, a Gateway, PostgreSQL, Meilisearch, object storage, Valkey, LiveKit and Uniffy.

To use a cluster you already operate, see [Kubernetes](/docs/deployment/install-kubernetes/).

## Requirements

- A new server with Ubuntu 22.04 or later.
- At least 4 vCPU, 8 GB of RAM and 60 GB of SSD storage. See [Server size](#server-size).
- A DNS A record that points your hostname at the server, for example `uniffy.example.com`.
- These ports open to your users:
  - 80/tcp for certificate requests and the redirect to HTTPS.
  - 443/tcp for the app.
  - 443/udp for calls.

Many firewalls have separate rules for TCP and UDP. Check that 443 is open for both.

Two more things are optional. An SMTP account lets Uniffy send invitations and password resets. A TLS certificate of your own replaces the free one from Let's Encrypt.

## Install

1. Download the installer:

   ```bash
   curl -fsSLO https://github.com/uniffy-io/uniffy/releases/latest/download/uniffy-k3s.sh
   ```

2. Run it with your hostname and an email address for Let's Encrypt:

   ```bash
   sudo bash uniffy-k3s.sh install \
     --hostname uniffy.example.com \
     --acme-email admin@example.com
   ```

3. Back up the master key with the command that the installer prints. Store the copy outside the server. Stored secrets cannot be decrypted without this key.

4. Open the printed address, sign in with the printed admin account and change its password.

You can run the installer again at any time. It skips the steps that are already complete.

### Use your own certificate

Replace `--acme-email` with the certificate and its key:

```bash
sudo bash uniffy-k3s.sh install \
  --hostname uniffy.example.com \
  --tls-cert ./fullchain.pem --tls-key ./private.key
```

The certificate file must contain the full chain, which is the server certificate followed by the intermediate certificates. Without the intermediates, phones and some browsers refuse the connection.

### What the installer does

1. Checks CPU, memory, disk, the DNS record, and that ports 80 and 443 are free.
2. Installs k3s without its bundled ingress controller.
3. Installs Envoy Gateway and CloudNativePG, and cert-manager if you use Let's Encrypt.
4. Generates all secrets and stores them in the cluster.
5. Installs the data stores and Uniffy from the release pinset, with one replica of each part.
6. Waits until everything is healthy and prints the address and the admin account.

## Verify the installation

1. Sign in from another computer.
2. Upload a file and open it.
3. Start a call with a person on another network, such as a phone on mobile data.

If the app works but calls do not connect, port 443/udp is usually closed. [Calls](/docs/deployment/calls/#troubleshooting) lists other causes.

## Settings

The settings of the deployment are in `/etc/uniffy/values.yaml`. Apply a change with:

```bash
sudo uniffy-k3s upgrade
```

This command also installs the newest release. If the newest release is already installed, it only applies your settings.

Mail, organization defaults and members are managed in the admin pages. See the [Administration Guide](/docs/administration/).

### Calls

Calls are on by default and use port 443/udp of the server. Two installer options cover special networks:

- `--turn-hostname turn.example.com` lets people join from networks that block UDP. It needs a DNS record and opens no additional port.
- `--calls-hostname calls.example.com` gives calls their own hostname. It is required when the app is behind the Cloudflare proxy.

If the server is behind an office router, see [Servers behind a router](/docs/deployment/calls/#servers-behind-a-router).

## Server size

Use the size of your team as a starting point. These values are estimates and have not been load tested. They assume notes, tasks, chat, documents, occasional video uploads, small calls and an external AI provider.

| Team size | vCPU | RAM |
|---|---|---|
| 1 to 20 people | 4 | 8 GB |
| 21 to 100 people | 8 | 16 GB |
| 101 to 200 people | 8 to 16 | 16 to 32 GB |

The values cover the whole server, including the data stores, k3s and the operating system. Add CPU and memory if video conversions, large imports and calls often happen at the same time. An AI model on the same server needs its own resources.

**Video.** One media worker is enough to start. Videos that it cannot convert immediately wait in a queue. Add a second media worker only if conversions wait too long and the server has spare CPU. See [Video processing](/docs/deployment/video-processing/).

**Calls.** Large meetings with many cameras need CPU and network bandwidth. The [LiveKit benchmarks](https://docs.livekit.io/transport/self-hosting/benchmark/) show typical values.

**Disk.** Plan space for uploaded files, older file versions, playback copies of videos, the database, search indexes, container images and logs. Keep 16 GiB free for each media worker. Use SSD storage, because the database depends on [disk speed](https://docs.k3s.io/installation/requirements#disks).

Increase the size when you see high CPU load, low memory, slow responses or long job queues.

## Backups

Configure continuous database backups to a bucket outside the server before your team starts to work. See [Backups and restore](/docs/deployment/backups/).

The upgrade command keeps local database dumps in `/var/backups/uniffy/`. They are on the same disk as the database and do not replace a backup.

## Renew your own certificate

Run this command with the new files:

```bash
sudo bash uniffy-k3s.sh tls-update --tls-cert ./new-fullchain.pem --tls-key ./private.key
```

The installer and the upgrade command print a warning 30 days before the certificate expires. Certificates from Let's Encrypt renew automatically.

## Upgrade

```bash
sudo uniffy-k3s upgrade
```

The command creates a database dump first. Expect about one minute of downtime. See [Upgrades](/docs/deployment/upgrades/).

## Troubleshooting

### The installer stops at the certificate

The DNS record usually does not point at the server yet. Wait until it does and run the same command again.

### The installer stops at another step

Fix the reported problem and run the same command again. Completed steps are skipped.

## Limits of a single server

If the server fails, Uniffy is unavailable until you restore it. To run services on several machines, use the [Kubernetes](/docs/deployment/install-kubernetes/) method with redundant data stores.
