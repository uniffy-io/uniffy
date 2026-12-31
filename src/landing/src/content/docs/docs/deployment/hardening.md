---
title: Restrict the operator API
description: Limit access to the platform operator API and the metrics of self hosted Uniffy to your private network. Covers Envoy Gateway, other Gateways, and verification.
sidebar:
  label: Operator API
  order: 15
---

The platform pages use an API that manages all organizations and accounts of the deployment. All its requests start with `/api/superadmin.v1.`. By default this path is reachable from the internet and protected by sign in and two factor authentication.

We recommend that you allow access only from your private network or VPN. The admin pages of organizations and the approval of support sessions use other paths and continue to work.

## Envoy Gateway

This includes the VM install. Set the allowed networks in the values file:

```yaml
operatorApi:
  allowedCIDRs:
    - 10.0.0.0/8        # your private range or VPN subnet
```

Apply the change with `helm upgrade`, or with `sudo uniffy-k3s upgrade` on a virtual machine.

The chart creates a `SecurityPolicy` for the operator path. Requests from other addresses receive the status 403 and do not reach the backend.

## Other Gateways

`operatorApi.allowedCIDRs` works only with Envoy Gateway. With another Gateway, leave it empty and create a rule with the functions of that Gateway. The rule must refuse all requests whose path starts with `/api/superadmin.v1.`, except from your private network.

A `PathPrefix` match of the Gateway API does not work here, because it compares complete path segments. Use a regular expression:

```text
/api/superadmin\.v1\..*
```

## Verify the restriction

Run this command from an address outside the allowed networks:

```bash
curl -i -X POST https://uniffy.example.com/api/superadmin.v1.SystemOrganizationsService/ListOrganizations
```

The response must have the status 403.

Run it again from an allowed address. The status must now differ from 403, because the request reaches the backend, which reports that you are not signed in.

## Client addresses

The rule compares the address that the Gateway sees.

- If clients connect directly to the Gateway, no further configuration is needed.
- If a load balancer in front of it replaces the client address, turn on the PROXY protocol on both.
- If a proxy sends `X-Forwarded-For`, configure how many proxies the Gateway trusts. If this number is too high, clients can forge their address. If it is too low, the rule blocks your own network.

Repeat the verification after each change of the network. See [Reverse proxies](/docs/deployment/edges/#client-addresses) for Cloudflare.

`UNIFFY_TRUSTED_PROXY_HOPS` does not affect this rule. It applies only to the audit log and the rate limits of the app.

## Platform pages

Blocking the path `/platform` does not protect the platform pages, because the browser app loads them without a separate request. Only the rule for the API restricts access.

## Metrics

The backend serves metrics on `/metrics` without authentication. The chart does not create a public route for this path. If you write your own routes, do not include it.
