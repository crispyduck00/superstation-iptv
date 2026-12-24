# Superstation IPTV

**A self-hosted IPTV player, TV guide and DVR for your whole household. Your M3U playlists and Xtream Codes accounts become a Netflix-style app that runs in any web browser: computer, phone, tablet or smart TV.**

You run one small server at home (Docker or Node.js) and add your playlists or provider accounts once. Everyone in the house opens the site, picks their profile and watches live TV, films and series. Nothing needs installing on any device.

<sub>Called *Browser IPTV Player* until version 2.3. Old links, backups and installs keep working.</sub>

**Install it with one command** (with [Docker](https://docs.docker.com/get-docker/)):

```bash
docker run -d --name iptv -p 8080:8080 -v iptv-data:/data --restart unless-stopped ghcr.io/austin-72/superstation-iptv:latest
```

Then open `http://localhost:8080` on that computer, or `http://<its address>:8080` from another one, and the setup takes you through the rest in about five minutes. [Quick start](#quick-start) has a Compose file for NAS and home-server apps, and the other ways to run it.

![The Superstation IPTV home screen: a featured title with what else is in progress, the Right now panel showing who else is watching, mood buttons and the My List row](docs/screenshots/home.jpg)

<p align="center">
  <a href="#why-this-one">Why this one?</a> ·
  <a href="#a-quick-tour">Tour</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#away-from-home">Away from home</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-playback-works">How playback works</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#security">Security</a> ·
  <a href="#faq">FAQ</a>
</p>

> **Bring your own content.** This is a player. It doesn't come with any channels, films or accounts; you add playlists or provider logins that you're entitled to use. Every title, channel, poster and person in these screenshots is made up (the demo artwork was generated for this page).

---

## Why this one?

Most IPTV players are an app you install and set up again on every device. Media servers such as Jellyfin and Plex are built around your own files, with IPTV added on the side. This project is built for a household sharing one or more IPTV subscriptions:

- **Nothing to install on any device.** Any modern browser works, including smart-TV browsers (2015 TVs onward) and phones. You can install it as an app from the browser if you like, and sign a TV in by scanning a code with your phone.
- **Set it up once for everyone.** The admin adds the playlists (M3U links or files, Xtream Codes accounts, MAC portals, Jellyfin/Emby/Plex libraries, folders of your own videos) and the TV guides. Each person just picks their profile.
- **Films and series that look like a streaming service.** Posters, plots, cast, seasons and episodes, Continue watching, My List, recommendations and "Because you watched…". The full Xtream Codes film and series catalogue is browsable, not just live channels.
- **Several providers merged into one tidy catalogue.** Duplicates are combined, even when providers name them differently, and the extra copies become automatic backups. Provider junk like `|EN| ★ Title (2023) [MULTI-SUB] 4K` is cleaned up to "Title (2023)", and a series spread across two providers gets every season from both.
- **Organised like a streaming service, not like a provider's list.** Optionally, the providers' own categories ("VOD - NEW ADDED", "|EN| ✪ COMEDY") give way to Netflix, Disney+, ABC, ESPN…, Comedy, Horror, Sports…, Christmas, Halloween…, with what's trending and popular worldwide.
- **Video goes straight from the provider to the viewer whenever possible.** Your server doesn't carry the stream, so a small box can serve a whole house. When a browser can't play a stream as it is, the browser itself (or the server) converts it automatically. An optional relay on a VPS keeps your home's address hidden from providers. When a copy fails, the others are tried all at once and the first that works plays.
- **It knows your provider's connection limit.** It shows who's using each connection, picks a copy on a provider with a free one, lets you take a connection over, and gives **priority profiles** first claim when there aren't enough to go round.
- **Made for households.** Profiles with optional PINs and age limits, Kids profiles, parental locks, messages between profiles, watch parties that share one provider connection, multiview, and a phone that works as a remote for the TV.
- **Works with the apps you already have.** Each profile can get an Xtream Codes login for TiviMate or IPTV Smarters, and Plex, Jellyfin and Emby can add it as a TV tuner, all using the same cleaned-up, merged catalogue.
- **Free and open source** (MIT). It needs no npm packages; you only need Node.js, plus ffmpeg for the conversion features.

### How it compares

|  | **Superstation IPTV** | IPTV apps (e.g. TiviMate, IPTV Smarters) | Media servers (e.g. Jellyfin, Plex) |
|---|---|---|---|
| Install on each device | No, any browser | Yes, one app per device (TiviMate is Android-only) | Server plus apps (Jellyfin and Plex also have web players) |
| Add playlists once for the whole household | ✅ | ❌ (set up per device) | ✅ |
| Xtream films and series as a browsable library | ✅ | ✅ | Jellyfin: via plugins · Plex: no M3U/Xtream support built in |
| Several providers merged, duplicates removed, backups | ✅ | Separate playlists | Live channels only |
| Categories by network, streaming service, genre and holiday, plus worldwide trending | ✅ optional | The provider's own groups | Genres and collections |
| Video straight from provider to viewer | ✅ when possible | ✅ | ❌ (usually through the server) |
| Knows provider connection limits, takeover, priority | ✅ | ❌ | ❌ |
| Profiles, PINs, kids limits | ✅ | Varies | ✅ |
| Multiview (several channels at once) | ✅ up to 9 | TiviMate Premium | ❌ |
| Watch parties, messages, phone remote | ✅ | ❌ | Jellyfin: SyncPlay watch parties |
| Use it from other apps (Xtream login, HDHomeRun tuner) | ✅ | — | — |
| Recording (DVR) | ✅ on the server, with series recording | TiviMate Premium, IPTV Smarters | ✅ |
| Price | Free, open source | TiviMate: paid Premium for multiple playlists, catch-up and recording | Jellyfin free · Plex: free tier and paid Plex Pass; its Live TV is built around antenna tuners |

<sub>Based on each project's own documentation as of late 2026. Other apps change, so check theirs if a feature matters to you.</sub>

---

## A quick tour

<table>
<tr>
<td width="50%"><img src="docs/screenshots/profiles.jpg" alt="Who's watching? Five profiles with cartoon pictures"><br><b>Who's watching?</b> One sign-in for the house, a profile each. PINs are optional.</td>
<td width="50%"><img src="docs/screenshots/title.jpg" alt="A film page with backdrop, rating, cast and similar titles"><br><b>Every title has a proper page,</b> with plot, cast, rating, trailer and "More like this".</td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/series.jpg" alt="A series page with episode list and seasons"><br><b>Series</b> have seasons and episodes, with progress and "Also watched by".</td>
<td width="50%"><img src="docs/screenshots/movies.jpg" alt="The Movies page with category, year, rating and length filters"><br><b>Browse and filter</b> by category, genre, decade, rating and length, or by network, streaming service, holiday and what's trending worldwide.</td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/guide.jpg" alt="A colour-coded TV guide grid with channels and programmes"><br><b>TV guide:</b> a colour-coded grid with now and next, catch-up, reminders and guide search.</td>
<td width="50%"><img src="docs/screenshots/player-live.jpg" alt="A live channel playing with the channel list open beside it"><br><b>Live TV:</b> zap with arrow keys or the channel list, with what's on now.</td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/search.jpg" alt="Search results for harbor across titles, episodes and TV"><br><b>One search</b> across titles, episodes, channels and the guide. It's typo-tolerant and also understands people, genres and decades.</td>
<td width="50%"><img src="docs/screenshots/messages.jpg" alt="Messages between profiles with a shared film card"><br><b>Messages</b> between profiles: share a title, react, or start a watch party.</td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/multiview.jpg" alt="Four live channels playing at once in a 2 by 2 grid"><br><b>Multiview:</b> up to 9 live channels at once; sound from the one you pick.</td>
<td width="50%"><img src="docs/screenshots/onlater.jpg" alt="On later: upcoming sport grouped by competition, with reminder bells"><br><b>On later:</b> the films and sport coming up in the next two days, with one-tap reminders.</td>
</tr>
</table>

**Phones.** The full app works on a phone. The menu is at the top, as on every device: your name row (search, messages, you), and under it every section — Home, Live TV, Guide, Movies, Series, My List — in a strip you swipe sideways. Any phone can also be a **remote** for the TV:

![Four phone screens: home, a series page, the TV remote, and the TV guide](docs/screenshots/phones.jpg)

**TVs.** On a smart-TV browser it switches to a **TV mode** (big focus rings, arrow keys and remote buttons). To sign in, scan a code with your phone; there's no password typing with a remote.

![TV mode home screen and the "Sign in with your phone" code screen](docs/screenshots/tv.jpg)

---

## Quick start

### With Docker (recommended)

**One command:**

```bash
docker run -d --name iptv -p 8080:8080 -v iptv-data:/data --restart unless-stopped ghcr.io/austin-72/superstation-iptv:latest
```

**Or with Compose**, which is also how Portainer, Dockge, Synology Container Manager, TrueNAS and CasaOS take it (a "stack" or "custom app"). Save this as `docker-compose.yml` in a new folder, then run `docker compose up -d` there:

```yaml
services:
  iptv:
    image: ghcr.io/austin-72/superstation-iptv:latest
    container_name: iptv
    restart: unless-stopped
    stop_grace_period: 30s   # time to save everything when it's stopped
    ports:
      - "8080:8080"
    volumes:
      - ./data:/data
```

Everything the app saves is kept in `./data` (or the `iptv-data` volume). The image is built for amd64 and arm64 (a Raspberry Pi 4 or 5, an ARM NAS) each time the version number changes, and includes ffmpeg. A tag like `:2.8.0` stays on that version; `:latest` follows new ones (`docker compose pull && docker compose up -d` updates). The [`docker-compose.yml`](docker-compose.yml) in this repository has the optional extras written in: your own video folders, hardware transcoding for Intel, AMD and NVIDIA graphics, and the `TRUST_PROXY` setting to use behind a reverse proxy.

<details>
<summary>Unraid, and building the image yourself</summary>

**Unraid:** Docker → Add Container, with Repository `ghcr.io/austin-72/superstation-iptv:latest`, a Port 8080 → 8080, and a Path `/data` → `/mnt/user/appdata/superstation-iptv`.

**Building it yourself:** clone this repository and, in `docker-compose.yml`, replace the `image:` line with `build: .`. Then `docker compose up -d --build`.

The image runs as an unprivileged user and fixes the owner of `/data` on start-up. Set `PUID`/`PGID` to run as a specific host user instead.
</details>

### Without Docker

```bash
# install Node.js 22 (20 or later works) and ffmpeg, e.g. `sudo apt install ffmpeg`, `brew install ffmpeg`, `winget install ffmpeg`
git clone https://github.com/austin-72/superstation-iptv.git
cd superstation-iptv
node server.js            # or: npm start
```

It needs nothing from npm. When it starts it prints the addresses to open, with a QR code for a phone. Options can go on the command line (`--port 9000 --data /srv/iptv`) or in environment variables (see [Configuration](#configuration)).

**Updating it:** either way, your settings and data are left alone.

- *From the command line:* `git pull` in its folder, then stop the server (Ctrl+C) and start it again.
- *From the browser:* download this repository as a zip (on GitHub: *Code → Download ZIP*), choose it in **Admin → Backups & updates → Update from a .zip**, then press *Restart now* there. Both ask for the admin's PIN.

### First run (about 5 minutes)

1. **Open it in a browser:** `http://localhost:8080` on the computer it runs on, or `http://<its address>:8080` from another device on your home network. (The address is the one your router gave that computer: `ipconfig` on Windows shows it as "IPv4 Address", `hostname -I` on Linux, System Settings → Network on a Mac. It usually starts with 192.168. or 10.)
2. **One screen to set it up:** choose the site password your household will use, and make your own profile with a PIN. Your profile is the admin. This only works from your home network, and only once.
3. **The setup guide** takes it from there, a step at a time, and any step can wait:
   - **your playlists** (an M3U address or an Xtream Codes login), read and checked straight away;
   - **the TV guide**, if your lists don't bring one, or free ones found for your channels;
   - **languages**, so everyone sees only the ones they watch;
   - **a free TMDB key** for posters, descriptions, cast and recommendations;
   - **the time zone** (already taken from your browser);
   - **everything, or just watching** (the extras switched off);
   - **your other devices:** the address and a QR code to open it on phones, tablets and TVs.
4. **Everyone else** opens the same address, types the site password once on each device (a TV can scan a code from a phone instead), and adds their own profile. You can make that admin-only: **Admin → Profiles → Only the admin can add profiles**.

Nobody who hasn't signed in sees anything: not the brand, the channels or the profiles. They only see a plain sign-in page.

### What it needs

- **A computer that's on when you watch:** a Raspberry Pi 4 or 5, a NAS, a mini PC or an old laptop. 64-bit, running Docker, or Node.js 20 or later.
- **Memory:** ordinary lists need a few hundred MB. A very large provider catalogue (around 100,000 films and series) with full TV guides uses 1.5–3 GB, so give that 4 GB or more.
- **Processor:** most video plays straight from your provider to the screen, which costs the server almost nothing. Converting what a browser can't play (some MKV, HEVC or AC-3) uses the processor; a Raspberry Pi manages about one at a time, and hardware transcoding (Intel, AMD or NVIDIA graphics) helps a lot.
- **Disk:** a few hundred MB, plus whatever you record.

## Away from home

At home, plain `http://` is fine. To watch away from home, and for a few things that browsers only allow on a secure page — installing it as an app on a phone, casting to a Chromecast, copy-protected channels and saving downloads on a device — give it an **https** address. The app says in Admin when it's on plain http.

**The simplest way is [Tailscale](https://tailscale.com):** free for a household, private (nothing is opened to the internet), and about five minutes.

1. Install Tailscale on the computer the server runs on, and sign in.
2. Run `tailscale serve --bg 8080` there once. It prints an https address like `https://living-room-pc.tail1234.ts.net`, and keeps serving it after restarts.
3. Install Tailscale on your phones, tablets and laptops, signed in to the same account (or [shared with](https://tailscale.com/kb/1084/sharing) family members' own accounts), and open that address.

<details>
<summary>Other ways</summary>

- **Cloudflare Tunnel:** a public https name with no open ports and no certificate to look after, and nothing to install on phones. Install `cloudflared` on the machine (or run its container next to this one), create a tunnel in Cloudflare's Zero Trust dashboard, point a public hostname at `http://localhost:8080`, and set `TRUST_PROXY=1`.
- **Caddy** (with your own domain): `tv.example.com { reverse_proxy 127.0.0.1:8080 }`, then set `TRUST_PROXY=1`. Caddy gets and renews the certificate itself.
- **Built in:** set `HTTPS_CERT` and `HTTPS_KEY` to a certificate you already have.
</details>

---

## Features

### Watching

![The player showing stream info: playback Direct, 1280×720, straight from the provider](docs/screenshots/stream-info.jpg)

- **Plays almost anything:** HLS, MPEG-TS, MP4, MKV, DASH, ClearKey DRM, and AC-3/E-AC-3 sound, from M3U, Xtream Codes or your own folders. It chooses the most direct way to play each stream (see [How playback works](#how-playback-works)). The *Stream info* panel shows which route is in use.
- **A player that gets out of the way.** The buttons and the pointer fade after a couple of seconds without a move (or at once with the *Hide the controls* button, or U); the settings open as one big panel — Playback, Picture, Sound, More side by side, each setting with a picture and what it's set to — that needs no scrolling, closes with the gear again, its close button, Back or a click outside. Tap the time left to see the time it ends instead.
- **Copies that fail are swapped fast.** When the copy playing fails or is slow to start, every other copy is tested at once (one per provider account, never on a full one) and the quickest that works plays, instead of trying them one by one. Admin → Playback turns it off.
- **A frozen picture is noticed.** When the sound carries on but the picture stops or goes black, the player switches to another way of playing it. Slow, dark scenes don't count; it waits until it has seen the picture change before judging, and on TVs whose frame counter can't be trusted it stops checking.
- **Resume anywhere.** Progress syncs live between devices, and the next episode autoplays with a countdown (an *Autoplay* switch on the screen and in the player's menu turns it off). Through the stream relay the next episode is fetched ahead in the last minute and a half, so it starts at once.
- **When something ends:** an episode shows the next one with its picture and story, plus *Previous episode*, *Random episode* and *All episodes*. A film shows the next film of its series first, then films like it.
- **Play queue:** *Play next* or *Add to queue* on any film, series or episode; they play one after another with the same countdown. Reorder it in My List → Queue or from the player; it's the same on all your devices.
- **Clear dialogue and night mode** in the player's menu: speech lifted above the music and effects, and loud scenes quieter with quiet speech louder. Remembered per profile.
- **Skip intro and skip credits.** Found automatically by comparing episodes, read from chapter names, or marked by hand.
- **Chapters:** a file with chapters gets a *Chapters* list in the player's settings (jump to any one) and a notch on the seek bar where each starts.
- **Subtitles and audio tracks:** built-in, from the file or from subtitle files next to it (`Film.en.srt`, `.vtt`, `.ass`), with adjustable style. Subtitles can be set to "only when the audio isn't in my language".
- **Picture subtitles** from Blu-ray (PGS), DVD (VobSub) and DVB rips, drawn by the player itself over the picture: the server only copies them out of the file, nothing is burnt in or converted.
- **Subtitle timing:** move any subtitles earlier or later (0.1 s, 0.5 s and 5 s steps, G / H keys), remembered per title. Subtitles found online can be lined up with the sound by the server (*Subtitle timing → Fix by listening*).
- **Captions on live TV:** closed captions inside HLS channels and films, and DVB and teletext subtitles on MPEG-TS channels (played in the browser, or when the server converts them anyway).
- Speed 0.25–3×, frame step, seek-bar thumbnails, picture-in-picture, a mini player while browsing, bookmarks with notes, a sleep timer and *Are you still watching?*.
- **Live TV:** channel numbers, zapping with arrow keys or channel buttons, previous channel, a channel list, catch-up and timeshift.
- **Record live TV (DVR):** record a programme from the guide or a channel's schedule, *Record this* while you watch, or every episode of a series. Recordings start a minute early and run two minutes late, carry on after the provider drops, and play like your own films from **Recordings** (in your profile menu). Admin → DVR turns recording on for everyone, priority profiles only, or nobody, and sets the folder and how long recordings are kept. **Keep rules:** a series can keep only its latest 1, 3, 5, 10 or 20 episodes (Recordings → *Every episode of*); the admin can have recordings deleted some days after they were watched, after a set age, or oldest-first above a size limit (Admin → DVR). A recording marked *keep* is never deleted by any of them.
- **Rewind and pause live TV** from what your device has already loaded (up to 30 minutes, nothing stored on the server), with *Go live* to jump back.
- **Save films and episodes on the server.** In *Admin → Server downloads*, allow a writable folder list and choose which profiles can use it. Leave all unchecked to keep this off. In *Download*, choose *Server*, a library and the quality. The *Downloads* page lets you reorder, cancel or retry jobs, even from a different device. The server saves one MP4 at a time, yields to viewers and refreshes the shared library after each success. Interrupted jobs restart from the beginning. Existing files are never replaced. The folder must support hard links and be visible to the server with write access. Saved videos follow the destination library's visibility rules.
- **Multiview:** up to 9 live channels at once (2 on a phone) in a grid or "one big" layout, with sound from the one you pick. Each tile counts as a provider connection, so busy-provider and priority rules still apply.
- **Audio sync** in either direction: when the sound is early it's held back; when it's late the *picture* is held back. Remembered per channel.
- **Data saver** (Settings → Playback): off, always, or *only when I’m away from home* — when the device reaches the server from outside the home network, or says it’s on mobile data. Streams that come in several sizes are held to 480p, less is loaded ahead, and anything the server has to convert anyway is made smaller. It never converts something that would play as it is. (On iPhones and iPads the browser picks the size of such streams itself.)
- **Sound only** for live channels (radio-style, far less data), **Open in another app** (VLC, MX Player, Infuse, Outplayer and others, or a .m3u file), **Shuffle** for series, your own **skip lengths** (5–60 s), a bigger **buffer** for unreliable providers, opening on your **last channel**, and reminders that can **switch channel** by themselves.
- **Subtitles made from the sound** (optional): when nothing is found online and the server has a speech-to-text program (whisper.cpp or OpenAI's whisper), it can listen to a film or episode and write subtitles, in the background, without changing how anything plays. See [docs/integrations.md](docs/integrations.md#subtitles-made-from-the-sound).
- **Subtitles found online** when a film or episode has none in your language (on demand or automatically): SubDL and Addic7ed for free, with OpenSubtitles as the backup.
  - *Said in plain words.* Each result says what it is (everything spoken, with sounds described, or only the foreign-language parts), what copy it was timed for (Blu-ray, streaming, TV, DVD), its speed, cut and length where given, and what may be wrong with it. Advertising in names and comments is taken out. [What each result says](docs/integrations.md#what-each-result-says).
  - *The right episode.* Results named for another episode, season or film are left out; the episode's own file is picked out of a whole-season zip by name, and a zip where it can't be told is refused instead of guessed at.
  - *In time.* A file that doesn't fit the video's length isn't used automatically. Where the server may, it listens to a few minutes of the sound, moves the subtitles into time (a fixed offset or another speed), and passes over ones that fit nowhere. The correction is kept for everyone. **Wrong subtitles? → Try others** in the player marks a file wrong for that title. [How it checks, and when it listens](docs/integrations.md#wrong-episode-wrong-timing).
- **Downloads** for offline viewing in the browser (converted to MP4 when needed), or a plain "Save file". **Casting** to Chromecast, AirPlay (picture and sound: streams the TV can't play as they are are handed over in a form it can) and the Remote Playback API.

### Finding something to watch

- A home page with Continue watching, Top picks, "Because you watched…", New episodes, trending in the household, trending worldwide, holiday picks in season, On TV now, genre rows and mood buttons ("Something funny", "Edge of my seat"…). Every row can be hidden, pinned or reordered.
- **Right now, on Home:** a small panel inside the banner shows what's happening in the household this minute: who else is watching (with *Watch it too* and *Use as remote*), a watch party you're invited to, a new message with *Reply*, your next reminder, and a couple of your channels with what's on and how long is left. Each part is only there when it has something to say, the panel folds away to one line, and on a phone it starts folded and opens into cards to swipe under the banner. Beside what you're resuming sit the next two things you're in the middle of (on a wide screen), and the Continue watching row under the banner starts with what the banner doesn't already show. A profile can leave the panel out (Customise), the admin can switch it off for everyone (*What's switched on*), and who sees what you're watching is still yours to decide (Settings → Privacy).
- **Rows you can page through:** on a computer every row has two page buttons that are always there, with which page of how many ("2 / 5"). A page moves by whole posters, so none is left cut in half at the start, and a row can also be dragged sideways with the mouse. Swiping with a finger, a trackpad and Shift + the mouse wheel scroll it as before; on a TV the arrow keys do.
- **Recommendations** blend what the profile watches and rates, what's related (from TMDB) and what the household likes. **Surprise me** picks one title, and **Pick for several of us** finds something everyone should like and nobody has seen.
- **Search** is instant and typo-tolerant, with voice search where the browser supports it. It also understands people ("tom hanks"), genres and decades ("90s comedy"), and with smarter categories on, holidays and services ("christmas", "halloween", "netflix").
- **On later:** films and sport (by competition) coming up in the next two days, with one-tap reminders, plus an "On later today" row on the home page.
- **Follow teams and competitions** ("Arsenal", "Chiefs", "Premier League", "Formula 1"), picked from what's actually in the guide, with short forms and typos understood ("Man Utd", "Arsnal"). Their games appear in an **Events** row on Home and at the top of On later: live ones first with *Watch*, then what's next, on the best channel you can watch (HD first). Your teams' games get **reminders by themselves**, which can also switch channel. Use *Follow* on any match, or Settings → Teams and competitions.
- **Event and pay-per-view channels** (`PPV 03: UFC 310 (Sat 7 Dec 22:00 ET)`, `EVENT 12 - 2026-11-02 19:45 Arsenal v Chelsea`) get guide listings from their names, so their events show in the guide, search, On later, Events and reminders. Channels with nothing on say "No event right now" and can be hidden from Live TV.
- **Filters** by category, genre, decade, rating and length. A film page also shows its whole collection ("2 of 4 here") with *Watch in order*.
- **Home's banner plays the trailer** of the featured title, muted behind its name (the speaker button turns it up); off on phones, TVs and slow devices unless turned on in Settings → Look.
- **Ratings from IMDb, Rotten Tomatoes, Metacritic and Letterboxd** on title pages, and sorting Movies and Series by IMDb and Rotten Tomatoes, with a free [MDBList](https://mdblist.com) key (Admin → Recommendations). MDBList lists can be Home rows too, and its own lists (trending, popular, most watched this week, top on streaming…) are one press away.
- **Trailers:** *Watch the trailer* plays inside the app, which matters on a TV where a YouTube tab is a dead end. Movies and Series also have a **Trailers** page: one trailer after another from your own lists, most popular first, to flick through with up and down (keys, remote, wheel or swipe) and then Play, add to My List or open the title. Trailers come from your provider, or from TMDB.
- **What's coming on a series:** with TMDB, a series' page shows when the next episode airs. Its season list also shows the episodes after the last one on your lists, both those still to air ("Airs Wednesday") and those that have aired but your provider hasn't added yet. Episodes show their TMDB rating.
- **Smarter categories** (optional, Admin → Categories): instead of each provider's own categories, Live TV, the guide, Movies and Series are grouped by what things are: networks and streaming services (Netflix, Disney+, Hulu, Max, ABC, ESPN…), genres (Comedy, Horror, Sports, News, Kids…), sports (Soccer, Football, Hockey, Fighting, Motorsport…), holidays (Christmas, Halloween, Thanksgiving… — the ones in season first, and always searchable: "christmas" finds the Christmas films, series and channels), themes (Superheroes, Zombies, True stories…), studios (Marvel, Pixar, Studio Ghibli…), countries and events. A title can be in several. They come from channel names, the providers' categories and labels, what the guide says is on, and TMDB: streaming services in your country, keywords, networks and studios. Movies and Series also get **Trending today and this week, Popular right now, Top rated and Out now** from TMDB's worldwide charts (not what the household watches), a *Popular worldwide* sort, and Home gets *Trending worldwide* and *Holiday picks* rows. Every kind and every category can be turned off or renamed, you can add your own, and the providers' categories can be kept alongside.
- **My List** shows what you played most recently first, then what you added or liked most recently (or A–Z).
- An optional free [TMDB](https://www.themoviedb.org/) key adds posters, plots, cast, certificates and similar titles, which streaming services each title is on, its keywords, networks and studios, how popular it is worldwide, and each episode's own title, plot, picture and air date (when a series is opened, or for many series at once in Admin → Recommendations, which also sets the language and whether new titles are looked up by themselves). Without one it uses what your provider sends.
- **Movies and Series** list their categories down the side, as Live TV does: *For you* (Continue watching, My List, Recommended, Not watched yet), then the charts, streaming services and genres, with the other kinds folded away until opened and a box to find any category by name. Filters that are on show as chips you can remove; sorted A–Z, there are letters to jump to. On a phone the list is one button at the top.
- **Title pages** start with Play (saying which episode, with how far in) and every action with its name on it, then tabs: Episodes with your bookmarks under them (a film's bookmarks have their own tab), Details, Cast, Reviews and More like this. More like this shows everything here that's alike, and its *More* button finds what's like those, one step further each time.
- **People, and fuller title pages** (with a TMDB key): a film's or series' page shows its logo, tagline, the cast with photos and who they play, who made it, release dates, budget and box office, and what viewers wrote. A name opens that person's page: everything of theirs in your lists, and what they're known for that isn't, one press from the wishlist. Everyone in the titles here has a page that opens at once from what's already on the server, and the people most likely to be opened (directors, creators, the stars of several titles) have their full page fetched ahead and kept small (Admin → Recommendations → People's pages). Title pages are kept on the server once fetched, refreshed behind the page when older than a day, and the admin can fetch them for the whole library ahead. [More](docs/integrations.md#more-from-tmdb-on-a-titles-page-and-people).
- **Episodes in the right order:** when a series is numbered differently by your provider (DVD order, numbered straight through), pick the matching order on its page and titles, pictures and descriptions line up for everyone.
- **Age ratings from more countries:** a title with no US rating takes your country's or another's, so parental limits cover it.
- **Rows from lists:** add a TMDB list (Oscar winners, a director's films…), collection or keyword, or an MDBList list, as a home row — or make one by choosing a genre, years, a rating, a language or a streaming service. It shows only what your providers have ("12 of 250 here"), and *See the whole list* shows what's missing.
- **Wishlist:** search for any film or series (with a TMDB key), even ones that aren't here, and get an alert when it arrives. **Import a watchlist** you exported from Letterboxd (`watchlist.csv`) or IMDb (a list's *Export*), or any CSV with a Title column: titles already here are left out, and nothing is added twice. Only the file is read; nothing is fetched from those services.

### Profiles and the household

![Admin → Profiles: each profile is a row that opens to what it can watch, its screen time and its PIN](docs/screenshots/admin-profiles.jpg)

- Unlimited profiles with 142 original profile pictures, or upload a photo. Each device remembers its profile.
- **Optional PINs,** remembered on a device for 6 months or for 30 minutes, with a lockout after wrong guesses (on the device that guessed, and everywhere after many guesses across devices).
- **Kids profiles and age limits** (five levels, read from US, UK and EU ratings). Profiles can also be limited by type (live, films, series, radio) and category. Adult content is hidden unless allowed.
- Each profile keeps its own history, My List, favourites, ratings, hidden titles, home layout, theme, subtitle style and languages.
- **Busy providers:** if someone is already using the provider's connection, it says who's watching what and offers *Take over*. Titles on several providers play from the one with a free connection.
- **Admin → Profiles at a glance:** every profile is one row that says who it is and what it's limited to (*Kids' titles only · Age limit: Teens · Screen time: school days 1 h*). A row opens to that profile's settings in sections: what it can watch, screen time, priority, then its PIN and the account buttons. A change that isn't saved yet is marked *Not saved* on the row, and a profile that asked for more time opens by itself. What goes for everyone (who may add profiles, the Guest) is in its own section underneath.
- **Priority viewers:** open a profile in Admin → Profiles and tick *Priority viewer*. When a provider has no free connection, a priority viewer automatically takes one from someone on a standard profile, and that person's screen says who needed it. Standard profiles can't take a connection from a priority viewer.
- **Guest:** turn on *Offer a Guest* in Admin → Profiles and visitors get a Guest button on “Who’s watching?” (no PIN). Each visit is its own and kept in memory only. Nothing a guest watches, likes or adds to My List is saved, it's forgotten when they leave, and it never shows up in anyone's recommendations or “also watched”. Guests can't record, message, start watch parties or change profiles and settings. You can limit guests to kids' titles or an age rating, or allow adult (18+) groups for them.
- **Together:** messages with titles and reactions, shared watchlists, and **watch parties** that keep play, pause and seek in sync, with chat and emoji reactions. A party **shares one provider connection**: the server fetches the stream once for everyone in it.
- **Your channel lists:** each profile can put its favourites in its own order, make its own lists ("Football", "Kids' channels"), and choose which list Live TV and the guide open on.
- **No adult content at all:** Admin → Languages & content → *Leave out adult (18+) content for everyone* takes porn channels and films out of the catalogue altogether, for every profile (the admin too): nothing to browse, search or play, and a profile's *Allow adult (18+) groups* then does nothing. Every device loads the new catalogue straight away. The page says what counts as adult in your lists, by the providers' categories (*FOR ADULTS*, *VOD - ADULT +18*, …). Adult content is known by its category or the provider's own mark; a title that only holds a word (*Adult Swim*, *xXx: Return of Xander Cage*, *The Hustler*, a film marked *(+18)*) is an ordinary title, and no longer needs the adult permission. Something adult left over? Tick its category under *Hidden categories* on the same page.
- **Only the parts you use:** Admin → Playback → *What’s switched on* has a switch for each extra — messages, watch parties, downloads, multiview, trailers, “pick something for me”, the play queue, the wishlist, teams and competitions, viewing statistics, the choice of looks, Home's *Right now* panel, people's pages, title logos and viewers' reviews — and one button, *Simple: just watching*, that turns them all off. A part that’s off goes from every menu and page for everyone, and the server stops answering for it; nothing is deleted, so switching it back on brings it back as it was.
- **A manager:** the admin can make a second grown-up’s profile a *manager* (Admin → Profiles; the profile needs a PIN). A manager gets a small *Manage* page: fix channels (names, logos, numbers, guide, hiding), fetch a list or guide again, see which channels are failing, deal with error reports, and answer requests for more screen time. Everything else stays the admin’s — settings, the lists’ addresses and sign-in details, profiles, PINs and parental locks, devices, backups, updates — and the server refuses it, not just the page.
- **Parental locks:** lock channels or whole categories behind a PIN. The server enforces it, and Kids profiles can't unlock.
- **Screen time and bedtime:** a daily limit (the same every day, school days and weekends, or each day), the hours watching is allowed and a bedtime, set in Admin → Profiles. The server counts and enforces it (all devices, parties and multiview together); viewers see what's left, get a 5- and 1-minute warning and a friendly *That's all for today* screen. They can *Ask for more time*: the admin gets one pop-up with *Give* / *Not today* on whatever device they're using (or the next time they open the app), and can also give extra time in Admin → Profiles.
- **Alerts** for new episodes of series you watch (or follow with the bell on the series page) and for wishlist arrivals: one per title, grouped when several arrive at once. They wait in Messages → *Updates* when no device is open. Each kind can be turned off.
- **Your viewing:** time watched by week, month and year, by type, top series, films, channels and genres, streaks and when you watch, compared with the period before, plus a **Year in review**. The admin sees household totals.
- **Play on another device:** send what you're watching to any signed-in screen, or use your phone as a remote. The remote has play/pause, seek, volume, subtitles, audio, channels and a sleep timer. You can also choose *Pick things to play here* on a phone so its Play buttons start on the TV. While another of your screens has the app open, a remote button appears at the top of the app on your phone (with a dot while it plays). The phone remote also has arrows, OK and Back for moving around on the TV, buttons for Home, Live TV, Guide, Movies and Series, a number pad for channels, searching by typing on the phone, and previous/next episode. Your own profile's screens connect straight away. To use someone else's screen as a remote (the admin's phone, a parent's on the kids' TV, anyone's), the phone asks first: the screen shows *Allow* / *Don't allow*. Until it's allowed, the phone doesn't see what's playing there. An allowed phone can control the screen for 12 hours, or until that screen switches profile. The screen can stop it from the toast that confirms it, and a *Don't allow* holds for a minute. On a TV, Profile menu → *Control from your phone* shows a QR code that opens that TV's remote on your phone.

### Phones, tablets and TVs

- Phone, tablet and desktop layouts. On phones the full app is there: Home, Live TV (with the guide and radio), Movies, Series, My List, search, messages, admin and every filter.
- **TV mode** turns on by itself on smart-TV browsers. Everything works with arrow keys and the remote's OK, Back, Menu/Info and media keys. The app is plain ES5 with fallbacks, so it also runs on older TV browsers.
- **Sign in a TV with your phone:** the TV shows a code and a QR code, and you approve it on a phone that's already signed in.
- **Your remote, your buttons:** Settings → *Remote and keyboard* sets what the coloured buttons, number keys, Menu/Info, media keys and a few spare keyboard keys do (guide, Live TV, last channel, subtitles, sleep timer, multiview, a favourite channel…). A *Press a button* tester shows what any button is called. Each device keeps its own; your profile's default follows you.
- **Quick launcher:** <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd> on a Mac), a held OK on Search, a remote button, the profile menu or the button on the Search page. Type to jump to any page, admin tab or setting, switch profile, play a channel ("ch 101"), open a title, or do something ("sleep timer 30 min"). Typos are forgiven and recent picks come first.
- Installable as an app (PWA). Media keys and lock-screen controls work, and the screen stays on while playing.
- **An icon on the TV's home screen** (optional): [`tv-apps/`](tv-apps/README.md) has three thin apps — Android TV / Fire TV, Samsung (Tizen) and LG (webOS) — that ask once for your server's address and open it full screen, with the remote's Back button handled. The Android TV / Fire TV one is ready to install from each release ([`superstation-tv.apk`](https://github.com/austin-72/superstation-iptv/releases/latest/download/superstation-tv.apk)); the others are built with the TV maker's tools. They are wrappers around the same pages, not second players, and haven't been tried on real TVs yet. There is no Roku app: Roku doesn't run web pages.

### Look and accessibility

<img src="docs/screenshots/themes.jpg" alt="The Look settings: 26 themes, including dark, OLED black, high contrast and light themes" width="560">

- 26 themes (dark, OLED black, high contrast, light and more), or match the device.
- **Checked for accessibility:** 47 pages and states (every main page, every Admin section, a title, the player and its menu, sign-in and the profile picker) are run through the axe checker against WCAG 2.2 A and AA in dark and light looks, on a desktop, a phone and a TV layout, and come back clean. What that covers: names for every control, roles and states a screen reader can follow, contrast, and keyboard reach. What it can't: how it actually sounds in a screen reader, which hasn't been tested with one.
- **Posters with a little life:** a poster settles in with a small rock when its picture arrives, and the posters in a row lean gently as you scroll it left or right, then nod back when it stops. Settings → *Reduce motion* (or the system's reduced-motion setting) turns it off.
- **An idle screen on TVs:** after 10 minutes with nothing pressed and nothing playing, big pictures of titles here, one after another, with the time (easier on the screen than a still page). Any button brings the page back; OK opens the title. Settings → Look sets it for any device, or never.
- **A moving background:** soft glows in the theme's colours drift slowly behind the posters, taking a minute or more to cross the screen. It's turned off on the player and the guide. Settings → Look → *Moving background* switches it off, and *Reduce motion* holds it still. TVs, games consoles and very small devices get neither the background nor the poster animations unless you turn them on there, so they stay quick.
- **Light catalogue for TVs and games consoles:** a PlayStation's browser runs out of memory on a big catalogue and the page just dies. So TVs, consoles, and any device where loading didn't finish twice in a row get a lighter one: the same titles at about half the size, sent in small pieces. Films' stream addresses are fetched when you press play, and nothing is kept on the device between visits. Settings → Look → *Light catalogue on this device* turns it on or off for that device. On these devices a catalogue update doesn't reload while something is playing, and reloads at most every 20 minutes.
- **Playing on a PlayStation or TV:** a TV's own video player fetches the stream without the page's sign-in. So on these devices the server's streams (converted ones, the relay, your own files) are given a signed address that works for a day, like the one for casting. A PlayStation is only sent H.264 video, even though it claims to play HEVC and AV1. A picture that is playing is no longer mistaken for a black screen and switched to a converted stream partway in, and a stream played as it is gets a little longer to start, since a TV's player is slower to get going.
- **Downloading a series:** a series' page has a Download button, and the episode list a *Season* one, to download a season, the whole series or the episodes not watched yet, in one quality. Episodes already downloaded are left out. Kept in the app (on https), they download one after another in Downloads; as files, the browser saves them one by one, named like *Harbor Lights S01E01 Low Tide.mp4*, and may ask once whether the site may save several. Films and single episodes download as before (their page's Download, an episode's ⋯ menu). Not on TVs and games consoles, which can't keep videos.
- Keyboard access everywhere, labelled controls and visible focus, reduced motion, adjustable text size and subtitle styling.

The detail of what changed and was fixed, release by release, is in [CHANGELOG.md](CHANGELOG.md).

### For the admin

![Admin → Channels: the channel editor with search, filters, and an Edit button on each channel](docs/screenshots/admin-channels.jpg)

- **Lists:** M3U/M3U8 links or uploads (gzip, any text encoding), Xtream Codes (live, films and series, with an M3U fallback), and folders of video files on the server. Lists are merged in the order you choose and refresh automatically.
- **Provider accounts:** expiry, connections allowed and in use, with a warning two weeks before an account runs out.
- **How many streams at once?** The pulse button on a list tests the provider's real limit for live TV, series and films (up to 6 each). It finds where the provider refuses another connection or cuts an older one off, and uses that result from then on.
- **More kinds of lists:** MAC portals (Stalker/Ministra), and Jellyfin, Emby or Plex libraries, whose films and series play straight from the media server.
- **Channel editor** (Admin → Channels): rename, renumber, re-logo, recategorise, reorder, hide and lock channels, singly or in bulk; pick a channel's guide by hand and shift guide times; channels with no listings get placeholder blocks. Changes survive list refreshes.
- **Channel health** (Admin → Channel health): every play counts toward each channel's and provider's record (what worked, by which route, and the error when it didn't), so you can see providers' 7-day success rates, the channels failing now and which backups work. Hide a dead channel or play its backup first in one click. An optional night-time checker tests channels one at a time, only when that provider is free, and stops the moment someone presses Play. Channels that keep failing get a small "may be down" mark in Live TV and the guide.
- **Find guides and logos** (Admin → TV guides): suggests guides and logos for channels that have none, from the free iptv-org and epg.pw databases, with how sure each match is. Nothing changes until you accept a match.
- **Your own 24/7 channels** (Admin → My channels) made from a category, genre, collection or titles you pick, with a guide. They play with the normal player, so there's no extra work for the server.
- **Clean-up rules:** category rename, merge and hide rules, language detection from tags and prefixes (`EN|`, `[FR]`, `(DE)`) — and, for a film or series whose language a provider only hints at (a whole category marked "EN", or nothing), TMDB's original language, so a Korean film in "|EN| FOREIGN MOVIES" is shown to the profiles that watch Korean (not for cartoons and children's titles, which are usually dubbed; Admin → Languages & content) — and fixes for wrong posters ("Wrong poster or details?" on any title fixes it for everyone).
- **Huge lists:** titles in languages nobody in the household uses (no profile, and not the server default) are left out of the catalogue altogether, so a provider with millions of titles in a dozen languages costs only what you can watch; adding a language brings them back after a rebuild of a few minutes. The catalogue goes to devices 100,000 titles at a time (live channels first), so the app opens before it has all arrived. Admin → Lists shows each list's live channels, series and films with duplicates combined, and how many only that list has.
- **Duplicates and names:** the same film or series in copies the household watches the same way (English, multi-language, "English dubbed") becomes one entry, its own-language copy playing first and the others as backups; a series built from a playlist's episodes joins the provider's series of that name, with each episode once; a channel listed without a country joins the one country that name has ("USA" and "US" are one). A country tag keeps "The Office (US)" and "(UK)" apart. Shelf tags in front of names ("VIP| ", "TV| ", "NA - ", "EN| " on series), language tags at the end ("_msub", "_fr", "-esp"), stream notes ("[Geo-blocked]", "[EVENT ONLY]") and quality marks ("ᴴᴰ", "Ⓖ") come off; editions such as "(IMAX)" become a note; numbered event channels ("US (ESPN+ 310) | Pacific vs. Denver …") show the channel with the game beside it. Titles that are the same TMDB entry are one title whatever each provider calls them ("BMF" / "Black Mafia Family", "Bloodsport 2" / "Bloodsport II", "Austin Powers 2: The Spy Who Shagged Me" / "Austin Powers: The Spy Who Shagged Me", "Dr. Seuss How the Grinch Stole Christmas"), with every copy — two from the same list too — as a source, and take TMDB's title — when the match is sure: TMDB's title is clearly the provider's, or someone picked the entry by hand. So are a series number or collection name in front ("JAMES BOND 05 You Only Live Twice"), a name given two ways ("Vampire Carnival, Crave"), notes about the copy ("- With English Subtitles"), and a film whose copy's own details from its provider give that TMDB number and run as long as the film ("Black Box (Flight 298)"). Pieces of one event or film stay apart ("UFC 311 (Prelims)" and the main card, "Part One" and "Part Two", Monday's and Tuesday's show). A title with no year isn't matched to a film that came out after the list had it ("Resident Evil" added in 2020 isn't the 2026 film), and a provider's TMDB number for another film years apart ("Fall" from 2022 given "Fall 2: Deadpoint"'s) is ignored and the name looked up instead. Tags after the year ("Hope - 2026 CAM SUB") and notes about the copy ("- With English Subtitles", "-PREHD", "(James_Bond)") come off, a name that's only part of a better-known film's title isn't matched to that film ("Men" isn't "12 Angry Men"), a name one letter off TMDB's ("Hopeu") counts as the same, and copies of one film in two languages the profile watches ("L'Étrange Noël de monsieur Jack" and "The Nightmare Before Christmas") are shown once, in the profile's own language.
- **Overview and statistics:** a live *Providers and watching now* dashboard: each provider with its account (status, expiry, connections allowed and in use) and what each device plays from it — how (direct through the stream relay, or why the server carries it), bitrate, buffering and dropped frames — server conversions, playback routes used, and time watched. **Watching at once** shows how many streams each provider served at the same time (counted every minute), its busiest moments, a week grid of when it's busiest, and how long each account sat at its connection limit or turned someone away, so you can tell when you need more connections. **Test my connection** checks each device's speed to the server and the provider.
- **Playback settings:** routing (*direct first*, *always through the server*, *direct only*), *switch to a working copy quickly* (when the copy playing fails or is slow to start, the others are tried all at once and the quickest one that works is used), transcoding limits, hardware acceleration (VAAPI, QSV, NVENC, VideoToolbox), and HTTP/SOCKS5 proxies per list.
- **Stream relay:** run a small relay on a VPS of your own and viewers' direct streams go through it instead of straight from the provider. The provider never sees your home's or viewers' addresses, your server still carries no video, and streams that need special headers or block web players play directly too. The relay can also reach providers through your proxies (each list's own, or one you pick) or through a VPN (any service gluetun supports, with a kill switch), so providers see the proxy's or the VPN's address. Films and episodes are fetched whole onto the relay's disk, and several people can watch films from an account that allows only one connection: the relay shares it, keeping 10 minutes ready for everyone, and Statistics shows when it couldn't keep up. Everything this server reads from those providers goes through the relay too (conversions, downloads, recordings, other apps, channel checks), and streams a browser can't play as they are are converted in the browser when it can. See [the stream relay](docs/stream-relay.md).
- **Other apps:** an **Xtream Codes login per profile** for TiviMate, IPTV Smarters and other apps, an **HDHomeRun tuner** for Plex, Jellyfin and Emby, and the merged list and guide as M3U/XMLTV links.
- **API & automations:** API keys with scopes, and signed webhooks, for Home Assistant and scripts (what's playing, play on a device, pause, change channel…).
- **Error reports:** when something goes wrong on any device (a bug, a title that won't play, a frozen page, an app that won't start on an old TV), the device tells the server automatically. Each report has the error with the file and line of code, the device and browser, what was playing and how each way of playing it failed, and the last clicks, keys, pages and server calls before it. Admin → **Error reports** groups them, shows how often and on which devices, and has *Copy report* and *Mark fixed*. Viewers can also send their own with **Report a problem** in the player ("Won't play", "No sound"… plus a note), shown with their note on top. Passwords, PINs and stream logins are never included.
- **Backups:** nightly backups (kept in `data/backups`), plus one-click backup and restore of all settings and profiles.
- **Quick restarts:** the finished catalogue is saved (`data/catalog.snapshot`, left out of backups), so a restart puts it back in seconds instead of reading every list and putting millions of entries together again; devices that already have it don't download it again. When something it's made from changed (a list, a setting, an update), it's built again in the background while the saved one is used. Big lists are read on a separate thread and guides in the background, reading only the channels your lists use, so the server keeps answering while they load (guides over 512 MB used to be skipped and downloaded again at every start).
- **Never a blank page:** a small front process holds the web port. While the server starts or restarts, visitors see “Back in a moment” (the page carries on by itself), and when the server stops after an update the front starts it again straight away. `NO_RESPAWN=1` turns it off.
- **Updates without restarts:** when new files arrive in the app folder (an update `.zip` uploaded in Admin, or files copied into the folder when running from source), new web-app files are picked up and open pages reload. (In Docker the app folder is part of the image: update by pulling the new image, `docker compose pull && docker compose up -d`.) New server files wait until *you* restart the server (Admin → Backups & updates has a *Restart now* button); it never restarts on its own unless you set `SELF_RESTART=1`.

**More detail:** [Watching: player extras, multiview and watch parties](docs/watching.md) · [Channels, the guide, your lists and parental locks](docs/channels-and-guide.md) · [More lists, 24/7 channels and other apps (Xtream login, HDHomeRun)](docs/sources-and-other-apps.md) · [Subtitles, rows from lists, wishlist and alerts, your viewing, dashboard, speed test, error reports and automations (Home Assistant)](docs/integrations.md) · [The stream relay: direct streams without showing your address](docs/stream-relay.md)

---

## How playback works

Web IPTV players often fail because the browser blocks video from another site unless that site allows it (CORS), and many providers don't. This player checks what the browser would be allowed to do, provider by provider, and then uses the most direct route that works:

| Route | When it's used | Server load |
|---|---|---|
| **Direct** | The provider allows web players, or the browser's own player can play it (MP4, and HLS on Safari, Android, TVs and current Chrome/Edge) | None |
| **Direct video, playlist via server** | Only the playlists are blocked; the video still comes straight from the provider | A few KB |
| **Another copy, direct** | This copy can't play directly but another provider's copy of the same title can | None |
| **Converted in the browser** | MKV/TS files, or sound browsers can't play (AC-3, E-AC-3, FLAC), converted inside the page with [Mediabunny](https://mediabunny.dev) | None |
| **Through your stream relay** | When you run one (Admin → Network & proxies): every direct stream, so providers never see your home's or viewers' addresses | None (the relay carries it) |
| **Relayed by the server** | Streams that are blocked completely, need special headers, or are http on an https page | Bandwidth only |
| **Converted on the server** | What's left: DTS sound, AVI/WMV/Xvid and other formats browsers don't play, UDP/RTMP, or a quality you picked. ffmpeg repackages what the device can decode (H.264; HEVC, AV1, VP9 where it has them) and re-encodes the rest | CPU |

<details>
<summary>The details, for the curious</summary>

Before playing, the server asks the provider exactly what the browser would be told: the same Origin header, every redirect hop, and the playlist and segments checked separately. It remembers the answer per provider, so zapping doesn't open extra connections.

1. **Direct, full controls.** The provider allows web players. hls.js, mpegts.js or Shaka read the stream straight from the provider. If a redirect is what blocks it, the browser is given the final address instead.
2. **Direct, built-in player.** No permission needed: MP4/WebM films play in every browser, and HLS plays on Safari, iPhone/iPad, Android, most smart TVs and current Chrome/Edge.
3. **Direct, HLS copy.** A raw MPEG-TS channel from an Xtream Codes panel is also offered as HLS (`/live/user/pass/123.m3u8`), which the browser's own HLS player tries even when the account doesn't list HLS.
4. **Direct video, playlist via the server.** When only the playlists are blocked, the server passes on the playlist text and the browser fetches the video itself.
5. **Another copy, direct.** The player checks up to three other copies (other providers) for a direct route first, skipping any whose connection someone in the household is using.
6. **Converted in the browser.** MKV and MPEG-TS films and episodes, and files with AC-3, E-AC-3 or FLAC sound, are read straight from the provider and remuxed in the page. The picture is copied (or re-encoded when the browser can't take it) and the sound becomes AAC or Opus. This needs WebCodecs (Chrome, Edge, Safari 16.4+, Firefox 130+) and a provider that lets web pages read its files. Turn it off for a profile with the `noBrowserConvert` preference.
7. **Through the server (relay).** The last resort for streams that are blocked completely, need special headers, or are http on an https page. It still uses one provider connection per viewer, as direct would.
8. **Convert on the server.** For DTS sound, live channels with AC-3 sound, UDP/RTMP, a quality you picked, or a provider that doesn't let web pages read its files.
9. **Backup sources.** When the same channel or title is in several lists, any copy can take over. When the one playing fails or hasn't started after a few seconds, the server tests the others at the same time (through the relay when there is one, one per provider account, never on an account that's full) and the player goes straight to the quickest that works.

**Which copy plays first.** For films and episodes the browser says what it can play by itself (MKV, HEVC, Dolby sound, in-browser conversion), and the server ranks each copy using the codecs the provider reports.

**http streams on an https site.** Browsers refuse plain-http video on an https page unless the viewer allows *insecure content* for the site (Chrome/Edge: the icon left of the address → Site settings → Insecure content → Allow). The player checks for this and then plays such streams directly. *Settings → http streams* shows the state and the steps. You can also set a plain-http *direct address* in Admin → Network & proxies, which devices switch to for http-only providers.

**Direct streams helper.** On desktop Chrome, Edge, Brave or Opera, an optional small browser extension (in `extension/`, download it from Settings → Direct streaming) makes every stream direct. It only adds the permission header to responses for requests made by this site's pages.

**Downloads, casting and audio tracks.** Downloads come straight from the provider when it allows it, either as they are or converted to MP4 in the browser. Casting gives the Chromecast the provider's own address when it can play it. Sound tracks are switched by the browser itself, or by the in-browser conversion.

**Provider accounts that allow few connections.** What the server itself reads beside the video (seek-bar pictures, the tracks and subtitles inside a film, intros, downloads) is counted with what people watch. It only starts where the account has a connection to spare, and stops when somebody presses Play and needs it. So on an account that allows one, there is none of it while a film plays from it, unless the stream relay already has the whole film. Intro detection needs 3 or more connections.

Still needing the server: streams that need headers browsers can't send, an admin's proxy for video, RTMP/RTSP/UDP, DTS sound, subtitles stored inside a file (picture ones are only copied out; the browser draws them), your own media folders, and background work such as preview pictures and intro detection.
</details>

---

## Configuration

Almost everything is set in the **Admin** screen and saved in `data/`. These are the start-up options:

| Environment variable | Default | What it does |
|---|---|---|
| `PORT` | `8080` | Port to listen on (or `"port"` in `defaults.json`, or `--port`) |
| `HOST` | `0.0.0.0` | Address to listen on |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where accounts, lists, caches and history are stored |
| `SITE_PASSWORD` | — | A starting site password, to skip the setup page's (for example when setting it up for someone else). The admin can change it in Admin → Security. Without it, the password is chosen on the setup page |
| `TZ` | — | The time zone, e.g. `Europe/London`. Not needed: it's taken from the browser that sets the server up, and Admin → Security changes it. Set here, it wins |
| `ALLOWED_HOSTS` | — | Extra host names to answer to before the server is set up, or while an older install still has the default password (see [Security](#security)). Only for names with a dot in them, such as `tv.example.com`: IP addresses and a computer's one-word name always work |
| `CSP` | on | Set to `off` to stop sending the Content-Security-Policy and frame-protection headers (or `"csp": false` in `defaults.json`). Only if a device or a proxy in front ever needs it (see [Security](#security)) |
| `WHISPER_BIN`, `WHISPER_MODEL` | — | A speech-to-text program and its model, for [subtitles made from the sound](docs/integrations.md#subtitles-made-from-the-sound). Not needed when they are in the data folder's `whisper` folder ([one script puts them there for Docker](docs/integrations.md#setting-it-up-with-docker)). Without a program that part is simply off. |
| `TRUST_PROXY` | off | Set to `1` behind a reverse proxy, so the real client IP and https are used (the last address in X-Forwarded-For that isn’t local or Cloudflare’s) |
| `HTTPS_CERT`, `HTTPS_KEY` | — | Paths to a certificate and key, so the server speaks https itself |
| `HWACCEL` | — | `vaapi`, `qsv`, `nvenc` or `videotoolbox` for hardware transcoding. Tested when the server starts; falls back to software if it fails. Docker Desktop on Windows or Mac can't pass Intel or AMD graphics through |
| `VAAPI_DEVICE` | `/dev/dri/renderD128` | Render device for VAAPI |
| `FFMPEG_PATH`, `FFPROBE_PATH` | `ffmpeg`, `ffprobe` | Where ffmpeg is installed if it isn't on the PATH |
| `MAX_MEMORY_MB` | 60% of the computer's memory (4–12 GB) | How much memory the server may use for its own work; big catalogues and guides need room. In a container with a memory limit of its own it's 60% of that limit. It never goes under 4 GB by itself, so for a container limited to less than about 7 GB, set it here to about 60% of the limit |
| `SELF_RESTART` | off | Set to `1` to let the server restart itself after an update |
| `PUID`, `PGID` | — | Docker only: the host user and group to run as (the data folder is given to them on start-up) |
| `NO_RESPAWN` | off | Set to `1` to run the server without the small front process (no “Back in a moment” page, and nothing starts it again after an update) |
| `CONVERT_TMP` | the data folder's `tmp` (a temp folder in Docker) | Where conversions write their pieces while they play |

### Branding

**Admin → Brand** sets the site name, logo and accent colour. To ship a build that's already branded, put a `defaults.json` next to `server.js` (see `defaults.example.json`):

```json
{ "brand": { "name": "Our TV", "accent": "#e50914" }, "sitePassword": "something-better" }
```

`defaults.json` only sets starting values. Anything changed in Admin takes priority.

---

## Security

- The site password and PINs are hashed (scrypt). Sessions are http-only cookies, and sign-in attempts are rate-limited.
- Every API request needs a custom header, so other websites can't act on your behalf (CSRF).
- **A new install has no password at all** until its admin chooses one on the setup page, which only answers devices on the home network (and only until it's done). Until then, and while an older install still has the default password `changeme`, the server only answers to addresses a home network uses: localhost, IP addresses, a computer's one-word name (`http://nas:8080`), names ending in `.local`, `.lan` or `.home.arpa`, and Tailscale's `.ts.net`, plus any names in `ALLOWED_HOSTS`. After that, any host name works.
- Streams are relayed through signed, expiring links only.
- **A Content-Security-Policy on every page:** script runs only from the server itself (and Google's Cast library) — never from text written into a page. Titles, channel names and guide entries come from providers and are escaped wherever they're shown; this is the backstop should one ever be missed. Other sites can't show the app in a frame. Pictures, video and requests may go anywhere, since that's the providers. If something is ever stopped by it, it's reported in Admin → Error reports; `CSP=off` turns it off. (A proxy in front that adds scripts of its own to pages — Cloudflare's Web Analytics or bot checks — will find those stopped; the app doesn't need them.)
- The bundled players are pinned releases, listed with their versions and checksums in [VENDOR.md](VENDOR.md) and checked by the tests. To report a vulnerability, see [SECURITY.md](SECURITY.md).
- **To use it outside your home network,** give it an https address: see [Away from home](#away-from-home).

## Data

Everything lives in `DATA_DIR`. What only this server has, and a backup holds:

| | |
|---|---|
| People and settings | `accounts.json` (profiles, PINs, signed-in devices), `settings.json`, `avatars/` (uploaded photos), `users/` (each profile's history, My List and settings, with its saved recommendations in `<profile>.recs.json`), `viewing/` (daily viewing totals), `screentime.json` (screen time rules, today's minutes and requests for more), `social.json` (messages), `wishlist.json` (wishlists, followed series and alerts), `shows-seen.json` (the episodes already here, so alerts are for new ones), `follow.json` (teams and competitions, and the event-channel setting), `homelists.json` (Home rows from lists), `bans.json` (addresses the admin has turned away for a while) |
| Lists and channels | `lists/` (your lists; the copies of what providers sent are left out of backups, uploaded playlists aren't), `channels.json` (channel edits and locks) and `logos/`, `mychannels.json` (24/7 channels) and `mychannels-logos/`, `health.json` (channel health), `guidefinder.json`, `concurrency.json` (streams at once per provider: every minute for 48 hours, hourly for 120 days) |
| Titles put right | `tmdb-map.json` (which TMDB entry each title is), `tmdb-fixes.json` (matches corrected by themselves), `copy-splits.json` (copies that were another film of the same name), `bad-copies.json` (copies you've hidden), `copy-lens/` (how long each copy really runs), `episode-names.json` (what series were called, so what was watched is found again after a new name), `markers.json` (intros and credits) |
| Other apps and services | `outputs.json` (Xtream logins and tuner) with `outputs-ids.json`, `integrations.json`, `apikeys.json`, `webhooks.json`, `mdblist.json` (ratings from MDBList), `sd-cache.json` (the Schedules Direct sign-in), `subtitles/` and `gen-subs/` (subtitles fetched, and made from the sound) with `sub-sync.json` (their timing) |
| Statistics and errors | `stats.json` (playback statistics), `error-reports.json` (with a readable copy, `error-reports.txt`) |
| Recording | `dvr.json` (recordings, series rules and DVR settings) |

Backups leave out what's too big or can be fetched again: `recordings/` (the recordings themselves, unless Admin → DVR names another folder), `backups/` (the nightly backups), `epg/` (TV guides), `meta/` and `meta-eps/` (titles' and episodes' details from TMDB), `people/` (actors' and directors' pages), `catalog.snapshot` (the finished catalogue, for quick restarts), `cache/`, `tmp/` and `whisper/` (the speech-to-text program, if you put one there). Of these, all but `recordings/`, `backups/` and `whisper/` are safe to delete while the server is stopped: they're made again by themselves, though fetching the details of a big catalogue takes hours.

Passwords, PINs and API keys are stored hashed. What the server has to send on is stored as it is (your providers' logins, keys for TMDB and others), so keep the folder and its backups private. Files are written to one side and then put in place, with a `.bak` of the last good one. Copy the folder to back it up, or use Admin → Backups & updates.

## Limits

- Converting on the server uses CPU. A small machine can handle a few transcodes at once; repackaging costs very little. **Admin → Playback** sets the maximum.
- DRM: ClearKey works, and so does Widevine/PlayReady where the browser supports it and the playlist provides a licence URL. Nothing is decrypted on the server.
- Casting to Chromecast falls back to the server's address when the Chromecast can't play the provider's, so the server must be reachable from the Chromecast.
- Intro detection needs at least two episodes of a season.
- The PlayStation browser has no Web Audio, so Volume boost, clear dialogue, night mode and holding the sound back aren't offered there, and its player fetches streams without the page's sign-in, so the server's own streams are given signed addresses there.
- Smarter categories work from what each provider and TMDB say: a title with no TMDB details yet is grouped by its genres and its provider's category until the details come in.
- A recording holds one of the provider's connections for as long as it runs, like a viewer. When none is free at the start time it waits, and gives up if none comes free before the programme ends.

---

## FAQ

**Does it come with channels?**
No. You add your own M3U playlists, Xtream Codes accounts or video folders.

**What does the server need?**
Very little bandwidth or CPU when streams play directly: any machine that runs Node.js 20 or later or Docker, such as a mini PC or a NAS. Memory depends on the size of your lists: a few GB for very large provider catalogues and TV guides. Server-side conversion needs ffmpeg and some CPU, or a GPU with hardware acceleration.

**Will it use up my provider's connections?**
It's careful with them. What the server reads for itself only takes a connection that's free, and gives it up when somebody wants to watch. It shows who is using each one, and lets you test the real limit (Admin → Lists → pulse button). Priority profiles get first claim.

**Which browsers work?**
Current Chrome, Edge, Firefox and Safari on computers and phones, and smart-TV browsers (Samsung Tizen, LG webOS, Android TV, Fire TV) back to about 2015.

**Can I use it with VLC, Kodi or TiviMate too?**
Yes. Turn on the Xtream Codes login in Admin → Other apps and sign TiviMate or IPTV Smarters in with a profile's login, or add it to Plex, Jellyfin or Emby as an HDHomeRun tuner. There are also plain M3U and XMLTV links for VLC and Kodi. See [using this with other apps](docs/sources-and-other-apps.md).

**Why do I see the same film twice?**
Usually because providers name it differently and nothing says they're one film yet. Copies become one title when TMDB matches them to the same entry and the match is sure (the names clearly agree, or the year agrees with the provider's own TMDB number); a provider's number that points at a film from years earlier or later is ignored. New matches are put together the next time the catalogue is built, which happens by itself after the TMDB lookup. If two titles still show, "Wrong poster or details?" on the wrong one fixes it for everyone.

**Can it group things by Netflix, Disney+, Hulu and so on?**
Yes: turn on **Smarter categories** in Admin → Categories. Live TV, the guide, Movies and Series are then grouped by network and streaming service, genre, sport, holiday, theme and studio, with Trending, Popular and Top rated from TMDB. Each kind and each category can be turned off or renamed, and you can add your own.

**Can it record?**
Yes. Record a programme from the guide or a channel's schedule, *Record this* in the player, or *Every episode* for a series. The server saves the stream as it comes (no converting), so it needs ffmpeg and disk space, not CPU. Each running recording uses one of the provider's connections. Admin → DVR sets who may record (everyone, priority profiles only, or nobody), where recordings go and how long they're kept.

---

## Keyboard shortcuts

<details>
<summary>Player keys (press <kbd>?</kbd> anywhere to see them in the app)</summary>

| Key | Action |
|---|---|
| Space / K | Play / pause |
| ← / → | Back / forward by your skip length (10 s unless you change it; Shift: 60 s) |
| J / L | Back / forward by your skip length |
| ↑ / ↓ | Volume (live TV: change channel) |
| , / . | Frame step |
| < / > | Speed |
| F, M, P | Fullscreen, mute, picture-in-picture |
| C / A | Subtitles / next audio track |
| G / H | Subtitles 0.1 s earlier / later (live TV: Shift+G, as G opens the guide) |
| S | Skip intro or credits |
| N | Next episode (or the next thing in your queue) |
| B | Bookmark here |
| I | Stats (live TV: what's on) |
| X / G | Previous channel / guide (live TV) |
| / | Search (outside the player) |
| Ctrl+K / ⌘K | Quick launcher: pages, settings, channels, titles and actions |
| ? | Show these keys |
| Menu / Info (remote) | Options for the highlighted poster or channel (My List, hide, download…) |
| Esc / Back | Close |

On a TV remote, hold OK on Search for the quick launcher. The coloured buttons, number keys (outside live TV), Menu/Info and media keys can be given other jobs in Settings → Remote and keyboard.

On phones, double-tap the left or right side of the video to skip back or forward, and swipe up or down on live TV to change channel.
</details>

## Other languages

The app can be shown in other languages: French is done, and each device uses its browser's language or the one chosen in Settings → This device. Want it in yours? A language is one file in `web/lang`, and [docs/translating.md](docs/translating.md) says how to write one. Anything not translated yet is shown in English, so a language can be added a part at a time.

## Development

```bash
DEV=1 node server.js        # rebuilds the front-end bundle on every request
npm test                    # unit tests (language detection, playback checks, duplicates, guides, connection test…)
python3 test/ui/tvreach.py http://localhost:8080   # checks everything can be reached with a TV remote
```

[ARCHITECTURE.md](ARCHITECTURE.md) is a one-page map of which file owns what. Every push runs the tests on GitHub (`.github/workflows/tests.yml`); a new version number in `package.json` publishes the Docker image (`image.yml`).

The front end is plain JavaScript and CSS in `web/`, with no build step. Files are joined in the order given by `web/order.json`, and the code avoids optional chaining (`?.`) and `??` so older TV browsers can run it.

## Licence

MIT. Bundled players: hls.js (Apache-2.0), mpegts.js (Apache-2.0) and Shaka Player (Apache-2.0). In-browser conversion uses Mediabunny and its AC-3 decoder (MPL-2.0). All of them are in `public/vendor/`; [VENDOR.md](VENDOR.md) says which release each is.
