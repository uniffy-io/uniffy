---
title: Organization admins and platform operators
description: Understand Uniffy's organization admin and platform operator roles. Learn their access boundaries, when to use separate accounts, and how to delete an account on request.
sidebar:
  label: Admins and Operators
  order: 8
---

Uniffy has two different admin jobs, and running your own deployment means you probably hold both. This page says what each job is, where the wall between them stands, and how to set up your own accounts so the wall protects you too.

## The org admin

An org admin runs one organization: members and their roles, teams and groups, workspace defaults, the audit log, mail settings, agents. Every organization has one **owner** and any number of admins, and the whole surface lives in the admin pages.

The role carries no access to member content. A member's private note stays private, does not appear in the admin's search, and promoting yourself changes nothing. The [Administration Guide](/docs/administration/) covers the job in full, and [Access and privacy](/docs/administration/security/access-model/) covers that boundary, because it surprises people coming from other tools.

On the hosted cloud, this is the only admin job a customer ever holds.

## The platform operator

The platform operator runs the deployment itself, across every organization on it: creating and suspending organizations, the cross tenant user directory, system mail, system configuration, deployment encryption, the platform audit feed, and operator two factor resets. It is a flag on a user account, the platform pages are its surface, and two factor authentication is required for it by default.

Its entire API lives under one path prefix, which makes [Harden the Edge](/docs/deployment/hardening/) a one value job. Lock that prefix to your private network and the operator surface is off the internet.

On the hosted cloud, we hold this role. On your deployment, you do.

That includes requests to be forgotten. [Deleting someone's account](#deleting-someones-account) covers them.

## The wall between them

The platform operator has no access to tenant content, including notes, files, and chat. The only path in is a **support session**. The operator requests access to one organization and the org owner approves it. The session is time bound, every action under it is audit logged, and the owner can watch it live and revoke it.

Self hosted runs the same code, and the wall is worth honoring on your own deployment for the same reasons: a compromised operator account is an infrastructure breach but not a content breach, a curious admin leaves a trail instead of a silence, and when someone asks "who can read our documents", the answer is a short list that does not include "whoever runs the servers".

## Deleting someone's account

Anyone can delete their own account from settings. A person who cannot sign in will write to you instead. Make sure the account is theirs, then schedule the deletion from the user list in the platform pages.

It runs the same erasure, with the same grace period unless you skip it, and you can cancel it until the erasure starts. Someone who only forgot their password needs none of this. The reset link works even while a deletion is pending.

A deletion you schedule for an account that can still sign in works like one the person made. If they sign in during the grace period, they can restore it. When the deletion must be final, deactivate the account first.

Skipping the grace period asks for your own password, and your verification code if you use two factor authentication, because nothing undoes that erasure. It is final for organizations too. An organization where the person is the only member is erased with them within the hour. It does not get the 30 days of restore time that an organization deleted on its own keeps.

An organization that manages its members through an external directory decides who has an account in it. While someone is an active member of one, neither they nor you can schedule their deletion. An administrator of that organization removes them in the directory first.

### When the person owns an organization

An owner cannot be deleted while other people work in the organization. Transfer the ownership first, then schedule the deletion.

You do that from the organization in the platform pages. The new owner has to be an active member with a working account, and it cannot be your own account. The transfer asks for your password, and your code if you use one. It works for a suspended organization as well, but not for a deleted one.

Every previous owner stays on as an admin. The new owner gets a mail that says a platform operator did this. Your written reason lands in the organization's own audit log, where its admins can read it, so write it for them. It stays there after the old owner's account is erased, so leave their name out. The transfer gives you no access to anything in the organization.

### Legal holds

Sometimes you must keep data that a person asked you to erase. A court case is the usual reason. Place a **legal hold** on the scheduled deletion, with a written reason.

A held erasure does not start, however long ago its date passed. The account stays locked, no reminder goes out, and it never counts as overdue. You can place a hold after the date too, as long as the erasure has not started. You cannot hold or release the deletion of your own account.

Nobody tells the person. Whether you have to is a question for your lawyer.

They can still restore the account by signing in until the original date. That keeps the data, so the hold has nothing to do for now. It is not gone. If they ask for a deletion again, the new one is on hold from its first minute. Only an operator ends a hold, by releasing it or by cancelling the deletion.

Releasing a hold before the date changes nothing about the date. Releasing it afterwards starts the erasure at once.

A hold survives a restore of the database, because Uniffy also records it in the [deletion ledger](/docs/deployment/backups/#deleted-accounts-after-a-restore). Your written reason does not go there, since it may name people. Keep the reason in your own files too.

Once the account is erased, your reasons for the deletion and the hold leave the audit log with everything else that describes the person. What stays is that it happened, when, and which operator did it.

### When an erasure does not finish

The core worker erases due accounts every hour. Password, two factor setup and sessions go first, then the person's work in each organization, then the profile. When one step fails, the steps that do not depend on it still run. The next hourly run picks up what is left. Nothing starts over.

The user list in the platform pages shows how each scheduled deletion is doing. One day after its date it reads **Erasure overdue**. You also see how often it was tried and what failed last. A half erased account can already show an address like `erased-1f2e@erased.invalid` next to the real name. It is not finished until the list says erased.

The last failure reads as the step and the kind of error, for example `audit: TimeoutError`. It never quotes the error itself, because that text could hold someone's data. The core worker log has the same step with the id of the deletion.

| Last failure | What it means |
|---|---|
| `organization:<id>:purge: PurgeNotReadyError` | Not a failure. The organization's billing has to end first. The next run asks again. The list reads **Waits for billing**. Only a deployment with billing connected can show it. |
| `organization:<id>:mention_labels: MentionScrubIncompleteError` | Live edits could not be read. Check that the core worker reaches Valkey. |
| `cancellation_check`, `ledger` or `avatar` with any error | The file bucket did not answer. Check object storage and its credentials. |
| Any step with `TimeoutError` | The step ran out of time. The next run goes on from there. Look closer when the same step repeats for hours. |

If the file bucket cannot be read at all, no new erasure starts. An erasure that is already under way goes on.

Do not wait for someone to look at the list. [Configure Uniffy](/docs/deployment/configure/#account-erasure) has the metrics and an alert to copy.

## First run

With `INITIAL_ADMIN_PASSWORD` unset, nothing is seeded. The first visit opens `/setup`, which creates the operator account and the first organization in one step. That account is the platform operator and the owner of that organization, and you land in it signed in.

Setup is open to whoever reaches it first. Finish it before you open the deployment to other people. Once any account exists, `/setup` sends visitors to the sign in page and the server refuses a second setup.

The first session skips two factor enrollment, because the account was created in that same request. The platform policy applies from your next sign in.

With `INITIAL_ADMIN_PASSWORD` set, the admin and the default organization are seeded at first boot and the setup page never appears. [Configure Uniffy](/docs/deployment/configure/#initial-seed-and-registration) lists the seed settings.

After setup, invite people into your organization. On self hosted deployments, keep public registration off and leave additional organization creation to platform operators. Public signup and self service organization creation were developed for our hosted SaaS and are not intended for self hosted use. [Configure Uniffy](/docs/deployment/configure/#initial-seed-and-registration) gives the exact values and explains stored overrides.

## One account or two

The setup page always starts combined: one account that is both org owner and platform operator. When you seed instead, the bootstrap settings decide. Leave `INITIAL_PLATFORM_ADMIN_EMAIL` unset and the first admin is one combined account. Set it to a distinct address and the two jobs start as two accounts.

Three deployments, three right answers.

A founder self hosting for their own small team starts combined. One human, one login, both hats. The wall still works. Even as the operator, reading another member's private content takes a support session that the org owner, also them, approves and that lands in the audit log.

A company where IT runs the deployment splits from day one. The operator account belongs to infrastructure, sits behind the VPN with the operator API, has two factor enrolled, and is not used for daily work. The org owner account belongs to whoever runs the workspace.

A cloud tenant does none of this. They hold an org role, we hold the operator role, and the only place the two meet is a support session request waiting for their approval.

If you started combined and the deployment grew, split late rather than never: create the operator account, grant the flag from the platform pages, and demote the daily account to org owner only.
