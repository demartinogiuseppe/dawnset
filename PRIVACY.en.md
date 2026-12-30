# Dawnset Privacy Notice

Last updated: December 28, 2026

This is the English version of the privacy notice. The original is in Italian (PRIVACY.md); if the two differ, the Italian version prevails.

Dawnset is DJ software that runs on your computer. The author of Dawnset does not collect, receive or keep any data about you or about how you use the program: Dawnset has no accounts, no usage statistics, no ads and no automatic error reports.

Some features, when you use them, connect to services run by others. This notice lists which ones they are, what they receive and how to turn them off.


## 1. What stays on your computer

Library, playlists, hot cues, track analysis, sessions, recordings, mixes, settings, controller mappings and the error log stay on your computer and are never sent to anyone by Dawnset.

They are stored in:
- %APPDATA%\Dawnset: library, settings, downloaded tracks, recordings, log (log folder);
- %LOCALAPPDATA%\Dawnset: STEMS (engine and models) and tools such as ffmpeg, if you install them.

The error log contains file paths (with your Windows user name) and track titles. If you send it to someone to get help, that is your choice: Dawnset never sends it on its own.


## 2. What leaves your computer, and only when you use the feature

When Dawnset connects to a service, that service receives at least your IP address and the technical information of every internet connection. What it does with them is up to the service, under its own privacy policy, which you can find on its website.

Audius (audius.co and the servers of the Audius network)
- When: you search or play tracks in the Audius tab, open an Audius playlist, or import a playlist from an Audius link.
- What it receives: the words you search for, the tracks and playlists you ask for, the app name («Dawnset»), your IP address.
- The link to the Audius Open Music license leads to the audius.org website.

Jamendo (jamendo.com)
- When: you search for or download tracks from Jamendo.
- What it receives: the words you search for, the tracks you download, your Jamendo key, your IP address.
- The key is yours: you create it on the Jamendo developer website and enter it in Audio & settings. It stays on your computer and only goes to Jamendo.

YouTube (youtube.com, images from ytimg.com; Google services)
- When: you search for or download tracks from YouTube.
- What it receives: the words you search for, the videos you download, your IP address. Searches and downloads go through the yt-dlp program that you choose; the covers in the results come from ytimg.com.

Tools: ffmpeg (github.com)
- When: you agree to install ffmpeg from the window that offers it.
- What GitHub receives: the request to download the file and your IP address.

STEMS (separating vocals, drums, bass and the rest)
- When: you start the STEMS installation yourself (from the STEMS button of a deck or from Audio & settings).
- What the providers of the files receive: the request to download them and your IP address. The files come from nuget.org (Python, Microsoft), download.pytorch.org (PyTorch), pypi.org (the other Python packages) and, the first time you use it, from Meta's servers (the Demucs model).
- Tracks are separated on your computer: they are never sent anywhere.

Dawnset updates (github.com)
- When: at every start, if «Check for updates at startup» is on in Audio & settings (it is on by default), or when you press «Check now».
- What GitHub receives: the request for the latest published version and your IP address. Dawnset does not download or install anything unless you accept.
- To turn it off: Audio & settings, untick «Check for updates at startup».

Web pages
- Links to the Jamendo and Audius pages open in your browser, only when you click them.


## 3. What never leaves your computer

- No usage statistics and no automatic error reports.
- No keys or accounts of the author: every service that asks for one uses yours.
- The spell checker is off, so no dictionaries are downloaded.
- Your music files, recordings and library are not uploaded anywhere.
- Importing a playlist from a CSV file (Spotify, Apple Music, TIDAL, Deezer and others through TuneMyMusic or Soundiiz) sends nothing to those services: Dawnset only reads the file.


## 4. How to delete everything

1. Uninstall Dawnset from Windows Settings, Apps.
2. Delete the folders %APPDATA%\Dawnset and %LOCALAPPDATA%\Dawnset.

The data that the services listed above have received stays with them: their privacy policies and the rights they grant you apply to it.


## 5. Who the author is and how to ask

Dawnset is free software (GNU GPL license, version 2 or later), published by its author under the GitHub user name demartinogiuseppe. Since the author receives no data, there is no data of yours to request, correct or delete. For questions about this notice, use the project page on GitHub.

If a future version changes what leaves your computer, this notice will be updated together with the program.
