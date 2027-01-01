---
title: Run Uniffy behind a reverse proxy
description: Configure Cloudflare, a load balancer, or a web application firewall in front of Uniffy. Covers DNS, TLS, streaming, WebSockets, and client addresses.
sidebar:
  label: Reverse Proxies
  order: 4
---

This page describes what a proxy, load balancer or web application firewall in front of Uniffy must support, and how to configure Cloudflare.

## Requirements

A load balancer that forwards TCP connections without changing them (layer 4) needs no special configuration.

A proxy that terminates TLS (layer 7) must:

- Support WebSockets. Live editing uses one.
- Forward responses without buffering. Agent answers are streamed.
- Allow long idle times on `/api`. A stream can be silent for several minutes.
- Leave page content unchanged. The content security policy of Uniffy blocks scripts that a proxy adds.
- Send no browser challenges on `/api`. The mobile app cannot solve them.
- Forward the client address. See [Client addresses](#client-addresses).

A proxy that terminates TLS can read all traffic, including messages, files and passwords.

Call media does not pass through an HTTP proxy. It uses port 443/udp and goes directly to the server. See [Calls](/docs/deployment/calls/).

## Cloudflare

:::caution
We do not recommend the Cloudflare proxy. In proxied mode Cloudflare decrypts every request and can read all content of your deployment. Use the mode **DNS only** to avoid this.
:::

The following settings are required if you use the proxy. All other settings can keep their defaults.

### DNS records

- `uniffy.example.com`, the app: DNS only is recommended. Proxied works.
- `calls.example.com`, the calls hostname: DNS only. Proxied breaks calls.
- `turn.example.com`, the TLS hostname for calls, if you use one: DNS only.

With the proxy on, calls need their own hostname. On Kubernetes, set `calls.hostname`. On a virtual machine, use the installer option:

```bash
sudo bash uniffy-k3s.sh install \
  --hostname uniffy.example.com \
  --calls-hostname calls.example.com \
  --acme-email admin@example.com
```

The record for calls makes the address of your server public. If the address must stay hidden, give calls their own public address.

### TLS mode

Use **Full (strict)**. Flexible mode is not supported, because it sends unencrypted HTTP to your server and secure cookies require TLS.

### Page modifications

Turn off Rocket Loader, email obfuscation, Zaraz and all other features that change HTML. If they are on, the browser console reports content security policy errors and the app does not load correctly.

### Bot protection

Exclude `/api` from Bot Fight Mode, managed challenges and Under Attack mode. Uniffy applies its own rate limits per IP address.

Managed rules of the web application firewall can stay on. They sometimes block requests that contain code or Markdown. If this happens, add an exception for the reported rule on `/api`.

### Limits and caching

- File uploads are sent in parts of up to 50 MB, which is below the 100 MB limit of the free plan.
- Do not create a cache rule that includes `/api`.
- Cloudflare closes a request if the first byte takes longer than 100 seconds. Uniffy streams start earlier, but your own integrations can reach this limit.

## Client addresses

Behind a proxy, the Gateway sees the address of the proxy instead of the address of the client. This affects the audit log, rate limits and the operator API.

**Audit log and rate limits.** Set `UNIFFY_TRUSTED_PROXY_HOPS` to the number of proxies in front of the backend. With Cloudflare and a Gateway this is `2`. See [Client addresses](/docs/deployment/configure/#client-addresses).

**Operator API.** The [allowlist for the operator API](/docs/deployment/hardening/) uses the address that the Gateway sees. Configure the Gateway to trust one forwarded hop. First make sure that your server accepts connections only from Cloudflare. Otherwise a client can connect directly and send a forged address. As a second barrier, add a Cloudflare rule that blocks `/api/superadmin.v1.` for all addresses outside your VPN.

**Proxies that terminate TCP.** If the proxy does not send HTTP headers with the client address, turn on the PROXY protocol on the proxy and on the Gateway.

## Troubleshooting

If a problem affects only people behind the proxy, connect to the Gateway without the proxy and compare. Then check these points:

- **Agent answers appear all at once.** The proxy buffers responses.
- **Live editing disconnects or shows Saving unavailable.** The proxy blocks WebSockets or closes idle connections. See [Close codes](/docs/deployment/valkey/#close-codes).
- **The app loads without styles or does not start.** The proxy changes HTML.
- **The mobile app cannot connect.** The proxy sends browser challenges on `/api`.
- **Calls do not connect.** The calls hostname is proxied.
