# Cyber G Control

A phone web app for the Enya Cyber G. It runs in Chrome on Android and talks
to the guitar over Bluetooth (Web Bluetooth). No install or account is needed. Chrome's
"Add to Home screen" makes it open like a normal app, and it works offline.

## What it does
- **Guitar tab:** connect, see preset / Play Mode / key / tempo / sound, switch
  preset 1-3, switch Simplified/Assisted, pick the solo sound, edit the 7 chord
  pads (or all 21 spots), and restore earlier pad layouts from automatic backups.
- **Songs tab:** built-in Last Kiss and a warm-up, plus your own songs. Type
  chords bar by bar, set tempo and strumming, pick the pads, add your own
  recording. **Set up guitar** loads the song's chords and sound onto the guitar
  in one tap. **Play** shows the current pad, next chord and upcoming strums in
  time with your recording or a click track, with speed, loop and sync controls.

## Chord chart format
    [Verse] G Em C D x4     section name, xN repeats the line
    G G                     each word is one bar
    C/G                     split a bar between two chords
    -                       same chord as the previous bar
Supported chords: any root (C, C#, Db ... B) as major, minor (m) or dim.

## Safety rules (carried over from Neon Fret's cyberg_ble.py)
- Reads the guitar before and after every change; reports anything unexpected.
- Never retries, never rolls back on its own, only sends packets it builds itself.
- Chord pads are only written in Assisted mode with the guitar's key set to C,
  and never on a pad that has a custom bass note (the verified conditions).
- A backup of the pads is saved on the phone before every chord write.

## Not yet possible
Changing key or tempo, drum/bass backing, lights and firmware. Those Bluetooth
commands haven't been decoded yet.

## Files
- `js/protocol.js` packet format, parser and decoding (pure, tested)
- `js/guitar.js` guarded guitar actions + Web Bluetooth connection
- `js/songs.js` chord charts, pad layouts, timelines
- `js/sim.js` simulated guitar for Demo mode and tests
- `test/run.mjs` offline tests: `node --test test/run.mjs`

Web Bluetooth needs HTTPS, so host the folder on any HTTPS static host
(GitHub Pages, Netlify, etc.).
