---
title: Verify Uniffy release signatures
description: Verify Uniffy release manifests and container images with cosign. Inspect software bills of materials and enforce signature checks in Kubernetes.
sidebar:
  label: Release Signatures
  order: 16
---

Every Uniffy release is signed. This page shows how to check the signatures before you install, and how to enforce the check in a cluster. You do not need a GitHub account.

## Contents of a release

A release on GitHub contains:

- `images.txt`, the pinset. It lists every image with its digest.
- `images.txt.sigstore.json`, the signature of the pinset.
- One software bill of materials (SBOM) in the SPDX JSON format for each image and architecture.

These images are published under `ghcr.io/uniffy-io`:

| Image | Processes | Platforms |
|---|---|---|
| `uniffy` | Backend, core worker, egress worker | `linux/amd64`, `linux/arm64` |
| `uniffy-media-worker` | Media worker, with FFmpeg and ffprobe | `linux/amd64`, `linux/arm64` |
| `uniffy-frontend` | Browser app | `linux/amd64`, `linux/arm64` |

Each digest covers both architectures. The signatures and SBOMs are stored in the registry next to the images. The signatures are also recorded in the public Sigstore transparency log.

## Requirements

Install [cosign](https://github.com/sigstore/cosign) 3.0 or later. Earlier versions cannot read the signature format.

Uniffy uses keyless signing. The certificate contains the identity of the workflow that built the release. Set the expected values:

```bash
export COSIGN_ISSUER=https://token.actions.githubusercontent.com
export COSIGN_IDENTITY='^https://github.com/uniffy-io/uniffy/\.github/workflows/release\.yml@refs/tags/v'
```

The identity is a regular expression that matches the release workflow of every version.

## Verify the pinset

Download `images.txt` and `images.txt.sigstore.json` from the release and run:

```bash
cosign verify-blob images.txt --bundle images.txt.sigstore.json \
  --certificate-oidc-issuer "$COSIGN_ISSUER" \
  --certificate-identity-regexp "$COSIGN_IDENTITY"
```

If the command succeeds, the digests in `images.txt` are the published ones. Use them in your values files and scripts.

## Verify an image

Use a digest from the verified `images.txt`:

```bash
cosign verify ghcr.io/uniffy-io/uniffy@sha256:... \
  --certificate-oidc-issuer "$COSIGN_ISSUER" \
  --certificate-identity-regexp "$COSIGN_IDENTITY"
```

Repeat the command for `uniffy-media-worker` and `uniffy-frontend`. Always verify digests, because a tag can be moved to another image.

## Read the SBOM

The SBOM is signed and belongs to the digest of the image. This command verifies it and saves its content:

```bash
cosign verify-attestation --type spdxjson ghcr.io/uniffy-io/uniffy@sha256:... \
  --certificate-oidc-issuer "$COSIGN_ISSUER" \
  --certificate-identity-regexp "$COSIGN_IDENTITY" \
  | jq -r '.payload' | base64 -d | jq '.predicate' > uniffy.spdx.json
```

The result contains two documents, one for `linux/amd64` and one for `linux/arm64`. The field `name` shows the architecture. You can scan the documents with tools such as `trivy sbom` or `grype`.

## Verify with the GitHub CLI

As an alternative to cosign, the GitHub CLI checks the build provenance that the release workflow recorded:

```bash
gh attestation verify oci://ghcr.io/uniffy-io/uniffy:1.0.0 --owner uniffy-io
gh attestation verify images.txt --owner uniffy-io
```

## Enforce signatures in the cluster

An admission policy checks every pod when it starts. This example requires [Kyverno](https://kyverno.io) 1.19 or later. It refuses all images from `ghcr.io/uniffy-io` that are not signed by the release workflow or have no signed SBOM, and it replaces tags with the verified digest.

```yaml
apiVersion: policies.kyverno.io/v1
kind: ImageValidatingPolicy
metadata:
  name: uniffy-release-images
spec:
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [pods]
  matchImageReferences:
    - glob: "ghcr.io/uniffy-io/*"
  mutateDigest: true
  attestors:
    - name: release
      cosign:
        keyless:
          identities:
            - issuer: https://token.actions.githubusercontent.com
              subjectRegExp: "^https://github.com/uniffy-io/uniffy/\\.github/workflows/release\\.yml@refs/tags/v.*"
  attestations:
    - name: sbom
      intoto:
        type: https://spdx.dev/Document
  validations:
    - expression: >-
        images.containers.map(image, verifyImageSignatures(image, [attestors.release])).all(e, e > 0)
      message: image is not signed by the Uniffy release workflow
    - expression: >-
        images.containers.map(image, verifyAttestationSignatures(image, attestations.sbom, [attestors.release])).all(e, e > 0)
      message: image carries no signed SBOM
```

If you use a private registry, change `glob` to its path. If other workloads use images from the same path, limit the policy to the namespace of Uniffy with `matchConditions`.

## Private registries

The script `mirror.sh` copies the signatures and SBOMs together with the images. Use the same commands with the name of your registry, for example `registry.internal/uniffy/uniffy@sha256:...`.

## Verify without internet access

cosign needs the root certificates of Sigstore:

1. On a computer with internet access, run `cosign initialize`.
2. Copy the directory `~/.sigstore` to the isolated computer.

The signature files contain their entry of the transparency log, so no connection is needed.

## What a signature confirms

A valid signature confirms that the release workflow of the `uniffy-io/uniffy` repository built the image from a tagged commit, after all tests for this commit passed. An image from a stolen registry account or a manipulated mirror fails the check.

A signature does not confirm that the software has no defects. It also does not protect against a compromise of the Uniffy GitHub organization itself. All signatures are visible in the transparency log, so that unexpected releases can be detected.
