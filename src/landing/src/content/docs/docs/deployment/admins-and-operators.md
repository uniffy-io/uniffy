---
title: Organization admins and platform operators
description: Understand the two admin roles in self hosted Uniffy, what each role can access, and how to set up the first accounts.
sidebar:
  label: Admins and Operators
  order: 12
---

Uniffy has two admin roles. An organization admin manages one organization. A platform operator manages the deployment. One person can have both roles.

## Organization admin

Organization admins manage members, roles, teams, groups, defaults, mail settings, agents and the audit log of one organization. Every organization has one **owner** and any number of admins. They work in the admin pages.

The role gives no access to private content of members. See [Access and privacy](/docs/administration/security/access-model/). The [Administration Guide](/docs/administration/) describes the tasks.

## Platform operator

Platform operators manage all organizations of the deployment. They work in the platform pages. Their tasks are:

- Create and suspend organizations.
- Manage user accounts, including [account deletion](/docs/deployment/account-deletion/).
- Configure system mail, server settings and encryption.
- Read the platform audit log.
- Reset two factor authentication.

Two factor authentication is required for this role by default. The API of the platform pages has its own path, so that you can [restrict it to your private network](/docs/deployment/hardening/).

## Access to content

Platform operators cannot read notes, files or messages of an organization in which they are not a member. If access is necessary, they request a **support session**. By default an owner or admin of the organization must approve it. They can end it at any time. The session is limited in time, and all actions are recorded in the audit log.

This also applies to self hosted deployments. [Support sessions](/docs/deployment/configure/#support-sessions) lists the settings.

## First setup

### With the setup page

If `UNIFFY_INITIAL_ADMIN_PASSWORD` is not set, the first visitor sees the page `/setup`. It creates the first account and the first organization. This account is platform operator and owner of the organization.

Everyone who can reach the server can complete this page. Complete it before you give others access. Afterwards it is no longer available.

Two factor authentication is not requested during setup. It is required at the next sign in.

### With environment variables

If `UNIFFY_INITIAL_ADMIN_PASSWORD` is set, Uniffy creates the first account and the first organization at the first start. The setup page is not shown. See [Initial setup and registration](/docs/deployment/configure/#initial-setup-and-registration).

### Invite members

After the setup, invite people to the organization. Keep public registration off.

## Use one or two accounts

**One account** for both roles is sufficient for a small team where one person manages everything. The setup page always creates one account. With environment variables, leave `UNIFFY_INITIAL_PLATFORM_ADMIN_EMAIL` empty.

**Two accounts** are recommended for companies in which the IT department runs the servers. The operator account is then used only for administration and can be limited to the VPN. Set `UNIFFY_INITIAL_PLATFORM_ADMIN_EMAIL` to a different address.

To change from one account to two, create a second account, make it a platform operator in the platform pages, and remove the operator role from the first account.
