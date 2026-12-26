---
title: Delete or restore your account
description: Delete your Uniffy account yourself from settings or the mobile app. Learn what is erased, what stays with your organizations, and how to restore the account during the grace period.
sidebar:
  label: Your account
  order: 8
---

Your account is yours to delete. You do it yourself, from settings on the web or from the You tab in the mobile app, and you never have to write to anyone.

An account that is not in any organization has no settings to open. The screen that lists your organizations carries a Delete account link for that case.

## Before you confirm

There is no export step. Download the files you want to keep and [export your projects](/docs/user/exporting-projects/) first. Once you confirm, the account is locked, and you would have to restore it to reach anything.

Deleting asks for your password, and for a two factor code if you use one. Then you type your mail address. That is the whole ceremony.

Read the list of consequences before you do. It says which organizations you will leave, which will be deleted with you because you are their only member, and which you had already left. It says when a paid plan ends with one of them. And it gives the exact date and hour your account is erased.

## The grace period

Confirming locks the account at once. Every device is signed out, and your colleagues stop finding you in the people directory.

Nothing is erased yet. The account waits out a **grace period**, 14 days unless the people who run your server chose another length. It ends at the hour you confirmed. The mail about it gives that hour in UTC.

Sign in with your password during it and Uniffy offers to restore the account. If you use two factor authentication, restoring asks for a code, the same as deleting did.

Restoring puts everything back, including any organization that was deleted with you. A paid plan that organization had is the one exception. It ended when you confirmed and does not return.

Automations that run as you pause while the account is locked. After a restore they go on at their next scheduled time. Runs that fell into the pause are not made up.

A forgotten password does not lock you out of restoring. The reset link works for an account that is waiting to be deleted, even in an organization that has password reset switched off.

Once the date passes, signing in no longer restores the account. The erasure starts within the hour, and once it has started nobody can bring the account back. That includes the operator. One last mail tells you when it is done.

One thing can make it wait longer. When the people who run your server have a legal duty to keep the data, they can hold the erasure until that duty ends.

## What your organizations see

Your organization's audit log records that your deletion is scheduled. Its admins can read the date, whether your messages and comments go too, and which service connections you set up there. If you restore the account, the log records that as well.

They do not see why you are leaving. That is yours to tell.

## What is erased

Your sign in details, your profile, and your preferences go. So does everything that was private to you.

That means notes, files and folders you never shared. It means your private projects and every task in them. It means your personal calendar and any other calendar you kept to yourself. Your direct conversations with AI assistants, your drafts, bookmarks, notifications and calendar connections go too.

Upcoming meetings on those calendars are cancelled, and the people you invited are told. Rooms you booked ahead become free again.

An organization where you were the only member is erased completely.

## Connected calendars

Your own Google or Microsoft calendar is not touched. The copies of its events in Uniffy go.

We delete the access tokens we hold and then ask Google to withdraw the permission you gave. That can take some hours, and it can fail when Google does not answer. If the same Google account is still connected in Uniffy elsewhere, the permission stays until the last connection goes.

Microsoft has no such request. Remove the app from the permissions in your Microsoft account yourself.

## What stays

Work you shared belongs to the organization you shared it in. A project your team uses, a channel your colleagues talk in, a note half the company reads. None of that disappears when you leave.

Each shared item passes to a colleague who could already open it. The person with the most control over it comes first, and the organization owner is the fallback for things that were open to everyone. Nobody gains access to something they could not see before.

Your messages and comments stay in place so conversations still read. Your name does not. They show as written by **Deleted user**, and so does every place where a colleague mentioned you.

You can have those erased too. Tick the option to delete your own messages and comments when you confirm, and their text and attachments are destroyed. Shared documents and projects are not part of that choice.

Your organization can switch that option off. Uniffy tells you so before you confirm, and your messages there stay without your name. The setting that counts is the one in force when the account is erased, so it can still change during your grace period.

A conversation with an AI assistant that colleagues also wrote in is shared work as well. It stays, your turns in it included, and the option does not cover it.

Time you logged is the organization's record. If a private project of yours has logged time on it, the project stays for that reason, closed to everyone.

A service you connected for an organization with your own credential keeps working after you. Think of a GitHub token the team's agents use. Uniffy cannot withdraw that token, so revoke it at the service if you want it to stop.

If something specific should not outlive you, delete it before you delete the account.

## Organizations you already left

What you made in an organization you left, or were removed from, stays there. Your name comes off it. The parts you never shared stay too, and no colleague can open them. The option to delete messages and comments does not reach that organization.

Only what was personal goes: your calendar connections, your drafts, and your direct conversations with AI assistants.

## When you own an organization

An organization needs an owner. If other people work in one you own, you pick the new owner before you can delete your account, and you do it in the same screen.

There is no shortcut that deletes a shared organization on your way out. If that is what you want, delete the organization first from its settings.

## When a directory manages your account

Some organizations manage their members through an external directory, such as their company sign in. The directory then decides who has an account in that organization, so you cannot delete yours from settings. Uniffy shows which organization holds it up.

Ask an administrator of that organization to remove you from the directory. Once you are no longer a member, you can delete the account.

Know the price before you ask. From that moment it is an organization you left, and everything you made there stays with it. If something there should go, delete it for good while you still can, and empty it from the trash.

## If you cannot sign in

Try the password reset first. If that does not get you in, ask whoever runs your Uniffy. A platform operator can schedule the deletion for you, and can cancel it until the erasure starts. On `cloud.uniffy.io` that is us, and [Delete your account](/delete-account#cannot-sign-in) has the address. Write from the address your account uses.

If you own an organization that other people work in, name the member who should take it over. The operator can hand it on for you.

An account should be as easy to close as it was to open. If it takes a support ticket to leave a tool, ask who that rule is for.
