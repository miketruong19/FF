# PAMILY PHEUD

A Family Feud game for one iPad, with an optional TV board (see TV mode).

A one-page Family Feud board for a game master (GM) and two teams sharing one iPad.
No server, no login. Once loaded it works offline.

## Files

| File | What it is |
|---|---|
| `index.html` | The whole app: screens, styles, game logic |
| `tv.html` | The TV screen for TV mode: read-only, big type |
| `server/`, `shared/room.js` | The TV relay (Node) and its room logic; see TV mode |
| `xlsx.mini.min.js` | SheetJS, reads `.xlsx` and `.csv` files in the browser (Apache-2.0, see `LICENSE-sheetjs.txt`) |
| `sw.js` | Service worker: keeps a copy of the app; uses the network when it can, the saved copy when offline or when the network takes over 3 s |
| `manifest.webmanifest` | Lets Safari "Add to Home Screen" as a full-screen app |
| `sample-questions.csv` | Example sheet, includes two bad rows so you can see them flagged |
| `pamily-pheud.csv` | "Pamily Pheud": 20 questions written for this family (Lolo's sayings, golf, Star Wars, Bluey, Niagara, karaoke); 18-19 are ×2, 20 is ×3 |
| `pamily-christmas.csv` | "Pamily Christmas": 20 Christmas questions (Noche Buena, Klaus, Boxing Day, Blue Mountain); brings the Christmas look; 18-19 are ×2, 20 is ×3 |
| `new-year.csv` | "New Year": 15 questions for a friends' New Year party (raves, trips, resolutions); brings the New Year look; 13-14 are ×2, 15 is ×3 |
| `trivia.csv` | "Trivia": 17 questions with factual answers for an Asian Canadian crowd in their early 30s: food, music, travel, games and things they grew up with in Ontario, with little that feels like school; each has four to eight answers a team can count off, most popular first; 15-16 are ×2, 17 is ×3 |
| `game-night.csv` | Default set, about an hour: 15 questions; last five are ×2 and ×3 |
| `filipino-vietnamese-family.csv` | "Family favorites": 21 more questions, none repeated from Game night |
| `family-questions.csv` | 24 general, everyday family-friendly questions |
| `christmas.csv` | "Christmas": 20 questions on a Filipino Christmas in Canada (Noche Buena, Simbang Gabi, parols, balikbayan boxes, Boxing Day), English with Vietnamese lines and GM hints; the last six are ×2 and ×3 |
| `two-families.csv` | "Two families": 15 short, low-English questions for two families, Filipino and Vietnamese |

## Put it on the iPad

The app needs an HTTPS address. Two ways to get one:

**A. ff.eventurelog.ca** (nothing to run, permanent link): Cloudflare builds this branch on every push, so merging is the deploy. See TV mode below.

**B. Your laptop + ngrok** (fixed address, laptop must be running):

1. `brew install ngrok`, then `ngrok config add-authtoken YOUR_TOKEN` (token is on the ngrok dashboard).
2. Claim your free static domain at https://dashboard.ngrok.com/domains.
3. Open `serve.sh` and put that domain on the `NGROK_DOMAIN` line.
4. Run `./serve.sh`. It starts a local server on port 8000 and the tunnel. Ctrl-C stops both.

Then on the iPad:

1. Open the address in Safari. With free ngrok, tap **Visit Site** on the warning page the first time.
2. Share → **Add to Home Screen**. Open it from there for full screen.
3. From then on it opens offline. Your questions, team names and scores are kept on the iPad.

Opening `index.html` straight from the Files app does not work well in Safari, so use a URL.

## TV mode

The TV shows the board while the GM runs the game from the iPad, Jackbox-style. It works at **https://ff.eventurelog.ca**, which a Cloudflare Worker serves, with no PC needed.

1. On the TV's browser (a laptop on HDMI with Chrome full screen is best), open **ff.eventurelog.ca/tv**. It shows a 4-letter game code. Click the screen once to turn on sound.
2. On the iPad, open **ff.eventurelog.ca**. Under **📺 TV**, type the code and tap **Connect**. That iPad is now the game master, and only it can drive this game.
3. Play as usual. The TV shows the question, the face-off (who buzzed first), the board, strikes, the pot, scores and team photos, with the same sounds.

What to know:

- **The iPad is the whole game.** The TV only mirrors it. Answers reach the TV only once they're revealed, never the GM's list.
- **If the internet drops,** the game carries on on the iPad and the TV says *Waiting for the iPad…*. When the line is back, the TV catches up by itself. Reloading the TV keeps the same code.
- **Someone else typed the code first?** The first iPad to connect is the game master, so your iPad says the code *already has a game master*. Press **N** on the TV (or click **New code**) to get a fresh code. If an iPad is already connected, the TV asks you to press N a second time. The old room, and whoever took it, no longer reaches the TV.
- **Resume:** the room keeps a copy of the game. If the iPad reloads or loses its storage, open the iPad's game link again (it carries the code), and **Resume game** brings back the questions, scores and photos.
- **Photos** go to the TV once, shrunk to 1,024 pixels. They're held only in the room while it lasts, which is 12 hours after it was last used, and once a finished game's room has nobody left in it (no iPad, no TV), they're deleted at once.
- Several games can run at once, each with its own code.

### Hosting on Cloudflare

One Worker (`worker/`, `wrangler.jsonc`) serves the game's files and runs one Durable Object per game code. It uses the same `shared/room.js` room logic as the Node relay, with hibernating WebSockets, and it fits the free plan. A room is dropped 12 hours after it was last used. A second, small Durable Object (`Guard`) counts wrong room codes per address: after 60 in an hour, that address can't join any room until the hour is up, so codes can't be guessed to watch other games. `.assetsignore` keeps the code, tests and docs off the public site.

```
npm install
npx wrangler dev --persist-to ../ff-wrangler-state   # http://127.0.0.1:8787, the Workers runtime locally, no login needed
npx wrangler login
npx wrangler deploy
```

Keep `--persist-to` pointing outside the repo. The site's files are the repo root, so local state written inside it makes `wrangler dev` reload in a loop. To test against it: `cd server && BASE=http://127.0.0.1:8787 npm run e2e`.

### The local relay (fallback)

`server/` runs the same thing on any PC with Node. It's useful if Cloudflare is ever unavailable, or with a tunnel.

```
cd server
npm install
npm start          # http://127.0.0.1:8090, local only
npm test           # room logic
npm run e2e        # two browsers: a full round, a dropped line, Resume, two rooms (needs Chrome)
```

It listens on 127.0.0.1 only, so nothing on the local network can reach it and Windows doesn't ask about the firewall. Its rooms live in memory, so restarting it means a new code on the TV.

## Team photos

On Setup, each team has **Add photo**, which opens the iPad's photos or camera. The photo is shrunk on the iPad to 512 pixels on its longest side and shown next to the team's name in the face-off, on the scoreboard and on the final score. **Change photo** picks another one, and **Remove** takes it off. A team with no photo looks the same as before.

Photos stay on the iPad. They're kept in Safari's storage for this app, so they work offline and come back after a reload, but they're never uploaded, never part of this repo and never on the website.

## Adding questions

**Built-in sets**: Setup has buttons for the sets that ship with the app (Game night, Family favorites, Everyday family, Two families, Christmas).
Game night and Family favorites are written for a Filipino family vs a mixed Vietnamese-Filipino family: every question is about what both cultures share (cooking, fish sauce, rice, karaoke, parents), so neither side gets home turf.
The first time the app opens on a device it loads Game night by itself. The sets are cached, so they load offline too.

You can also make your own, and mix freely:

- **In the app**: Setup → **+ Add a question**. Type the question and up to 8 answers with points.
  Points are how many of the 100 people surveyed gave that answer, so the total can't go over 100 (it's usually under). Answers get sorted by points on save.
  Each question in the list has Edit, move up/down and delete buttons. **Download as .csv** backs the whole list up.
- **Spreadsheet**: upload a `.xlsx` or `.csv` in the format below.

## Spreadsheet format

One row per question, best answer first. A header row is fine.

```
Question | Answer 1 | Points 1 | Answer 2 | Points 2 | ... | Answer 8 | Points 8 | Multiplier
```

Multiplier is optional: 1, 2 or 3 (blank means 1).

Three more optional columns can follow, in this order or anywhere a header row names them:

- **Question (Tagalog)** and **Question (Vietnamese)**: shown smaller under the English question on the TV and the iPad.
- **Answer hints (TL / VI)**: one hint per answer, in board order, separated by `|`, each written `Tagalog / Vietnamese`, e.g. `pera / tiền | damit / quần áo`. Either side can be blank. The board stays English. These show only on the iPad's GM console (in TV mode), so the GM can match an answer shouted in either language. They never go to the TV.

Sheets without these columns load as before.

Rows with no question, no answers, or non-number points are skipped and listed on the setup screen.
Rows whose points total more than 100 are skipped. Rows not in descending order load with a warning.

## How a round goes

1. **Setup**: add questions or upload a sheet, name the teams, check the list, Start game.
   The **Setup** button on other screens goes behind the red cover (the list shows answers); **Continue game** resumes.
2. **Buzz**: GM reads the question and taps **Arm buzzers**. Each team slaps their half of the screen.
   First touch wins, shows its lead in milliseconds, and the app moves to the board by itself. Early taps flash red and do nothing.
3. **Face-off on the board**: the banner says who buzzed. GM taps **Check answer**.
4. **Checking any answer** (face-off, regular play, steal):
   - A red cover says turn the iPad to the GM. Tap it, then pick what the player said, or ✗.
     Picking only highlights it; tap another to change your mind, then **Lock in**.
   - Still wrong? The green cover has **↩ Change ruling**. Nothing counts until the reveal tap.
   - A green cover says turn it back. One tap plays everything: "Survey says…" with a drum roll, then the flip with a ding, or the big X with a buzzer.
   - In the face-off, the #1 answer wins control at once; otherwise the other team guesses and the higher answer wins. Both missing means **Redo face-off**.
   - The board then says who has control, with **Play** or **Pass**.
5. **Regular play**: keep using **Check answer**. ✗ counts as a strike. **Strike** and tapping a slot directly still work.
   On the third strike the other team gets one guess to **steal**; the pot goes to whoever wins it. Clearing the board also wins the pot.
   **Give pot to …** is the manual override. Tap a score to type a correction.
   Each question has its own **×1 / ×2 / ×3**, from the editor or the sheet. The buttons under the pot override it for one round.
6. **Next question / Finish game** appears in the banner when the round is over. Finish shows the final score and winner; **Play again** starts over.
7. **Undo** (side panel) takes back the last action: a reveal, strike, face-off pick, Play/Pass, steal, pot award, ×2/×3 or score edit.
   Tap it again to go further back. The list clears when you move to another question.
   **◀ / ▶** in the middle of a round (anything revealed, struck or buzzed, pot not yet given) asks first, and **↶ Back to question N** on the next screen brings the round back.
8. **GM view** (top-right pill) shows every answer. Anything revealed or struck there plays with animation and sound when you switch back.
9. **Timer**: whoever has to answer gets 30 seconds. It starts when the question shows, and starts over for the player who
   buzzed, for each answer after that, and for the steal. It stands still while an answer is being checked. At zero there is a
   buzzer and *Time's up!*, and that is all: no strike, no points. The GM decides. **❚❚** pauses it and **↻** starts it over;
   Setup → **⏱ 30-second timer** turns it off. In TV mode the TV counts down too.
10. **Sound**: game-show style sounds made in code (not the TV show's). Toggle with the Sound button. If the iPad is silent, check its volume and silent switch.
