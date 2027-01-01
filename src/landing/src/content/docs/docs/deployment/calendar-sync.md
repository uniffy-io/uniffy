---
title: Set up Google and Microsoft calendar sync
description: Connect self hosted Uniffy to Google Calendar and Microsoft 365. Register the OAuth apps, set the credentials, and learn what syncs in each direction.
sidebar:
  label: Calendar Sync
  order: 9
---

Members can connect a Google account or a Microsoft account and sync its calendars with Uniffy in both directions. You need an OAuth app at each provider that you want to offer.

An organization can also enter its own OAuth app in the admin pages. It then takes precedence over the app of the deployment.

## Requirements

- A public HTTPS address for Uniffy.
- A running egress worker with access to the internet. It makes all requests to the providers.

## Redirect address

Register this redirect address in both apps:

```
https://your-uniffy-host/calendar/connect/callback
```

## Google

1. In the Google Cloud console, create a project and turn on the Google Calendar API.
2. Under **Google Auth Platform**, set the audience to **External**. Personal Gmail accounts need this setting.
3. Add the scopes `openid`, `email`, `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.calendarlist.readonly`.
4. Create an OAuth client of the type **Web application** and add the redirect address.
5. While the app is in testing, add each account that will connect under **Test users**. Google ends their access after seven days, and they must connect again.
6. Publish the app to remove this limit. Google reviews the app, because `calendar.events` is a sensitive scope. The review requires a privacy policy and a short demo video.

## Microsoft

1. In the Microsoft Entra admin center, register an app for accounts in any organizational directory and personal Microsoft accounts.
2. Add a redirect URI of the type **Web** with the address above.
3. Create a client secret. It is valid for up to 24 months. Replace it before it expires.
4. Under **API permissions**, add the delegated Microsoft Graph permissions `openid`, `email`, `profile`, `offline_access`, `User.Read` and `Calendars.ReadWrite`.

Members give consent themselves. In some organizations an admin must approve the app first.

To allow accounts from one organization only, set `UNIFFY_MICROSOFT_CALENDAR_TENANT` to its tenant ID.

## Credentials

Set the client IDs as `UNIFFY_GOOGLE_CALENDAR_CLIENT_ID` and `UNIFFY_MICROSOFT_CALENDAR_CLIENT_ID`.

Set the client secrets as `UNIFFY_GOOGLE_CALENDAR_CLIENT_SECRET` and `UNIFFY_MICROSOFT_CALENDAR_CLIENT_SECRET`. With the Helm chart, put the client IDs under `config` and the client secrets into `uniffy-secret`.

Restart the backend and the workers after a change. If you replace an app, all members of that provider must connect again.

Organization admins decide in the admin pages who can connect an account and whether changes in Uniffy are written back to the provider. By default all members can do both.

## Change notifications

Providers send change notifications to the public address of Uniffy. To use a different address, set `UNIFFY_CALENDAR_PUSH_BASE_URL`. Without a public HTTPS address, Uniffy checks calendars every five minutes.

## What syncs

These fields sync in both directions: title, description, time, all day, time zone, location, status, privacy, free or busy, repeat rules and guests.

A Uniffy meeting link is added to the description as a line that starts with `Join:`. Rooms, chat channels, tags, linked items and reminders stay in Uniffy.

If an event changes on both sides before a sync, the later change is used. If both have the same time, the change of the provider is used. The other version is kept in the activity of the event, and the person who made it is notified.

If Uniffy does not support a repeat rule, it shows each event of the series separately. These events can be edited only in Google Calendar or Outlook.

## Disconnect an account

Sync stops immediately and Uniffy deletes its access tokens. Existing events stay on both sides. If the same account connects again, no duplicates are created.

**Google.** Uniffy also asks Google to withdraw the permission. It tries up to seven times over about ten hours. If this fails, the member can remove the app in the Google account settings. If the same Google account is still connected in another organization, the permission stays until the last connection is removed.

**Microsoft.** Microsoft offers no way to withdraw the permission automatically. The member removes it in the Microsoft account settings.

When an account is erased, Uniffy disconnects its calendars in the same way and deletes the synced events of private calendars.
