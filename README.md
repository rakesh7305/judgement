# Judgement, version 10.0

Online multiplayer Judgement (Oh Hell) for 2 to 8 players, with optional bots.

**Version 10.0.** The version number is shown at the bottom of the home screen and at the bottom of the "How to play" window (the `?` button in the top bar), together with the screen size the page sees. If it does not say 10.0, you are looking at an older copy: stop the old server (Ctrl+C), start this folder with `npm start`, and reload the page.

## Run
1. Install Node.js 18 or newer (https://nodejs.org).
2. Open a terminal (Command Prompt on Windows) **in the unzipped `judgement` folder**, the one containing `package.json`.
3. Run:

        npm install
        npm start

   (`npm run dev` does the same thing. If you forget `npm install`, the first start installs what it needs.)
4. Open http://localhost:3000 in your browser. Use `PORT=3001 npm start` (Mac/Linux) or `set PORT=3001 && npm start` (Windows) for another port.

Create a room, share the 4-letter code or invite link, add bots to fill seats, start.
For friends on other networks, deploy anywhere that runs Node and supports WebSockets (Render, Fly.io, Railway, a VPS).

## Rules implemented
Words used in the game: a **game** is one deal (deal, bid, play all the hands, score). A **hand** is one card from every player, won by one player.

- 2 to 8 players, one 52-card deck, Ace high.
- The host sets, in the lobby:
  - **Games to play** (1 to 60).
  - **Cards dealt each game**:
    - *Same each game*: every game deals the most cards the deck allows (there is no cards-per-player setting any more).
    - *Increasing*: 1, 2, 3 ... one more each game, stopping at the most the deck allows.
    - *Decreasing*: starts at the number of games (or the most the deck allows, whichever is smaller) and goes down by one to 1, then stays at 1.
    - The most the deck allows is floor(52 / players): 26 for 2 players, 17 for 3, 13 for 4, 10 for 5, 8 for 6, 7 for 7, 6 for 8.
  - **Cards left over** (52 minus players x most): *Remove lowest* (default) takes out the lowest cards so every player gets the same number of cards and the high cards stay in play: 2s first, then 3s ...; within a rank clubs, diamonds, spades, hearts. Example: 5 players -> 50 cards in play, 2 of clubs and 2 of diamonds out. *Remove random* leaves it to the shuffle. Increasing and decreasing games deal only part of the same pool.
  - **Hook rule** (optional): the last bidder cannot make the total bids equal the cards dealt.
- Trump rotates every game: Spades, Diamonds, Clubs, Hearts. Dealer rotates.
- Bid the number of hands you will win using the  -  [ 4 ]  +  box (type a number or use the buttons; 0 up to the cards in your hand), then press Bid. Must follow suit if able.
- Score for each game: win exactly your bid and score **10 x bid**, except bid 0 scores **10** and bid 1 scores **15**. Missing your bid scores 0.
- When a hand is won, its cards slide across the table to the winner.
- Each player picks an avatar on the home screen or in the lobby (no two players share one).
- The player who wins a hand has the cards slide over to them, and the last hand stays on show beside them.

## Sound
- Mild background music during games, a chime when it is your turn to bid or lead, and a fanfare on the final standings.
- Everything is generated in the browser (no sound files). Each player can switch the music and the sounds off with the buttons in the top bar; the choice is remembered per browser and only affects that player.
- Browsers only allow sound after a click or tap, so music begins after your first click.

## Top bar
- Left: game number, cards dealt, trump (shown on white), total bids. Centre: whose turn it is; when it is your turn to bid or lead it turns yellow. Right: icon buttons (hover one to see its name): game settings, how to play, music, sounds, scores, leave.
- Game settings (games to play, dealing, hook rule) are in the gear button. The host can change them in the lobby; everyone else sees them read-only.
- The game screen is sized to fit the window without scrolling. Only a very small window will scroll.

## Files
- game.js: pure rules engine and bot logic (no I/O)
- server.js: HTTP + WebSocket rooms, reconnect, bots fill in for disconnected players
- public/: browser client

## Phones
- Landscape (sideways) phones get a compact layout that fits the screen.
- Browsers only allow sound after a tap, so the first tap anywhere starts audio; the music and sound buttons also work as that tap. If an iPhone is on silent, the game still plays sound through the media channel.


## Version history
- 10.0: phone fixes (page can no longer become wider than the screen, no double-tap zoom, no input-focus zoom), version shown in the app, README and zip name.
- 9.1: screen height measured from the real visible area; 320 px phones.
- 9.0: smaller code box, phone tiles that do not overlap, last hand placed beside its winner away from the centre.
- 8.0: bid - n + box, fixed card pool with lowest cards removed, landscape layout, mobile sound fixes.
