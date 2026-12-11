# NES for iDrive 7

**Nintendo Entertainment System games on the BMW iDrive 7 (MGU) head unit itself.** The [FCEUmm](https://github.com/libretro/libretro-fceumm) emulator runs inside an app on the head unit, built on the [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) kit the way its Doom app is: 60 frames a second, the console's picture shown three times as big, pixel for pixel, or [as wide as the screen](#picture-size), played with the iDrive controller and buttons on the touchscreen. For when you're parked.

> **Status: proof of concept, tried on one car so far.** There the MGU Store installed the app and the NES game loader, an Xbox pad on a cable worked as a [USB gamepad](#a-usb-gamepad), a game sent [from a phone](#games) arrived and played, and its [sound](#sound) came from the car's speakers. Everything else below is known from the emulator on a PC and from Node 8, the Node.js the head unit runs apps on. How the app behaves on the head unit's processor, and within its limits for apps, has not been measured. See [What still needs a car](#what-still-needs-a-car).

> **Your iDrive 7 head unit must be rooted to use this.** BMW's head unit only runs apps BMW installs, so the app can only be installed on a unit you have root (SSH) access to, [from the MGU Store](#from-the-mgu-store) or [with the kit's installer](#with-the-kits-installer). Rooting is done with the community tool [idrive7-8-ssh-root](https://github.com/cauliflowermossgrape/idrive7-8-ssh-root). It can wipe the head unit's coding, delete BMW Digital Key pairings and, at worst, brick the unit. Read [Rooting your head unit](#rooting-your-head-unit) before you start. The emulator on a PC needs no root.

![The games screen: a shelf of cards with the games' covers. The game played last is in a wide card at the left with Continue and Start over, more cards follow to its right, and four touch buttons are at the bottom](docs/tabs-games.png)

*New in 0.9.0: **the games are a shelf of cards with their covers.** The page a phone sends games through finds each game's box art by its name and sends it along, or takes a picture you pick; a game without a cover gets a tile of its own. More pictures and how it is steered: [The games screen](#the-games-screen). (The games and covers in the picture are made up for it.)*

![The app in the emulator: the 240p Test Suite on the right, the controls and the touch buttons on the left](docs/emulator-game.png)

*The [240p Test Suite](https://github.com/pinobatch/240p-test-mini) (free software by Artemio Urbina and Damian Yerrick) in the app, as the head unit's 1920 x 720 screen would show it.*

**It comes with two small free games, Snake and Pad Test,** written for it so there is something to run at once. Beyond these the app runs `.nes` files you supply. This is an independent community project. It is not affiliated with or endorsed by BMW or Nintendo. All trademarks belong to their owners.

---

## What it does

### Games

- **Two games come with the app:** *Snake*, which plays with the controller's push alone, and *Pad Test*, which shows what the game gets from the controls ([`games/`](games) has their source). They are in every package, the MGU Store's included.

  ![Snake, one of the two games that come with the app, in the emulator](docs/emulator-snake.png)

- Your own `.nes` files (iNES format), or [`.zip` files with them inside](#zip-files), get to the app in four ways:
  - **From a phone.** *Add games from a phone* in the menu, the tab *Add games* of the games screen, shows a QR code. The phone, on the same Wi-Fi as the car, opens the page behind it and you pick the files. That Wi-Fi is the one the car has joined (your home Wi-Fi, the phone's own hotspot) while the setting *Add games over the Wi-Fi the car is on* is on, as it is at first; switched off, or with the car on no Wi-Fi, it is the car's own (wireless CarPlay, the car's hotspot). This needs the [NES game loader](loader), a small optional service installed beside the app. *On one car this works: its owner reports (2026-11-20) that a game sent from a phone on the car's home Wi-Fi was saved and played. With the loader 0.2.2 the game had been answered with "the car could not save it (EACCES)"; 0.2.3 mended that. Which versions were on the car for the report was not read from it.*

    <img src="docs/phone-covers.png" alt="The page on the phone: the switch Find covers by name, three games sent, and the games in the car: two with the covers found for them, one without and with the buttons Find cover and Pick a picture" width="300">

    *The page on a phone (a desktop Chromium acting as an iPhone; the collection is stood in for by made-up covers).*

    The car's side of it, the tab *Add games*, is pictured under [The games screen](#the-games-screen).

  - **A USB stick,** in a folder named `nes` at its top. Plug it in and the games are in the list within a few seconds, for as long as the stick stays in. They are played from the stick, not copied. *Not tried on a car yet:* whether the head unit lets an app read a stick is one of the things the first test shows.
  - **`roms/` in the app's data folder on the head unit** (`/var/opt/public/oap/oap_<uid>/data/roms/`; the app's log names the folder at each start). Files copied there over SSH show up in the list within a few seconds, without a rebuild.
  - **`app/roms/` on your PC.** The build for the kit's installer packs the folder into the app, so the games install with it. Git ignores them, and the package the MGU Store installs never has them.
- <a id="zip-files"></a>**`.zip` files:** in each of those four places a `.zip` file counts for the `.nes` files inside it. *New in 0.7.0, and for those from a phone in the loader 0.4.0; not on a car yet.*
  - **From a phone,** the loader takes the games out of the archive as it arrives and saves each under the name it has in there, checked as any game is. The archive itself is not kept. It may be 32 MB; the page says which of its games are in the car and which were not taken.
  - **On a stick, in the data folder and in `app/roms/`** the archive stays as it is. Each game in it is in the list, and is read out of the archive when it is played. A game is the same game in an archive or out of it, so its saves stay with it.
  - **Not read:** an archive with a password, one packed in another way than the usual one (deflate), and one over 4 GB. A game in an archive may be 8 MB, as any game.
  - **Files whose names begin with a dot** are passed over, in an archive and in a folder: a Mac leaves one beside every file it copies to a stick or packs.
- **The main menu** is one of the head unit's own lists, four rows long: *Continue*, *Games*, *Add games from a phone* and *Settings*.
- **The games screen** is the app's own drawing, three pages under a row of tabs: *Games*, a shelf of cards with the games' covers, the one played last first; *Add games*; and *Settings*. [The games screen](#the-games-screen) says how it is steered and where covers come from. *The tabs are from 0.5.0, the shelf and the covers from 0.9.0; neither has been on a car yet.*
- **FCEUmm's compatibility:** the complete libretro core is built in, with all its cartridge mappers. One player; no light gun or other accessories.

### Controls

| | |
|---|---|
| Push the controller up / right / down / left | D-pad, held while pushed |
| Press it | A, held while pressed |
| Turn it right, one click | a tap of B (several clicks: that many taps) |
| Turn it left, one click | a tap of Start |
| SELECT, START, B, A on the touchscreen | a tap of that button |
| BACK | the main menu; the game is saved |

- **Press and the two turn directions** can be given other buttons in the settings.
- **The touch buttons** are the head unit's own bar buttons, which stay under the picture. The app draws them where the head unit has them and moves the picture to the right to make room. With *Touch buttons beside the picture* off, the picture sits in the middle. A picture bigger than *Whole pixels* ([Picture size](#picture-size)) lies over their place: they are not drawn then, and a tap there does nothing.
- **While a game or the games screen shows, the app has the controller to itself,** through the controller gate the kit's installer sets up. BACK, MENU and the touchscreen always work.
- **The controller is not a gamepad:** one direction at a time, one held button, taps for the rest. That is fine for menus, puzzle and turn-based games, and hard for platformers. A [USB gamepad](#a-usb-gamepad) is the way round it.

### The games screen

*Games* in the menu opens it. Since 0.9.0 the games are **a shelf of cards**, each with its cover (the picture at the top of this page): the one played last first, then every game by title. It is the same screen in the [SNES](https://github.com/clucraft/snes-idrive) and [PS1](https://github.com/clucraft/ps1-idrive) apps, each in its own colour.

| | |
|---|---|
| ![Further along the shelf: the fourth card in focus, with Start over picked](docs/tabs-games-more.png) | ![The same shelf without covers: every card has a tile of blocks in colours of its own](docs/tabs-no-covers.png) |
| Further along the shelf, with *Start over* in focus. | Without covers: every game has a tile made from its name. |
| ![Add games: the code to scan and what came in](docs/tabs-add.png) | ![The settings in two columns, by group](docs/tabs-settings.png) |
| *Add games*: the code to scan, and what came in, with its cover or without. | *Settings*: by group; push left or right, or press, to change one. |

*These pictures and the one at the top of the page are the app's own drawing code, for the head unit's 1920 x 720 screen, played into the kit's software canvas on a PC (`node tools/shots.js`). The games and covers in them are made up for the pictures.*

What steers a game steers the screen too:

| | |
|---|---|
| Turn the controller | along the tabs, along the cards, or through the settings |
| Push it right / left | the next card and the one before; another tab; a setting's next or previous value |
| Push it down / up | through the buttons of the card (*Start over* is the second); up from the first to the tabs, down from the tabs into the page; a setting down or up |
| Press it | plays the game (or does what the card's button in focus says), switches the setting or takes its next value |
| TABS, the two arrows, PLAY on the touchscreen | the next tab, a card or setting back, a card or setting on, the press |
| A gamepad's D-pad, A, LB and RB | the pushes, the press, the tab to the left and to the right |
| BACK | the main menu |

- **The card in focus is the wide one at the left:** the cover, the game's name, what is kept of it (a saved game, a battery save), where it is (on the car, a USB stick) and its buttons, ***Continue*** or ***Play***, and ***Start over*** for a game that has a place to carry on from. The cards after it follow to the right; under them, which card of how many, and the letters the titles begin with.
- **A cover is a small PNG named like its game.** It gets to the car in two ways:
  - **From the phone, with the game.** The page that sends games looks each one's box art up by its name in the [libretro thumbnails](https://github.com/libretro-thumbnails/libretro-thumbnails) collection on GitHub, **on the phone's own connection: the car fetches nothing and needs no internet.** Collections name their files the way that collection does (`Game Name (USA).nes`), so most are found. For one that is not, or when the phone has no internet while it is on the car's Wi-Fi, *Pick a picture* on the page takes any picture on the phone. The switch *Find covers by name* on the page turns the lookup off. The phone makes the picture as small as the card shows it (256 pixels) before it sends it. Needs the NES game loader 0.5.0.
  - **On a USB stick,** a `.png` beside the game with the game's name (`Game Name (USA).png`, up to 1024 pixels each way) is its cover. The app makes it small once and keeps that. A game inside a `.zip` takes a picture named as the game, or else one named as its archive.
- **A game without a cover has a tile of its own,** a pattern and colours made from its name, so the shelf never has a hole. The setting *Game covers* off gives every game its tile.
- Covers live in `covers/` beside `roms/` in the app's data folder, 16 MB of them at most, and go when their game is removed on the phone's page.
- **A finger on a card does nothing.** The head unit's renderer hands an app that draws pixel pictures, as a game is, no touches but those on the head unit's own buttons: the four under the page. The menu's *Settings* is the head unit's own screen of the same settings, where a finger works on every row.
- **Why drawn:** the head unit's own lists have a fixed number of rows (the menu had ten games to a page), no tabs, no pictures, and nothing a gamepad can steer.
- **What you need for it:** the app 0.9.0 and, for covers from the phone, the NES game loader 0.5.0. With an older loader the shelf is there and the games have their tiles.

### A USB gamepad

An **Xbox One or Xbox Series pad on a cable**, plugged into the car's USB port, plays as a gamepad does: its D-pad and left stick are the D-pad, A and B are A, X and Y are B, Menu is Start and View is Select. The iDrive controller and the touch buttons keep working beside it. It steers [the games screen](#the-games-screen) as well, and in a game LB and RB together go back to the list of games.

- **It needs the [NES game loader](loader) and the setting *USB gamepad*,** which is off at first. The head unit's kernel has no gamepad driver of any kind, so a small program of the loader's reads the pad's USB packets, while a game or the games screen shows and only then.
- **Other pads:** another make's pad for the Xbox One is read the same way when it speaks that console's protocol. An Xbox 360 pad, a PlayStation pad and a plain USB pad are not read yet, and neither is a wireless pad's USB dongle.
- **Tried on one car:** an Xbox One S pad works there (2026-11-19). On a PC the same pad was read first, every button and the left stick, and played *Pad Test* in the emulator through the loader. [`loader/README.md`](loader/README.md) says what has run and what has not.

### Sound

A game's sound plays on the car's speakers, with the [NES game loader](loader) 0.3.0 or later installed. *Heard on one car (2026-11-20, the app 0.6.0 and the loader 0.3.0): its owner reports that the sound works.*

- **It takes the place of what the head unit played before,** the radio or a phone's music, for as long as a game runs: the head unit plays one such source at a time. The setting *Sound on the car's speakers* switches it off, and the radio then plays on beside a silent game.
- **Its volume is the car's.**
- **How:** the app has no sound device. The loader plays the game's samples into an input of the head unit's own sound mixer that no phone outside China uses, and the app asks the head unit's audio manager to put that input on the speakers. Other apps for this head unit are heard that way; [`loader/README.md`](loader/README.md#a-games-sound) has the details and says whose way it is.
- **The panel beside the game** says where the sound is: on the speakers, waiting for them, or why there is none.

### Saves

- **Leaving the game saves it:** BACK, MENU, a popup or call, driving off, the app closing. It is also saved every 30 seconds while you play.
- ***Continue*** and picking the game again carry on from there. ***Start over***, on the game's card, starts it from power-on.
- **A cartridge's battery memory** (the game's own save) is kept separately and survives a restart.
- Both are in `saves/` in the app's data folder, so they survive reinstalling the app, but not the installer's `restore`.
- **A crash loses them.** When an app exits unexpectedly, the head unit empties its data folder, and uninstalls the app the second time (idrive7-apps' README, "Crash handling is harsh"). That takes the saves and the games copied to the data folder with it, so keep your games on the PC too. The two games that come with the app and those on a USB stick are not in that folder.

### Settings

| Setting | Choices (default first) |
|---|---|
| Parked only (pauses while driving) | on, off |
| Carry on where the game was left | on, off |
| Controller press | A, B |
| Controller turn right | B, A, Start, Select, Nothing |
| Controller turn left | Start, Select, B, A, Nothing |
| Touch buttons beside the picture | on, off |
| USB gamepad (Xbox pad on a cable; needs the NES game loader) | off, on |
| Sound on the car's speakers (needs the NES game loader; in place of the radio) | on, off |
| Add games over the Wi-Fi the car is on (home, phone hotspot) | on, off |
| Game covers (off: a tile for every game) | on, off |
| Picture size | Whole pixels, sharp; Full height, as wide as on a TV; Full height, wider (16:9); The whole screen, stretched |
| Picture edges | Hidden, as on a TV (224 lines); Shown (240 lines) |
| Less sprite flicker (no 8-sprite limit) | off, on |

They are the tab *Settings* of the games screen, and the menu's *Settings*, which opens the head unit's own screen of them.

### Picture size

The head unit's screen is far wider than the console's picture: 1920 x 720, of which the 84 pixels on the left stay the head unit's own, for its back arrow. *Picture size* says how much of the rest the game takes. *New in 0.8.0, and not on a car yet.*

| Picture size | On the screen | |
|---|---|---|
| Whole pixels, sharp | 768 x 672 | Three screen pixels for each of the console's, all square and the same size. The touch buttons are beside it. |
| Full height, as wide as on a TV | 940 x 720 | The shape a TV gave the picture: there a pixel of the console is a seventh wider than it is high. |
| Full height, wider (16:9) | 1280 x 720 | Everything about a third wider than on a TV. |
| The whole screen, stretched | 1836 x 720 | Everything nearly twice as wide as on a TV. |

These are the sizes with the picture's edges hidden. With all 240 lines shown, the first is 768 x 720 and the second 878 x 720.

- **Nothing more of the game is seen.** A wider picture is the same picture pulled wider. The console draws 256 pixels across and no more, so what lies beyond the edge of a level is in no picture the game makes.
- **Only *Whole pixels* leaves room for the touch buttons.** A bigger picture lies over their place, so they are not drawn and a tap there does nothing. The controller and a USB gamepad play as before. *Select* is then on the gamepad alone, unless the settings give it to one of the controller's turns.
- **In the three bigger sizes the console's pixels are not all the same size.** The renderer shows the nearest pixel of the console for each of the screen's. Where the picture is no whole multiple of the console's, some columns or rows are one screen pixel bigger than their neighbours: 3 and 4 across at a TV's width, 7 and 8 at the whole screen's. *Full height, wider* is a whole 5 across. Down, the 224 lines are 3 and 4 screen pixels high; with *Picture edges* at *Shown (240 lines)* every line is 3. This is measured in the emulator. Whether it shows in a game that scrolls, a car's screen will tell.

### Parked only

With *Parked only* on, the game stops and saves once the car moves faster than 3 km/h. The list of games takes its place and says why. *Continue* carries on when the car stands again. The code of *Add games from a phone* shows only while the car stands, too.

## How it works

```
 app/main.js            the screens (the idrive7-apps kit: menu, GPU renderer, settings), the
     │                  60 Hz pacing, saving, the parked check
     ├─ app/library.js    the games (the app's packs, the data folder, a USB stick) and the saves
     ├─ app/tabs.js       the games screen: the shelf of cards, Add games, the settings (the same file in the SNES and PS1 apps)
     ├─ app/cards.js      what a card says of its game, and its buttons
     ├─ app/covers.js     a game's cover as a picture the renderer keeps (app/png.js reads and writes the PNG)
     ├─ app/addpage.js    the page "Add games": the code to scan, what came in
     ├─ app/controls.js   iDrive controller and touch buttons -> the NES pad
     ├─ app/pad.js        a USB gamepad's buttons, from the NES game loader -> the NES pad
     ├─ app/sound.js      each frame's sound -> the NES game loader, which plays it (loader/nes-sound)
     ├─ app/caraudio.js   asks the head unit's audio manager to put that on the speakers
     │
 app/nes-core.js        runs the emulator: ROM in, pad in, one frame at a time, picture and sound out
     │
 app/nes.wasm           FCEUmm + core/mgu_libretro.c, compiled to WebAssembly (core/build.sh)
     │
 the kit's GPU renderer (mgu-renderd)  ──▶  the picture as a 256 x 224 image, drawn 3 x 3,
                                            or as big as "Picture size" says (app/picture.js)
```

- **The emulator runs inside the app's own Node.js process,** as the kit's Doom does. The head unit's Node 8 only knows the first version of WebAssembly, so the core is built for that.
- **Each frame is handed to the kit's GPU renderer as a pixel image** and scaled there, by whole pixels unless [Picture size](#picture-size) says otherwise. A bigger picture costs the app nothing: it hands over the same 256 x 224 pixels. Without the renderer the game shows at twice its size in the head unit's own image, a few pictures a second.
- **The sound** leaves the emulator with each frame, 48000 samples a second, and goes over a socket to the NES game loader's player, which keeps 40 ms of it ahead of the sound device and plays it a shade slower or faster to stay there: the game's clock and the device's are two. Without the loader the samples are dropped.
- More on the build of the core, and what it was checked against, in [`core/README.md`](core/README.md).

## Try it in the emulator

You need **Node.js 18+**, **Python 3** and **git**. No car, no head unit and no BMW software are needed. There are no npm packages to install.

```bash
git clone --recursive https://github.com/clucraft/nes-idrive.git
```

```bash
cd nes-idrive
```

```bash
npm run emu
```

Then open http://localhost:8077. *Pad Test* and *Snake* are there at once; for your own games, copy `.nes` files into `app/roms/`.

*Add games from a phone* works here as well: the emulator starts the NES game loader beside the app (`--no-phone` leaves it out), without root and without touching a firewall. A phone on the same network as the PC can scan the code on the emulated screen and send games to the emulator. The PC's own firewall may ask whether Node.js may be reached.

![The emulator page: the head unit's screen on the left, the panel with the app's menu buttons, settings and log on the right](docs/emulator-page.png)

*The emulator page. On the screen, the 240p Test Suite's own measurement of the emulated console: NTSC, 60.10 frames a second.*

- **Starting a game:** the main menu's rows are the buttons in the side panel (the emulator doesn't draw the head unit's own lists). *Games* opens the games screen, which is drawn; the keys below steer it. The picture of the page above is from before the menu was four rows.
- **Controls:** the arrow keys push the iDrive controller, `Enter` presses it, the mouse wheel and `[` `]` turn it, `Backspace` is BACK. A click on a drawn button is a tap.
- **The first knob click** after the app starts only tells the app where the knob stands, so the first `[` does nothing. On the car the app also asks for the controller's state at start.
- **A real gamepad:** `npm run emu -- --pad` reads a USB gamepad plugged into the PC as the head unit would, with the app's setting *USB gamepad* on. The pad must be free of its kernel driver; on Windows that means handing it to WSL. [`tools/pad-try.js`](tools/pad-try.js) says how, and shows the pad's buttons without the emulator.
- **Side panel:** settings, the app's buttons and its log. The *Speed* slider under *Manual* tries the parked check.
- **Live reload:** saving a file in `app/` rebuilds and restarts the app in about a second. So does a game dropped into `app/roms/`.
- **Saves and settings** are in `vendor/idrive7-apps/preview/emu/clucraft_nes/`; delete that folder to start over.

`npm run setup` (also run by `emu`) does the following:

- applies [`patches/idrive7-apps`](patches/idrive7-apps) to the kit
- links `app/` into the kit as `apps/clucraft_nes`, the app's id
- writes a clearly marked **placeholder** for BMW's SDK, because the kit's build expects one and the emulator never loads it

The patch lets the emulator run on Windows (a named pipe instead of a Unix socket, `python` instead of `python3`). It is the one [boostline-idrive](https://github.com/clucraft/boostline-idrive) carries, unchanged; its diagnostics hook is not used here.

### Tests

```bash
npm test
```

```bash
npm run test:node8
```

Both run without a game, a browser or the kit. They cover:

- the emulator on a small test cartridge the test assembles itself: the picture, pad 1 reaching the game, the cut edges, save states (also into a new instance), files that are no cartridge, and the core's memory never growing
- the controls: push and press held, also when they are over within a frame, one tap per knob click, the settings' assignments, touch buttons, a lost release, nothing while the game is stopped; and the same controller and buttons steering the tabs, with the press that chose a game kept from the game
- the tabs of the games screen: the shelf with the game played last first, the card in focus and as many more as fit, its buttons, the way between the tabs and a page, the settings by group, switched and stepped, and what the four touch buttons say
- the covers: a PNG of every kind read to the same pixels, and ones that lie about their size refused (64 MB packed into 64 KB is given up on at once); covers read between frames and handed to the renderer, no more than 16 held; a USB stick's picture made small and kept; a cover sent to the loader's page arriving in the covers folder and on its game's card, what is no cover refused, a cover going with its game
- the picture's place and size for each *Picture size*: on the car's screen beside the back arrow column, in the app's own image and on iDrive 8's screen, never outside its room, and the touch buttons beside the one size that leaves them room
- the games and saves on disk: the app's packs, the data folder and a USB stick's folder, titles, state, battery memory, the game played last
- games inside `.zip` files: the app's own unpacking against what zlib packed, in six ways of packing; archives that are wrong (32 MB in a file that says 1 MB, a password, another checksum, no archive at all) said and not unpacked; an archive in a folder and in a pack as the games in it; and one sent to the loader's page, saved as those games
- the two games that come with the app, played in the emulator: every button of Pad Test lights and counts, and Snake is steered to an apple, paused, run into a wall and started again
- games from a phone: the QR code against a reference encoder's, and the NES game loader from the app's request to a game sent over HTTP, with a stand-in for the head unit's firewall program: what it takes and refuses, where it writes, the firewall rules while the page is open and after (not on Windows); and, run as root on Linux, the page as the app's own user saving a game in an app's folder laid out and owned as a car has it
- a game's sound: a note out of the emulator as the note it is; from the app through the loader to a stand-in for the program that plays it, whole and in order, the program going when the game stops and not started over and over when it cannot play; the request for the car's speakers as other apps make it; and, on Linux, the program itself (`loader/nes-sound`) playing a note from 48000 and from 44100 samples a second
- a USB gamepad: the packets that switch an Xbox pad on and what its reports mean, as the Linux kernel's driver has them; the pad found on the USB bus as a head unit lists it; and its buttons from a stand-in for the program that reads it, through the loader to the app, with the pad pulled out and plugged in again and the game stopping. The program itself (`loader/nes-usbpipe`) is not in the tests: `node tools/pad-try.js` runs it on a pad plugged into the PC
- what the MGU Store reads: `mgu-repo.json`, and the package in `store/` being this `app/` at its version, with no SDK in it and no game but those two

`test:node8` runs them on Node 8.17.0, as the head unit does. It downloads that Node release once from nodejs.org and checks it against the release's checksums.

## Rooting your head unit

**This is required.** The head unit is a Linux computer that runs BMW's apps, but it only installs apps BMW delivers. This app, like every app in the [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) kit it is built on, is installed over SSH as `root`. So before anything else, your iDrive 7 (MGU) head unit needs root SSH access.

### The rooting tool

**[cauliflowermossgrape/idrive7-8-ssh-root](https://github.com/cauliflowermossgrape/idrive7-8-ssh-root)** turns on the head unit's root SSH service using only the car's ENET diagnostic port and a laptop.

- **Supported units:** it handles iDrive 7 (MGU ID7) and the iDrive 8 BDC3 / BCP units. This app is for **iDrive 7 only**.
- **Its README is the authority.** Follow it, not this summary.

You need:

- an **ENET cable**, wired. The tool's README says WiFi adapters (MHD, bootmod3) can't carry SSH, so they won't do for this step.
- a Windows, macOS or Linux laptop with an OpenSSH client
- the tool's prebuilt Windows `.exe`, or Python 3.9+ to run it from source
- on Windows, the tool run as Administrator
- the ignition on, or the car awake

### The steps

1. **Back up the head unit's coding first.** Flashing wipes it. The tool's README describes doing this with BimmerCode, or with ISTA / E-Sys.
2. **Run the tool's *Flash + Enable* with your VIN.** This is a one-time flash of a small debug image, then SSH is enrolled and made permanent with debug mode off.
3. **Restore your coding** if anything was reset.
4. **Re-pair every BMW Digital Key.** The flash deletes them, and the coding backup doesn't cover them.
5. **Keep the SSH key and the head unit's address** the tool saves in `data/enrollments/<VIN>/`. You need them for the install below:

   | What | File | Installer setting |
   |---|---|---|
   | The key | `id_rsa` | `KEY=` / `-Key` |
   | The address (e.g. `169.254.36.47`) | `connect.txt` | `HU=root@<address>` / `-Ip` |

### Risks and undoing it

- **Risks:** the tool is for your own vehicle, at your own risk. Its disclaimer: flashing can wipe the head unit's coding, delete its BMW Digital Key pairings and, in the worst case, brick the module.
- **Undoing root:** the tool's *Disable* turns SSH off again.
- **Removing the apps:** the kit installer's `restore` takes the apps off and puts the head unit's files back from its backup.

This project isn't affiliated with the rooting tool or its authors, and can't help with rooting problems. Ask in [its issues](https://github.com/cauliflowermossgrape/idrive7-8-ssh-root/issues).

## On a car

There are two ways to install the app. Both need a [rooted head unit](#rooting-your-head-unit).

| | From the MGU Store | With the kit's installer |
|---|---|---|
| On the head unit first | the [MGU Store](https://github.com/robertnisipeanu/mgu-store), with internet | nothing |
| On a PC | nothing | BMW's SDK taken from the unit, then a build |
| Your own games | from a phone, a USB stick, or copied to the head unit | packed into the app, a USB stick, or copied afterwards |
| Updates | the Store offers them | build and push again |

### From the MGU Store

The [MGU Store](https://github.com/robertnisipeanu/mgu-store) is an app store for rooted head units that installs apps straight from GitHub repositories. This repository is laid out as one of its sources.

1. **Add the source.** In the Store: Settings → **Add source**, type `clucraft/nes-idrive`, and pick the branch **main**.
2. **Install *NES*** from the Store page. The Store then:
   - downloads the package kept in [`store/`](store) (about 1.2 MB, with the two games that come with the app)
   - adds BMW's SDK to it on the head unit, from one of BMW's own apps there
   - installs the controller gate (`mgu-inputgate`) first when it is missing. It comes from idrive7-apps, one of the sources the Store starts with.
3. **Restart the head unit** if the Store shows *Restart pending* (Settings → **Restart head unit**). The controller gate only takes effect then. Until it does, the game still runs, but the head unit acts on the controller as well: a push can open its own menus.
4. **Try it:** open *Pad Test* and *Snake*, which come with the app.
5. **Your own games, from a phone:** install **NES game loader** from the same source, and restart the head unit once. Then *Add games from a phone* in the app shows a code to scan. More on it, and on what it does to the head unit, in [`loader/README.md`](loader/README.md). *On one car this works, by its owner's report (2026-11-20): [Games](#games) has what was read there and what was not.*
   - **A USB gamepad** needs the loader too: with it installed, switch on *USB gamepad* in the app's settings and plug an Xbox pad in on a cable ([A USB gamepad](#a-usb-gamepad)). *Tried on one car, with an Xbox One S pad: it works.*
6. **Your own games, from a USB stick:** put the `.nes` files in a folder named `nes` at the top of the stick and plug it in. *Not tried on a car yet.*
7. **Your own games, over SSH:** open the app once, so it makes its games folder. Then, with the SSH key and address from the rooting tool, ask the head unit for that folder:

   ```bash
   ssh -i <id_rsa> root@<address> "ls -d /var/opt/public/oap/oap_*/data/roms"
   ```

   It answers `/var/opt/public/oap/oap_<uid>/data/roms`. From the folder on your PC that holds the games, send them there:

   ```bash
   tar cf - *.nes | ssh -i <id_rsa> root@<address> "tar xf - -C /var/opt/public/oap/oap_<uid>/data/roms"
   ```

   - **On Windows, run this in Command Prompt, not PowerShell.** Windows PowerShell's pipe changes the bytes on the way.
   - **On macOS,** start the line with `COPYFILE_DISABLE=1` and add `--no-xattrs` after `tar`: the head unit's `tar` cannot restore the attributes macOS adds.
   - **Why not `scp`:** the head unit has no `scp` or `sftp` server in some firmware builds, so idrive7-apps' own installer sends its files this way too.
   - **One game at a time** also works: `ssh -i <id_rsa> root@<address> "cat > /var/opt/public/oap/oap_<uid>/data/roms/Game.nes" < Game.nes`

- **A renderer has to be installed.** The Store's own (mgu-render, installed with the Store unless you left it out) or idrive7-apps' (`idrive7-renderd`) will do. Without one the Store refuses the install and says so.
- **Updates:** a commit here that changes the package in `store/` shows in the Store as an update. It never installs on its own.
- **A car without internet:** the Store can also read a copy of this repository from a USB stick. Its `deploy/mgu-install.js usb-repo <stick> github:clucraft/nes-idrive` makes one.

> **Tried on one car** (2026-11-19): the Store installed *NES* 0.4.0 and *NES game loader* 0.2.0 from this repository, read from its branch `mgu-store`, and both ran. Before that the Store route had only been checked against the Store's published rules for sources ([`docs/PUBLISHING.md`](https://github.com/robertnisipeanu/mgu-store/blob/main/docs/PUBLISHING.md)) and by `npm test`.

### With the kit's installer

1. **Get BMW's app SDK from the head unit.** The [idrive7-apps README](https://github.com/cauliflowermossgrape/idrive7-apps#31-get-the-sdk-from-your-unit) explains how to:
   - copy one of BMW's preinstalled apps off the unit over SSH
   - extract the SDK from it into `vendor/idrive7-apps/oap-sdk/` with `kit/tools/extract_sdk.js`, replacing the placeholder
2. **Put your games into `app/roms/`** if you want them installed with the app. They can also go on a USB stick, or be copied to the head unit later (step 5).
3. **Build the package:**

   ```bash
   npm run build:car
   ```

   This writes `dist/clucraft_nes@<version>.mgu`. It refuses to build with the placeholder SDK. The package contains BMW's SDK and your games, so keep it for your own car and never publish it.
4. **Install it** with the kit's installer in `vendor/idrive7-apps`, as its README describes. It also installs the GPU renderer and the controller gate, and the head unit restarts once at the end.
   - Build a car kit with just this app: `python3 kit/tools/make_kit.py clucraft_nes` (`deploy/make-car-kit.sh` packs every app of the kit instead).
   - Push it with `push-to-car.sh` (Linux/macOS) or `push-to-car.ps1` (Windows), using the SSH key and address from the rooting tool:
     - `push-to-car.sh`: `HU=root@<address> KEY=<.../data/enrollments/<VIN>/id_rsa>`
     - `push-to-car.ps1`: `-Key <...\data\enrollments\<VIN>\id_rsa> -Ip <address>`
   - Run its `check` first. It is read-only and lists what `install` would change.
5. **More games later:** a USB stick with a folder `nes`, or send `.nes` files to `/var/opt/public/oap/oap_<uid>/data/roms/` over SSH, as in step 7 of [From the MGU Store](#from-the-mgu-store). The NES game loader, for games from a phone, installs through the MGU Store only. The installer's `status` lists the apps; the app's log, `clucraft_nes.log` in its data folder, names the folder.

### Either way

**The first game after the app starts** may open a few seconds late: the head unit has to compile the emulator first. The app starts on that in the background as soon as it starts itself.

### Publishing a new version to the Store

For whoever maintains this repository. The Store installs what is committed in `store/`, not `app/`:

1. Raise `version` in `app/app.json`.
2. `npm run build:store` builds the app with the kit and writes `store/clucraft_nes@<version>.tgz`, `store/app.json` and `store/icon.png`. It leaves BMW's SDK out of the package, and every game but the two in `app/games/`, whatever is in `app/roms/`.
3. `npm test` fails if `store/` is not the `app/` beside it.
4. Commit `store/` with the change and push to `main`.

The loader is installed as it is in `loader/`. A change to what it installs needs a new `version` in `loader/component.json` and `loader/service.js`. After a change to `loader/src/nes-usbpipe/main.go`, `npm run build:usbpipe` builds `loader/nes-usbpipe` again (it needs [Go](https://go.dev) and nothing else, on any computer); commit the two together.

## What still needs a car

The emulator on a PC draws with the kit's own draw engine and runs the kit's own runtime, and the tests run on the head unit's Node version. Only a car can tell the following. *Pad Test* is made for the first look: its clock should keep time with a watch, its ball should cross the screen evenly, and one press, one click to the right and one click to the left of the controller should each count once, as A, B and Start.

- **Speed and memory:** on a PC under Node 8, a frame takes under a millisecond and the app's process holds about 110 MB with a game running (the kit's Doom engine alone, measured the same way: about 165 MB). The head unit's processor is slower, and the app platform stops apps that go over its CPU and memory limits.
- **Smoothness:** whether the game gets exactly one frame for each of the screen's, as it does when the PC test ticks it at 60 Hz.
- **Touch buttons:** whether taps land on the head unit's hidden bar buttons where the app draws them. The positions come from the kit's own model of the screen.
- **The menu:** whether *Continue* is hidden while no game was played yet. If it isn't, it shows without a game's name and does nothing.
- **The shelf and the covers** (0.9.0, the loader 0.5.0): all of it. On a PC (2026-12-11, a Linux container as root): the tests on Node 8.17 and Node 22; the pictures above, which are the app's own drawing code played into the kit's software canvas and not the car's renderer, whose fonts and GPU may place a line differently; the app in the kit's emulator with the loader beside it, games and covers sent through the loader's page arriving on the *Add games* page and on the shelf, a game started from its card and back on the shelf as *Played last*; the phone's page in a desktop Chromium acting as a phone, with the cover collection stood in for (a cover found by name, none found, one picked by hand, one taken out again, a game removed with its cover, and a .zip of two games looked up one by one). Still to tell: that 16 covers of 256 x 256 sit well in the renderer beside the game's picture, how long the head unit takes to unpack one, how the cards read from the driver's seat, and everything about a real phone (iPhone Safari above all) looking covers up while it is on the car's Wi-Fi.
- **The games screen** (0.5.0): all of it. That the controller steers it (it comes to the app as in a game, where it has not been reported on either), that taps land on the four buttons under the page (TABS, the two arrows, PLAY or OK, as they are from 0.9.0), that the gamepad steers it, and that the rows can be read from the driver's seat. The emulator shows the page and takes all three; the menu's *Continue* and *Settings* do not depend on any of it.
- **The controller:** the gate holding the knob for the game, and the first knob click counting.
- **A drawn screen beside the game's:** one car showed there is none. The GPU renderer shows the first drawn screen of an app, and every picture the app handed the HMI itself, for that screen or a second, was answered with `INVALID_MODELID` (the app's log has it). With 0.4.0, "Add games from a phone" was a second drawn screen and stayed empty. Since 0.4.1 it is drawn on the game's screen, in the game's place, by the renderer. On that car, with 0.4.2, a phone then opened the page behind the code, whose address only that screen tells: so it shows there.
- **Sound:** heard on one car (2026-11-20; the app 0.6.0 and the loader 0.3.0, as read from the head unit), by its owner's report. So there the head unit's installer took the app with the audio manager's two interfaces in its manifest, the app may call them, the head unit has the user and the group the loader's player runs as, that player loads the head unit's sound library, and the mixer takes what it plays. Not reported, and still to tell: how far the sound trails the picture, what the head unit plays when the game stops, and whether another car's head unit is the same. The app's log of it was not read (the car was off again by then). `journalctl -u clucraft-nes-loader` has a line starting `sound:` for each step, and the app's log lines starting `sound:` and `car audio:`.
- **Games from a phone:** its owner reports that it works now (2026-11-20: a game sent was saved and played; which versions were on the car was not read). Before that, tried on that car (2026-11-20; the app 0.4.2, the loader 0.2.2), on its owner's home Wi-Fi, where the head unit had `192.168.1.x` on `wlan0` and `172.16.222.97` on `wlan_bridge` at once. A phone on that Wi-Fi opened the page at the `wlan0` address, so it got through the head unit's firewall there. That the loader's rule is what let it in is taken from that alone: the loader's journal of it was not read. The game it sent was not saved: "the car could not save it (EACCES)". The loader had started the page as the owner of the app's folder, which on a head unit is the Store's user and not the app's, and outside a folder the app's user enters only through a group the head unit gives its apps' processes ([`loader/games.js`](loader/games.js) has the folders as read there). Since 0.2.3 the page is the app's own user, the number in its folder's name, and is started inside the app's data folder. That saves a game in a copy of those folders on a PC, and on the car by its owner's report. The car's own Wi-Fi (`wlan_bridge`) is untried. `journalctl -u clucraft-nes-loader` on the head unit says what the loader did.
- **A USB gamepad:** shown on one car (2026-11-19; kernel 4.14.198-apl, an Xbox One S pad), where it works. So the Store installs the loader's program and the head unit runs it; a user that is not root, in the group of the head unit's USB devices, may open the pad (till the loader 0.2.3 that was the owner of the app's folder, on a car the Store's user; since then it is the app's own, in the same group, which no car has run yet); and the pad answers the packets that switch it on. Before the loader's part was written, a look at that head unit had shown the pad listed on its USB bus with no driver bound, no HID or input layer in the kernel at all, and usbfs there for the group `mgu_usb`. Still to tell: how soon a button reaches the game, and whether another car's head unit is the same. `journalctl -u clucraft-nes-loader` has a line starting `gamepad:` for each step, and the app's log one for what it was told.
- **`.zip` files** (0.7.0, the loader 0.4.0): all of it, though nothing in it is the head unit's own: the archive is read by the app's and the loader's own code, with no program or library of the head unit's. Still to tell: how long the head unit takes over a game in an archive (a PC under Node 8 unpacks 1 MB in about 9 ms), and an archive from a phone's own files app. On a PC, archives made by Windows, by Python and by 7-Zip were read.
- **Picture size** (0.8.0): how the three bigger sizes look on a car's screen. The emulator shows each where it is meant to be, to the pixel, and takes no tap for a button while the picture covers the touch buttons. Still to tell: whether the uneven pixels show in a game that scrolls, and whether the renderer on the car scales as the emulator's does, by the nearest pixel.
- **Games on a USB stick:** whether the head unit lets the app read a stick at all. The app's log says at each start what it found, or what it was refused: a line starting `nes: USB sticks:`.
- **The MGU Store:** on one car it listed this repository and installed the app and the loader from it. Which renderer drew the app there was not noted, so this still stands: that the app draws through the Store's own renderer as it does through the kit's. mgu-render reads the kit renderer's commands, pixel images and the hold on the controller included. Its README lists the kit's apps drawing under it, and that hold, among what only a car can show.

## Known gaps

- **Sound without the loader,** and on a head unit whose audio manager or sound group is another: there is none. A head unit that lacks the audio manager's interfaces may refuse the app as the Store installs it (the package is built on a PC, with them in its manifest); none is known.
- **Gamepads other than an Xbox One or Series pad on a cable,** and a second player. [A USB gamepad](#a-usb-gamepad) says what is read; `loader/pad.js` is where another pad's packets would be told.
- **A PAL game** runs at its 50 frames a second on the 60 Hz screen, so it scrolls less smoothly.
- **More of a game than the console shows:** there is none. [Picture size](#picture-size) pulls the picture wider; the console draws 256 pixels across.
- **iDrive 8:** the picture is centred and the touch buttons are not drawn. Not tested.
- The emulator patch is kept here as a patch file. It belongs upstream in idrive7-apps.

## Repository layout

```
app/                  the head-unit app: app.json, main.js (screens, pacing, saving),
                      nes-core.js (the emulator's runner), controls.js, library.js,
                      tabs.js (the games screen: the shelf of games, Add games, the settings),
                      cards.js, covers.js and png.js (the games' cards and their covers), addpage.js (the page Add games),
                      picture.js (where the game's picture goes on the screen, and how big),
                      zip.js (games inside .zip files; loader/zip.js is the same file),
                      phone.js and qr.js (Add games from a phone), pad.js (a USB gamepad),
                      sound.js and caraudio.js (the game's sound, and the car's speakers for it),
                      nes.wasm (the emulator, built by core/build.sh), icon.png,
                      games/ (the two games that come with it), roms/ (your games)
core/                 the emulator's build: mgu_libretro.c (a libretro frontend for WebAssembly),
                      build.sh, README.md
docs/                 screenshots
games/                the source of the two games that come with the app, and their build (cc65)
loader/               the NES game loader: the service that opens the page for games from a phone
                      and reads a USB gamepad; nes-usbpipe is its program for that (src/nes-usbpipe/: Go);
                      and plays a game's sound: nes-sound (src/nes-sound/: Go)
patches/idrive7-apps/ the emulator on Windows, applied by tools/setup.js
mgu-repo.json         what the MGU Store reads: the app, what it needs, where its package is;
                      the loader as an optional tool
store/                the package the MGU Store installs (no SDK, no games but the app's two),
                      its app.json and icon;
                      written by tools/build-store.js
test/run.js           tests of the emulator, the controls, the tabs, the saves, the two games, the loader and
                      store/ (Node 8 and current); fake-nft.js stands in for the firewall program,
                      fake-usbpipe.js for a gamepad, fake-sound.js for the program that plays sound
tools/                setup.js, emu.js, build-car.js, node8.js; build-store.js and tar.js (store/);
                      loader-dev.js (the loader beside the emulator); build-usbpipe.js (loader/nes-usbpipe);
                      build-sound.js (loader/nes-sound);
                      pad-try.js (a gamepad plugged into the PC, read as on the head unit);
                      prebuilt.js (the Store's build step on the head unit: the package is there);
                      shots.js (the pictures of the games screen in docs/, drawn by the app's own code;
                      sample/ has the made-up games and covers in them)
vendor/idrive7-apps   submodule: the MGU app kit, emulator and installer
vendor/libretro-fceumm  submodule: FCEUmm's source, unchanged, at the commit nes.wasm is built from
```

## Licence

GPL-2.0-or-later. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

- The app contains FCEUmm (GPL-2.0-or-later) as `app/nes.wasm`, so the app and this repository are under the GPL. The complete source of `nes.wasm` is here: the `vendor/libretro-fceumm` submodule and `core/`. `core/build.sh` rebuilds it byte for byte.
- The submodules keep their own licences. The idrive7-apps kit is MIT; its GPU renderer and the emulator's draw engine are GPL-3.0-or-later and run as their own programs.
- The package in `store/` is this app with the kit's runtime (MIT), built by the kit. Its source is this repository at the same commit; it carries `LICENSE` and `NOTICE` too.
- *Snake* and *Pad Test* in `app/games/` were written for this repository and are under its licence. Their source is in `games/`.
- The NES game loader in `loader/` is under the same licence. The Store installs it as it is in the repository.
- BMW's app SDK is BMW's. It is not in this repository, nor in the package in `store/`, and may not be published.
- No other games are in this repository, and none may be added to it.
