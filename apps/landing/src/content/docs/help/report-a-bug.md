---
title: Report a bug
description: What to include so a bug can be reproduced and fixed, and where OpenAxe keeps its logs.
---

Bugs are tracked on GitHub. Open a report at **[github.com/pauloedspinho20/OpenAxe/issues](https://github.com/pauloedspinho20/OpenAxe/issues/new/choose)** and choose **Bug report**. You need a free GitHub account.

Questions, ideas and "how do I…" go to [GitHub Discussions](https://github.com/pauloedspinho20/OpenAxe/discussions) instead. Security problems should be reported privately: use **Report a vulnerability** on the repository's Security tab, not a public issue.

## What to include

The bug report form asks for:

- **Version and platform**: the OpenAxe version (shown in the app's About dialog and on the download page), and whether you use the browser (which one), the desktop app or the plugin (which DAW), on which operating system.
- **Steps to reproduce**: what you did, click by click, starting from opening the app.
- **What you expected, and what happened instead.**
- **Logs or screenshots**, from the places below.

Before you send it, search the existing issues: someone may have reported it already, and you can add your details there.

:::tip[Attach a preset]
If the bug only happens with a particular rig, export that preset from the **Preset Manager** (**Export**) and attach the `.json` file.
:::

## Where to find logs

**Browser.** Open the developer tools (<kbd>F12</kbd>, or <kbd>⌥</kbd><kbd>⌘</kbd><kbd>I</kbd> on a Mac), go to the **Console** tab, reproduce the bug, and copy any red errors.

**Desktop app.** The app writes `openaxe_desktop.log` next to its program file: on Windows, next to `openaxe_desktop.exe`; on macOS, inside the app (Control-click it, **Show Package Contents**, then **Contents → MacOS**). If it can't write there, the log goes to the folder the app was started from.

- To record more detail, start the app with the `OPENAXE_DESKTOP_DEBUG=1` environment variable set.
- To choose where the log goes, set `OPENAXE_DESKTOP_LOG` to a file path.
- On macOS, crash reports are in `~/Library/Logs/DiagnosticReports`, in files starting with `openaxe_desktop`.

**Plugin.** Note your DAW's name and version, the plugin format (VST3, CLAP or AU) and anything your DAW's plugin manager reports.

**Settings → Audio → Diagnostics** shows the engine state, sample rate and latency: a screenshot of it helps with audio problems.
