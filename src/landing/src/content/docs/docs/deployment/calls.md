---
title: Configure calls
description: Turn on audio and video calls in a self hosted Uniffy deployment. Configure the port, DNS, cloud load balancers, MetalLB, and access from networks that block UDP.
sidebar:
  label: Calls
  order: 3
---

Uniffy uses [LiveKit](https://livekit.io) for audio, video and screen sharing. LiveKit is part of the VM install and of the Helm chart. Uniffy works without it if you do not need calls.

## How calls connect

A call uses two connections:

- **Signaling** starts and controls the call. It uses HTTPS on the hostname of the app and passes through your Gateway.
- **Media** carries audio and video. It uses UDP port 443 and goes directly to LiveKit, not through your Gateway.

```text
Browser ── 443/tcp ──> Gateway ──> backend, LiveKit signaling
        ── 443/udp ──> LiveKit media
```

Browsers find the media port by hostname. By default this is the hostname of the app. If the app and calls have different public addresses, calls need a [separate hostname](#use-a-separate-hostname).

## Turn on calls

### Virtual machine

Calls are on by default. Open port 443/udp in the firewall of the server and in the firewall of your provider.

### Kubernetes

1. Add this to your values file and run `helm upgrade`:

   ```yaml
   calls:
     enabled: true
   ```

   The chart creates a Service of type `LoadBalancer` named `uniffy-livekit-media`.

2. Look up its external address:

   ```bash
   kubectl -n uniffy get service uniffy-livekit-media
   ```

3. Compare it with the public address of the app. If they differ, [use a separate hostname](#use-a-separate-hostname).

4. Open port 443/udp to that address.

5. [Test a call](#test-calls).

On k3s and behind a single router, the app and calls share one public address. With most cloud load balancers and with MetalLB, each Service has its own.

## Use a separate hostname

Use a separate hostname when the app and calls have different public addresses, or when the app is behind the Cloudflare proxy.

1. Create a DNS record, for example `calls.example.com`, that points at the address of the calls Service. The hostname does not need a certificate.

2. On Kubernetes, set the hostname in the values file:

   ```yaml
   calls:
     enabled: true
     hostname: calls.example.com
   ```

   On a virtual machine, add `--calls-hostname calls.example.com` to the installer command instead.

## Support networks that block UDP

Some companies, hotels and schools block UDP. People on these networks can use the app but cannot join calls. You can offer a second connection over TCP. Browsers use it only when UDP fails.

### TLS through the Gateway

This option works on most networks, because the traffic looks like HTTPS. It uses port 443/tcp of your Gateway and opens no additional port.

First create a DNS record, for example `turn.example.com`, that points at your Gateway.

**On a virtual machine**, run the installer with the additional option. It also requests the certificate.

```bash
sudo bash uniffy-k3s.sh install \
  --hostname uniffy.example.com \
  --turn-hostname turn.example.com \
  --acme-email admin@example.com
```

**On Kubernetes:**

1. Create a certificate for the hostname and store it in a Secret, for example `turn-tls`.

2. Add a TLS listener to your Gateway:

   ```yaml
   listeners:
     - name: turn
       port: 443   # 8443 for the bundled Traefik of k3s
       protocol: TLS
       hostname: turn.example.com
       tls: { mode: Terminate, certificateRefs: [{ name: turn-tls }] }
       allowedRoutes: { namespaces: { from: All } }
   ```

3. Set the hostname and the name of the listener in the values file:

   ```yaml
   calls:
     enabled: true
     tls:
       hostname: turn.example.com
       sectionName: turn
   ```

Browsers always connect to this hostname on port 443, so the Gateway must be reachable on that port.

### TCP port

If calls have their own public address, you can open a TCP port on it instead:

```yaml
calls:
  enabled: true
  hostname: calls.example.com
  media:
    tcpPort: 443
```

This option needs no certificate. Firewalls that inspect the traffic can still block it. It is not available when calls share the address of the Gateway, because the Gateway already uses 443/tcp.

## Platform configuration

### AWS EC2

Use the [VM install](/docs/deployment/install-k3s/) on an instance with an Elastic IP. Allow 80/tcp, 443/tcp and 443/udp in its security group.

### Amazon EKS

Calls need a Network Load Balancer, because an Application Load Balancer does not support UDP. Install the AWS Load Balancer Controller and use these values:

```yaml
calls:
  enabled: true
  hostname: calls.example.com
  media:
    tcpPort: 443
    annotations:
      service.beta.kubernetes.io/aws-load-balancer-type: external
      service.beta.kubernetes.io/aws-load-balancer-scheme: internet-facing
      service.beta.kubernetes.io/aws-load-balancer-nlb-target-type: ip
      service.beta.kubernetes.io/aws-load-balancer-enable-tcp-udp-listener: "true"
      service.beta.kubernetes.io/aws-load-balancer-attributes: load_balancing.cross_zone.enabled=true
```

Create a CNAME record for `calls.example.com` that points at the name of the load balancer. Keep `tcpPort`, because the load balancer uses it for its health check.

:::note
This configuration follows the AWS documentation. It has not been tested by the Uniffy team.
:::

### Other cloud providers

Set `calls.hostname` and point its DNS record at the load balancer of `uniffy-livekit-media`. Put provider specific settings into `calls.media.annotations`.

The load balancer must support UDP. If you also set `calls.media.tcpPort`, it must support UDP and TCP on one Service. If your provider does not offer UDP load balancers, use a [node port](#node-ports).

### MetalLB

MetalLB assigns one address to the Gateway and another one to calls.

If the addresses are public, set `calls.hostname` and create a DNS record for the calls address.

If the addresses are private and behind a router, forward 443/tcp to the Gateway address and 443/udp to the calls address. The app and calls then share the public address of the router. If people on the internal network resolve the hostname to an internal address, set `calls.hostname` as well, because the two internal addresses differ.

To assign a fixed address:

```yaml
calls:
  enabled: true
  hostname: calls.example.com
  media:
    annotations:
      metallb.io/loadBalancerIPs: 203.0.113.11
```

### Node ports

Use a node port if the cluster has no load balancer:

```yaml
calls:
  enabled: true
  hostname: calls.example.com
  media:
    type: NodePort
    udpPort: 30782
```

Point `calls.example.com` at one or more nodes and open the port. By default Kubernetes allows ports from 30000 to 32767. Some company networks block these ports.

### Servers behind a router

1. Point the DNS record of the app at the public address of the router.
2. Forward 443/tcp and 443/udp to the server.
3. Make the hostname reachable from the internal network. Either let your internal DNS server return the internal address of the server, or turn on NAT loopback in the router. Internal DNS is the better option.

If the public address changes, use a dynamic DNS service. Active calls end when the address changes. New calls work after the DNS record is updated.

Port forwarding does not work if your provider shares one public address between several customers (CGNAT). Request a public address, or run Uniffy on a hosted server.

### Private networks

If people reach Uniffy only through an internal network or a VPN, open 443/udp between them and the server. No other configuration is needed. Calls work without internet access.

### Cloudflare

The Cloudflare proxy does not forward call media. [Use a separate hostname](#use-a-separate-hostname) and set its DNS record to **DNS only**. The same applies to the hostname for TLS.

The DNS record makes the address of your server public. If the address must stay hidden, give calls their own public address.

## Share one address through the Gateway

If every Service in your cluster has its own address and you can use only one, route calls through the Gateway. The Gateway must accept HTTPS and UDP on the same port. This works with Envoy Gateway. Cilium 1.20 or later supports it according to its documentation, except in host network mode. NGINX Gateway Fabric, Kong and Traefik do not support it.

1. Turn off HTTP/3 on the Gateway, because it uses the same port.

2. Add a UDP listener to the Gateway:

   ```yaml
   listeners:
     - name: calls
       port: 443
       protocol: UDP
   ```

3. Use a Service without a load balancer:

   ```yaml
   calls:
     enabled: true
     media:
       type: ClusterIP
   ```

4. Create the route:

   ```yaml
   apiVersion: gateway.networking.k8s.io/v1
   kind: UDPRoute
   metadata: { name: uniffy-calls, namespace: uniffy }
   spec:
     parentRefs: [{ name: public, namespace: gateways, sectionName: calls }]
     rules: [{ backendRefs: [{ name: uniffy-livekit-media, port: 443 }] }]
   ```

A restart of the Gateway interrupts active calls.

## Run several LiveKit pods

By default the chart runs one LiveKit pod. When an upgrade replaces it, active calls are silent for about six seconds and then continue.

Set the pod network of your cluster to avoid this interruption and to run more than one pod:

```yaml
livekit:
  podCIDRs: [10.42.0.0/16]   # default of k3s
  replicas: 2
```

During an upgrade, the old pod then keeps running until its calls have ended.

A call always runs on one pod. More pods allow more calls at the same time, but not larger calls.

:::caution
This setting allows LiveKit to send media to any address in the pod network. The network rules of the chart block access to other pods, except to the cluster DNS. Use it only if your network plugin enforces `NetworkPolicy`.
:::

## Use your own servers

### TURN server

To send media through a TURN server that you operate, for example [coturn](https://github.com/coturn/coturn):

1. Set `calls.turn.urls` in the values file.
2. Add its shared secret to `uniffy-secret` as `UNIFFY_TURN_SHARED_SECRET`.
3. Allow the server to reach the LiveKit pods on 7882/udp. Add its namespace or address to `networkPolicy.callMedia.peers`.

This replaces `calls.hostname`, `calls.tls` and `calls.media.externalIP`.

### LiveKit server

To use a LiveKit server that you operate:

1. Set `livekit.enabled: false` and fill in `livekit.external`.
2. Add its API secret to `uniffy-secret` as `UNIFFY_LIVEKIT_API_SECRET`.
3. Add the webhook settings that `helm upgrade` prints to the LiveKit configuration.

If the server runs in another namespace, create a `ReferenceGrant` there for the route.

## Turn off calls

Set `calls.enabled: false`, which is the default of the chart. LiveKit is not installed and no additional port is used. The call button shows a message that calls are not set up.

## Test calls

On Kubernetes, run `helm test uniffy -n uniffy`. It checks whether the calls hostname leads to LiveKit.

Then make two calls:

1. Call a person on another network, for example on mobile data. This tests the public port.
2. Call a person on the internal network. This tests internal DNS or NAT loopback.

Turn on a camera and share a screen in both calls. A call between two tabs on the same computer does not test the network.

## Troubleshooting

### Nobody can join a call

Port 443/udp is closed, or the calls hostname leads to the wrong address. Run `helm test uniffy -n uniffy` and check the firewall of the server, the cloud provider and the router.

### People on the internal network cannot join

The router does not send traffic for its own public address back to the internal network. See [Servers behind a router](#servers-behind-a-router).

### People at some companies or hotels cannot join

Their network blocks UDP. See [Support networks that block UDP](#support-networks-that-block-udp).

### Chrome asks for access to the local network

The app has a public address and the calls hostname leads to an internal one. Let your internal DNS server return internal addresses for both hostnames.

### The calls Service has no external address

If `uniffy-livekit-media` stays in the state `pending`, another Service already uses the port on that address, or the cluster has no load balancer.
