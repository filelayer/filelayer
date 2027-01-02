---
path: /guides/ui-components
title: UI components for user files
description: Five shadcn components on filelayer/client: an uploader, a multi-file upload with progress and resume, a share dialog with revocable links, a workspace audit log, and a list of who can read each file. What each does, how to add it, and what it leaves to your server.
---

# UI components for user files

> **Alpha.** These components are written against `filelayer@1.0.0-alpha.6`. What may still change before 1.0 is in the [stability policy](/stability).

Five React components for the screens most apps with user files end up building: choosing files to upload, sharing one by link, seeing who can read each file, and seeing who did what. They are [shadcn](https://ui.shadcn.com) registry items: the command copies the component's source into your project, where it is yours to change, and adds the shadcn components it uses.

The command installs `filelayer@1.0.0-alpha.6`, the version these components were tested with. npm records it in your `package.json` as `^1.0.0-alpha.6`, a range that also accepts every later prerelease of 1.0.0 (alpha, beta, rc), 1.0.0 itself and every later 1.x release, on an install without a lockfile or on `npm update`. To stay on the tested version, pin it after the last add, because adding another of these components writes the range again:

```
npm install --save-exact filelayer@1.0.0-alpha.6
```

Each one talks to the Filelayer handler your app mounts, through `filelayer/client`. The server decides who is asking and in which workspace, on every request: nothing in a component names a user or a workspace. So before adding one, mount the handler with your auth, as [Add file uploads](/guides/add-file-uploads) shows.

## The components

### File upload

```
npx shadcn add https://filelayer.dev/r/file-upload.json
```

Tested with `filelayer@1.0.0-alpha.6`.

Pick or drop several files. Each one uploads as the signed-in user, with its own progress, a Cancel, and a Retry that resumes from where the upload stopped. A few upload at a time (`concurrency`, 3 by default) and the rest wait their turn. Files are private by default.

| Prop | |
|---|---|
| `access` | `"private"`, `"workspace"` or `"public"`. Default: the project's `defaultAccess`, which is private unless changed. `"public"` needs `allowPublic`. |
| `concurrency` | How many uploads start at a time. Default 3. |
| `accept` | The file input's `accept`, such as `"image/*"`. The server's own limits still apply. |
| `onUploaded` | Called with each file once it is uploaded. |
| `client` | A client from `createClient()`, if the handler is not at `/api/filelayer`. |

Cancelling a file that already failed does not abort its upload on the server; the open upload is removed when it expires, by the next run of Filelayer's background jobs.

### Single-file uploader

```
npx shadcn add https://filelayer.dev/r/filelayer-uploader.json
```

Tested with `filelayer@1.0.0-alpha.6`.

One button, one file, one status line, one upload at a time. Props: `access`, `baseUrl` (default `/api/filelayer`), `client` (instead of `baseUrl`), `label` and `onUploaded`.

### Share dialog

```
npx shadcn add https://filelayer.dev/r/share-dialog.json
```

Tested with `filelayer@1.0.0-alpha.6`.

Share a file by link: choose an expiry (1 hour, 1 day, 7 days or 30 days) and an optional download limit, then copy the link. Its URL is shown once, because the server keeps only a hash of it. The dialog lists the file's links, with how many downloads each has had, and revokes any of them. A revoked link stops on its next request; a download URL it already handed out works until that URL expires, as [Serving private files](/guides/serving-private-files) explains.

| Prop | |
|---|---|
| `fileId` | The file to share. |
| `fileName` | Shown in the title. |
| `open`, `onOpenChange` | The dialog's state, as with any shadcn dialog. |
| `defaultExpiry` | `"1h"`, `"1d"`, `"7d"` or `"30d"`. Default `"7d"`. The project's `linkLifetimeMax` still applies. |
| `client` | As above. |

The server checks the signed-in user's role on every call: someone who may not share the file gets the server's refusal, shown in the dialog.

### Audit log

```
npx shadcn add https://filelayer.dev/r/audit-log.json
```

Tested with `filelayer@1.0.0-alpha.6`.

The workspace's audit trail, newest first: when, the action, allowed or refused and why, who, and which file. Filter by decision and by user, and load more a page at a time. Only admins and owners can read it; anyone else sees the server's refusal. Reading the trail is itself an event in it.

| Prop | |
|---|---|
| `fileId` | Only events about this file. |
| `pageSize` | Default 50. |
| `renderUser`, `renderFile` | How to show a user id or a file id, such as a name from your own database. Default: the id. |
| `client` | As above. |

What each event means is in [Who accessed this file?](/guides/who-accessed-this-file).

### Access list

```
npx shadcn add https://filelayer.dev/r/access-list.json
```

Tested with `filelayer@1.0.0-alpha.6`.

The workspace's files that the signed-in user can see, newest first, with who can read each one and a control to change it. It says who can read a file, not who opened it: that is the audit log above.

- **Private:** the uploader, and admins and owners if the project lets them read private files (`adminPrivateAccess`).
- **Workspace:** everyone in the workspace.
- **Public:** anyone with the file's public URL. That URL is not a share link: it does not expire while the file is public.

The uploader can change a file's access, and so can admins and owners for files they can see. Anyone else gets the server's refusal, shown on that file's row. Making a file private asks first, because it closes the file's share links. A link created after that will open. A download URL already handed out keeps working until it expires: 60 seconds by default when you run Filelayer yourself (`downloadUrlLifetime`), and at most 5 minutes in Filelayer Managed.

The component does not know the project's settings. So it does not hide Public when `allowPublic` is off: the server refuses the change, and the row says so.

| Prop | |
|---|---|
| `me` | The signed-in user's id. Shows an "Only mine" filter. |
| `pageSize` | Default 50, at most 200. A page can come back shorter than this and still not be the last one; Load more stays until the server says there is nothing more. |
| `renderUser` | How to show a user id. Default: the id. |
| `onChange` | Called with the file after a change the server applied. |
| `client` | As above. |

## Two things at once

The components are tested for what happens when two actions or two answers overlap:

- **Single-file uploader.** One upload at a time: a second file picked while one is uploading is not sent, even from the file input, which stays reachable by keyboard while the button is disabled. When the component unmounts, for example when the user goes to another page of your app, it aborts the upload in flight, and a late answer reports nothing. An upload the server has already answered for is aborted on the server too; one whose starting request is still unanswered is stopped only in the browser, and may stay open on the server until it expires, like the upload of a closed tab. Closing or reloading the tab runs no such cleanup: that upload stays open on the server until it expires (an hour after it was created, or 24 hours for an upload in parts, which by default is one over 16 MiB), and the next run of Filelayer's background jobs removes it. There is no Cancel button, and a failed upload starts again rather than resuming.
- **File upload.** The same file dropped twice at once uploads once. No more than `concurrency` uploads start at a time. An upload that finishes after its Cancel stays cancelled. Retry clicked twice resumes once. A file added again after a cancel is a new upload. When the component unmounts, for example when the user goes to another page of your app, it aborts what is still sending and starts nothing more. Closing or reloading the tab runs no such cleanup: those uploads stay open on the server until they expire (an hour after each was created, or 24 hours for an upload in parts, which by default is one over 16 MiB), and the next run of Filelayer's background jobs removes them.
- **Share dialog.** One action at a time: a double click creates one link. A list or an error that arrives after the dialog moved to another file, or closed, is not shown, and neither is a new link's URL.
- **Audit log.** One page at a time. Changing the filters clears the old list, and a page or an error of the old filters that arrives late is dropped.
- **Access list.** One request per file at a time: while a change is out, that file's control is disabled and a second change is not sent. A change the server refused goes back to the value before. A change that failed with no answer from the server (a network error, a timeout, a 5xx) may have been applied, so the file is read again and the row shows what the server says, or Unknown if that read fails too, never the old value. Each file keeps its newest version by `updatedAt`, whichever answer brought it, so a list read before a change and delivered after it does not undo it. Changing the filters clears the old list, and a late page of the old filters is dropped. Two tabs or two people changing the same file are not handled: each row shows the answer to its own last request, and coming back to the tab, or Reload, reads the list again.

Each of those guards has a test that fails when the guard is removed, run by [registry/test/sabotage.mjs](https://github.com/filelayer/filelayer/blob/main/registry/test/sabotage.mjs).

## What was checked, and what was not

Every component typechecks, in strict mode, against `filelayer@1.0.0-alpha.6`, and the behaviour of all five is tested in a DOM with a stand-in for `filelayer/client` whose answers the test orders. The stand-in is what makes overlapping answers testable; it also means the tests do not use a real network, a real bucket or shadcn's real styling. CI runs those tests on Node 24 for every change; they were also run on Node 22.23.5 and 26.13.1 on 31 December 2026.
