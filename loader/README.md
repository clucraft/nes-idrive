# NES game loader

A small service for the head unit that lets the [NES app](../README.md) take games from a phone: **Add games from a phone** in the app shows a QR code, the phone opens the page behind it and picks `.nes` files, or `.zip` files with them inside, and they are in the app's menu.

It exists because an app cannot do this on its own: the head unit's firewall drops every connection to an app. The loader is the part that may open a port. It is optional; without it the app works as before, and games come from a USB stick or over SSH.

It also reads a **USB gamepad** for the app, and plays a **game's sound**, neither of which an app can do: [A USB gamepad](#a-usb-gamepad) and [A game's sound](#a-games-sound), below.

> **Tried on one car, in part** (2026-11-19 and 20). There the MGU Store installed the loader, the NES app reached it, and an Xbox One S pad on a cable worked as the gamepad. Games from a phone got as far as the page with 0.2.2: a phone on the home Wi-Fi the car had joined opened it, so the phone got through the head unit's firewall there (by the loader's rule, it is taken: the journal was not read). The game it sent was not saved ("the car could not save it (EACCES)"): the page ran as the wrong user, outside a folder the right one cannot enter from outside either. 0.2.3 mends both and saves a game in a copy of that car's folders on a PC, and the car's owner reports that a game sent from a phone is saved and plays now (which version was on the car was not read). The car's own Wi-Fi is untried. A game's sound was heard there (2026-11-20, the loader 0.3.0 and the app 0.6.0, as read from the head unit), by its owner's report. `.zip` files (0.4.0) have not been on a car.

## Using it

1. In the MGU Store, from the source `clucraft/nes-idrive`: install **NES** first, then **NES game loader**.
2. **Restart the head unit once** (the Store's Settings → Restart head unit). The loader's socket is made at a start, and the head unit only then knows the loader as something that may stop without the unit restarting.
3. In the NES app: **Add games from a phone**. With the phone on the same Wi-Fi as the car, scan the code and pick the files. That is the Wi-Fi the car has joined, such as your home Wi-Fi or the phone's own hotspot; or the car's own Wi-Fi, which a phone is on for wireless CarPlay or through the car's hotspot.
4. **BACK** closes the page. The games are on the app's shelf, with their covers.

**Covers** (since 0.5.0). The page finds each game's box art by its name and sends it after the game; a game it finds none for has *Pick a picture*, which takes any picture on the phone, and *Find cover* to look again. The switch *Find covers by name* at the top turns the lookup off. See [A game's cover](#a-games-cover).

The page can also take a game out again, and its cover with it. It works while the screen with the code is up, for 15 minutes after the last game at most.

## What runs, and as whom

| | runs as | does |
|---|---|---|
| `service.js` | root | answers the NES app on `/run/clucraft-nes-loader.sock`; puts the page's port into the firewall and takes it out; starts the page; starts `nes-usbpipe` and tells the app the gamepad's buttons |
| `page.js` | the NES app's own user | listens on the car Wi-Fi; checks and writes the games, and their covers |
| `nes-usbpipe` | the NES app's own user, in the group of the head unit's USB devices | passes a gamepad's USB packets on, while the app's drawn screen shows |
| `nes-sound` | `nobody`, in the group of the head unit's sound devices | plays a game's sound into the head unit's sound mixer, while the game runs |

- **Started by the app, never at boot.** systemd starts the service when the NES app connects to the socket. Two minutes after the app is gone it ends. Nothing of it runs while the app's screen was never opened.
- **Only the NES app can ask.** The socket belongs to the NES app's own group (`sockgroup.js`), not to the group every app is in.
- **The port is open only while the screen is up.** One rule per chain, for the Wi-Fi's interfaces and port 8493 only, each with the comment `clucraft-nes-loader`. They go when the app leaves the screen, when the time runs out, when the service stops for any reason (`ExecStopPost`), and when the loader is removed.
- **Which Wi-Fi:** the car's own (`wlan_bridge`, where a phone is for wireless CarPlay or on the car's hotspot), and since 0.2.2 a Wi-Fi the car has joined (`wlan0`, `wlan1`: a home network, a phone's hotspot) when the app asks for it. The app asks while its setting *Add games over the Wi-Fi the car is on* is on, as it is at first; the code on the screen is then for that Wi-Fi. On a joined Wi-Fi the head unit is a guest: whoever else is on that network can reach the port while the screen is up, though not the page without its address. Switch the setting off for a network you do not trust; the page is then on the car's own Wi-Fi alone, as before 0.2.2. The car's other networks are never opened.
- **The address is the key.** The page is at `http://<car Wi-Fi address>:8493/<20 random characters>/`, new each time. Without those characters every request is "not found"; after 100 such requests the page closes. It is plain HTTP, so anyone already on that Wi-Fi who sees the code can use it for as long as it is up.
- **The page is not root.** It runs as the user the NES app runs as, so it can write where the app can and nowhere else. That user is the number in the name of the app's folder (`oap_<number>`); the folder's owner is whoever installed the app, the MGU Store's user on a car, and till 0.2.3 the loader took that one. The page is started inside the app's data folder, because the app's user alone does not get there: the way leads through a folder that opens only to a group the head unit gives its apps' processes, and a process started as another user keeps no such group.
- **What it takes:** files that start as an iNES file does, 8 MB at most, 64 MB and 1000 games in all, under a name with folders and odd characters taken out, ending in `.nes`. They go to the app's `data/roms/` folder, which the service finds itself; a request cannot name a folder.
- **A `.zip` file** (from 0.4.0) is taken for the `.nes` files inside it: each is checked as above and saved under the name it has in the archive, without its folders. The archive is held in memory, 32 MB at most, and is not kept. The page's own code reads it (`zip.js`), no program of the head unit's: a file in it that unpacks to more than it says, or to more than 8 MB, is not unpacked, and neither is one with a password. What was not taken is named on the phone and on the car's screen.
- **It cannot restart the head unit by crashing.** No core file reaches the head unit's crash handler (`LimitCORE=1`), the Store lists the units with the head unit's recovery manager, and a service that keeps failing to start is left stopped.

## A game's cover

The app shows its games as cards with their covers (the NES app from 0.9.0). A cover is a PNG named like its game, in `covers/` beside the games folder in the app's data folder.

- **The phone does the looking, not the car.** The page asks `raw.githubusercontent.com` for `libretro-thumbnails/Nintendo_-_Nintendo_Entertainment_System/master/Named_Boxarts/<the game's name>.png`, under the game's own name and under its title with the usual region endings (`(USA)`, `(World)`, `(Europe)`, `(Japan)`, `(USA, Europe)`). That is the [libretro thumbnails](https://github.com/libretro-thumbnails/libretro-thumbnails) collection, named the way game collections name their files. **The head unit makes no request to anyone**; a phone that has no internet while it is on the car's Wi-Fi finds none, and says so. What the phone sends to GitHub is the names of the games it looks up.
- **The phone makes it small:** 256 pixels each way at most, which is the size the app shows it at (the head unit draws a picture without smoothing), and sends it as a PNG, 320 KB at most.
- **What the loader takes** (`covers.js`): a PNG by its signature, its header and the layout of its parts; 8 bits a channel, RGB or RGBA, not interlaced, 256 pixels each way at most, 320 KB at most; for a game that is in the games folder, under that game's name with `.png`; 16 MB of covers in all. It does not unpack the picture. The app does, when it shows it, and gives up as soon as more comes out than the header's 256 x 256 allows (`app/png.js`), so a picture that lies about its size costs a refusal and no memory.
- **Written as the app's user,** by the same page and the same rules as a game: to a temporary name first, never through a link someone left there.
- **The page's own rules** (its Content-Security-Policy) let it reach itself and `raw.githubusercontent.com`, show pictures from itself and from the phone, and nothing else.
- **A `.zip` of games:** each game that came out of it is looked up by its own name.
- **It goes with its game:** removing a game on the page removes its cover; *No cover* beside a game that has one removes the cover alone, and *Change cover* puts another in its place.

What has run, on a PC (2026-12-11): the routes and the refusals in the tests, against the real page over HTTP, as root with the app's user and a folder as a car has them; games and covers sent to this loader beside the app in the kit's emulator, arriving on the app's shelf. The page itself was run in a desktop Chromium acting as a phone, with the collection stood in for: a cover found by name, none found, one picked by hand, one taken out again, a game removed with its cover, and a .zip of two games looked up one by one. The collection's address and that it answers a page on another site were checked by hand that day. **No real phone has opened this page with covers, and nothing of the covers has run on a car.**

## A USB gamepad

The head unit's kernel has no driver for a gamepad: no HID, no input events, no joystick driver. A pad plugged into the car's USB port is listed on the bus and nothing more, and an app may not open USB devices. So, with the app's setting **USB gamepad** on (it is off at first):

1. While its drawn screen shows, a game or the list of games (the app from 0.5.0; before, a game alone), the app asks the loader for a pad (`{"cmd":"pad"}` on the same socket).
2. The loader looks for one on the USB bus every two seconds: an interface of class `ff`, subclass `47`, protocol `d0`, which is an Xbox One or Xbox Series pad on a cable, or another make's pad for that console.
3. It starts `nes-usbpipe` on it. That program knows nothing about gamepads: it passes the packets of one USB interface on as lines of text, in both directions, through the kernel's usbfs.
4. `pad.js` sends the packets that switch the pad on, reads its reports, and the loader tells the app the buttons whenever they change. The packets and the report's layout are those of the Linux kernel's own driver (`drivers/input/joystick/xpad.c`).
5. When that screen is left, the app leaves, or the pad is pulled out, `nes-usbpipe` ends. Nothing reads the USB bus while the app shows the head unit's own menus, or nothing.

- **Not root.** `nes-usbpipe` runs as the NES app's user, in the group the head unit gives its USB device files to. It opens the one device the loader names and unbinds no driver.
- **No port, no firewall rule.** The buttons go over the socket only the NES app can reach.
- **A pad that cannot be read is left alone** after five tries in a row, until the next game.
- **The NES app gets a part of the pad:** its D-pad, with the left stick counted as one, and its buttons. `pad.js` reads the rest too, for a program that wants a pad with two sticks: both sticks, both triggers and the sticks pressed in (`onState` of its `open`). None of that goes over the loader's socket. `node tools/pad-try.js --state` shows it from a pad on a PC, and [`CONTROLLER-HELPER.md`](CONTROLLER-HELPER.md) says what of it a real pad has shown.
- **`nes-usbpipe` is a program, not a script:** Node.js has no way to talk to usbfs. It is built from `src/nes-usbpipe/main.go`, one file with no library beside Go's own, by `npm run build:usbpipe` on any computer, and is committed here as the Store installs it. It needs nothing of the head unit but its kernel.

What has run, on a PC: the meaning of the packets against the kernel driver's, the pad found in a copy of what a head unit lists for an Xbox One S pad, and the whole way from a stand-in for `nes-usbpipe` through the loader to the app in the emulator, where *Pad Test* lit the stand-in's buttons. `nes-usbpipe` and `pad.js` have also read a real Xbox One S pad on a PC, in WSL, where the pad has no kernel driver either: the pad was switched on, and every button and the left stick's four directions, pressed by a person, were read as themselves (`node tools/pad-try.js`; [`CONTROLLER-HELPER.md`](CONTROLLER-HELPER.md) has the details). With `npm run emu -- --pad` that pad then played *Pad Test* in the emulator: its D-pad, View, Menu and A counted there, through this loader and the app as they are.

What has run, on a car (one, on 2026-11-19): with the app and the loader installed by the MGU Store and the setting on, the same pad worked as the gamepad. So the Store installs `nes-usbpipe` as a program the head unit runs, and a user that is not root may open the pad there, in the USB devices' group. Which buttons were tried, and the loader's journal of it, were not kept. That was the loader 0.2.0, which ran `nes-usbpipe` as the owner of the app's folder: on a car the Store's user, as was found later. Since 0.2.3 it is the app's own user, in the same group. Later versions read the same for the NES app; of them 0.2.2 has been on that car, for games from a phone, and the pad was not tried again. What is still open is in the [main README](../README.md), "What still needs a car".

## A game's sound

An app has no sound device. With the app's setting **Sound on the car's speakers** on (it is, at first), while a game runs:

1. The app opens a second connection to the loader's socket and asks: `{"cmd":"sound","rate":48000}`. After the loader's answer that connection carries nothing but the game's sound, as the emulator makes it: signed 16-bit samples, left and right.
2. The loader starts `nes-sound` and hands it that sound. `nes-sound` plays it into `plug:smartx:CarLifeMedia_CF_48_STEREO`: the input of the head unit's own sound mixer (SmartXbar) for CarLife, a phone system no phone outside China uses.
3. The app asks the head unit's audio manager to connect that input, its source 287, to the front speakers (`app/caraudio.js`). Until it does, the mixer takes nothing and `nes-sound` says it waits.
4. When the game stops, the app closes the connection; `nes-sound` closes the device and ends, and the app has the audio manager disconnect what it connected.

- **Not root.** `nes-sound` runs as `nobody`, in the group the head unit gives its sound devices to (`mgu_alsa`), and refuses to run as root. A head unit without that group gets no sound; the app says why beside the game.
- **No port, no firewall rule,** and nothing plays while no game runs.
- **The speakers play one such source at a time:** the game's sound takes the place of the radio or a phone's music, until the game stops. What the head unit plays then is its own decision.
- **Late sound is dropped, not played late.** The loader and `nes-sound` keep a third and a half of a second at most; `nes-sound` plays about 40 ms behind what it is sent, a shade slower or faster as needed, because the game's clock and the sound device's are two.
- **A player that cannot play is left alone** after five tries in a row, until the next game.
- **`nes-sound` is a program, not a script:** Node.js has no way to the head unit's sound library. It is built from `src/nes-sound/main.go` by `npm run build:sound` on any computer, without a C compiler, and is committed here as the Store installs it. It needs the head unit's C library and, to play, its `libasound.so.2`, which it loads when it starts.

Whose way this is: the route to the speakers (source 287 to the front speakers) is Moonride's (JustAnotherPU), and aurelmarius' TVH Player and M850i-amn's IPTV use it; `nes-sound` opens and writes the device as their player, `tvh-player`, does. [clucraft/plex-idrive](https://github.com/clucraft/plex-idrive) carries that player and that request, and is heard on the one car this loader has been on. `app/caraudio.js` is M850i-amn's file (MIT; the app's `NOTICE`); `nes-sound` is this project's own program.

What has run, on a PC: the sound out of the emulator, a note as the note it is; the app's request and the sound through the loader to a stand-in for `nes-sound`; the request for the speakers against a stand-in for the audio manager; and `nes-sound` itself on Linux, playing a note into a file at the device's pace, from 48000 and from 44100 samples a second, and reaching the C library's loader of libraries.

What has run, on a car (one, on 2026-11-20; the loader 0.3.0 and the app 0.6.0, as read from the head unit): the sound is heard, by its owner's report. So there the head unit has the user and the group `nes-sound` runs as, `nes-sound` loads the head unit's sound library, and the mixer takes what it plays. Not reported: how far the sound trails the picture, and what the head unit plays when the game stops. The loader's journal of it was not read.

## Removing it

Remove **NES game loader** in the Store. That takes out its units, its folder `/var/opt/clucraft-nes-loader` and any firewall rule of its own. Games already sent stay with the app.

## Files

```
component.json   what the MGU Store installs: the files, the two units, the check after an install
service.js       the service
page.js          the page and its requests
games.js         the app's games folder; what counts as a game; saving and removing one
zip.js           the files inside a .zip archive (the same file as the app's)
nft.js           the firewall rules
sockgroup.js     the socket for the NES app alone
pad.js           a USB gamepad: finding it, switching it on, what its packets mean
nes-usbpipe          the program that passes its packets on (built from src/nes-usbpipe/main.go)
sound.js         a game's sound: whom the program that plays it runs as, starting and ending it
nes-sound            the program that plays it (built from src/nes-sound/main.go)
check.js         the Store's check: the service answers
cleanup.js       the firewall as it was (after a stop, before a removal)
systemd/         clucraft-nes-loader.socket, clucraft-nes-loader.service
```

On a PC the same files run with the emulator, without root and without a firewall (`tools/loader-dev.js`, started by `npm run emu`): see "Try it in the emulator" in the [main README](../README.md).

GPL-2.0-or-later, as the rest of the repository (`LICENSE`). `nes-sound` has one library in it beside Go's own, [purego](https://github.com/ebitengine/purego) (Apache-2.0, `LICENSE.purego`), through which it calls the head unit's sound library; with it the program as a whole is under the GPL's version 3 or later.

The way it works, a service the app starts through a socket, a page behind a QR code, and a firewall rule for as long as the page is open, is how [aurelmarius/bmw-apps](https://github.com/aurelmarius/bmw-apps) signs in its TV and AirPlay apps, on cars. That showed it can be done on this head unit. The code here is its own.
