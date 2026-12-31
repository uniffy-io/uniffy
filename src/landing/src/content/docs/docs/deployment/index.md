---
title: Self host Uniffy
description: Deploy Uniffy on a virtual machine or a Kubernetes cluster. Find installation, configuration, operations, and security guides for self hosted deployments.
sidebar:
  label: Overview
  order: 0
---

Uniffy runs on Kubernetes. You can install it on a single virtual machine or add it to a cluster you already operate. Both methods install the same release with the same features.

## Installation methods

**[Virtual machine](/docs/deployment/install-k3s/).** An installer sets up k3s, the data stores and Uniffy on one Ubuntu server. Choose this method if you do not run Kubernetes yet.

**[Kubernetes](/docs/deployment/install-kubernetes/).** A Helm chart installs Uniffy into one namespace of your cluster. You provide a Gateway, PostgreSQL, S3 compatible object storage and Meilisearch. For small installations, the chart can run the data stores itself.

## Components

A deployment consists of these parts:

- The backend, which serves the API.
- Three groups of workers for background jobs, agents and media.
- The browser app.
- PostgreSQL, object storage, Meilisearch and Valkey for data.
- LiveKit for calls. This part is optional.

[Architecture](/docs/deployment/system-architecture/) describes each part, its ports and how it scales.

## Releases

Every release includes a **pinset**. It lists the chart version, the image digests and the component versions that were tested together. Install and upgrade from the pinset to run a tested combination.

The pinset and all images are signed. [Release signatures](/docs/deployment/verify/) explains how to check them.

## Internet access

Uniffy sends no telemetry and does not check for updates. It can run on a network without internet access. The VM installer accepts an offline bundle, and the cluster method includes a script that copies all images into a private registry.

Features that you connect to outside services, such as mail, calendar sync and hosted AI providers, need access to those services.

## Guides

**Installation**

- [Virtual machine](/docs/deployment/install-k3s/)
- [Kubernetes](/docs/deployment/install-kubernetes/)
- [Calls](/docs/deployment/calls/)
- [Reverse proxies](/docs/deployment/edges/)

**Configuration**

- [Environment variables](/docs/deployment/configure/)
- [PostgreSQL](/docs/deployment/postgresql/)
- [Valkey and live editing](/docs/deployment/valkey/)
- [Video processing](/docs/deployment/video-processing/)
- [Calendar sync](/docs/deployment/calendar-sync/)

**Operations**

- [Upgrades](/docs/deployment/upgrades/)
- [Backups and restore](/docs/deployment/backups/)
- [Admins and operators](/docs/deployment/admins-and-operators/)
- [Account deletion](/docs/deployment/account-deletion/)
- [Account recovery](/docs/deployment/recovery/)

**Security**

- [Operator API](/docs/deployment/hardening/)
- [Release signatures](/docs/deployment/verify/)

**Reference**

- [Architecture](/docs/deployment/system-architecture/)
- [Licensing](/docs/deployment/licensing/)
