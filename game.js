'use strict';
/**
 * Judgement (a.k.a. Oh Hell / Kachufool) rules engine. Pure logic, no I/O.
 *
 * Vocabulary (as used in the UI)
 *  - a "game" is one deal: cards are dealt, everyone bids, all the hands are played, points are scored.
 *    (internally still called a round: roundIdx, endRound ...)
 *  - a "hand" is what other card games call a trick: one card from each player, one winner.
 *    (internally still called a trick: trick, tricksWon ...)
 *
 * Rules implemented
 *  - 2 to 8 players, one 52-card deck, Ace high.
 *  - The host picks how many games to play and how the number of cards dealt changes from game to game:
 *      same        every game deals the most cards the deck allows (max)
 *      increasing  1, 2, 3 ... one more each game, stopping at the most the deck allows
 *      decreasing  starts at min(games, max) and goes down by one to 1, then stays at 1
 *    where max = floor(52 / players).
 *  - The cards in play: with n players the deck is cut to n x max cards. The leftover cards (52 - n x max) are
 *    taken out. By default the LOWEST cards are taken out (2s first, then 3s ...; within a rank clubs, diamonds,
 *    spades, hearts) so the high cards always stay in. The host can instead choose "random" removal.
 *    Increasing / decreasing games deal only part of this pool.
 *  - Trump rotates every game: Spades, Diamonds, Clubs, Hearts.
 *  - Dealer rotates clockwise. Bidding and the first lead start left of the dealer.
 *  - Everyone bids how many hands they will win. Must follow suit if able.
 *  - Score for a game: win exactly your bid -> 10 x bid, except bid 0 -> 10 and bid 1 -> 15.
 *    Missing the bid scores 0.
 *  - Optional "hook" rule: the last bidder may not bid a number that makes total bids equal the cards dealt.
 */

const SUITS = ['S', 'D', 'C', 'H'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const TRUMP_ORDER = ['S', 'D', 'C', 'H'];

const rankVal = (c) => RANKS.indexOf(c[0]);
const suitOf = (c) => c[1];

function makeDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push(r + s);
  return d;
}

function shuffle(a, rng = Math.random) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function maxHand(n) {
  return Math.floor(52 / n);
}

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const MAX_GAMES = 60;
const DEALINGS = ['same', 'up', 'down'];
const REMOVALS = ['lowest', 'random'];
const REMOVE_SUIT_ORDER = ['C', 'D', 'S', 'H'];

/** The cards used with n players. 'lowest': drop the lowest cards (2s, then 3s...; clubs, diamonds, spades, hearts). */
function cardPool(n, removal) {
  const keep = n * maxHand(n);
  const deck = makeDeck();
  if (removal === 'random' || keep >= deck.length) return deck; // random: the shuffle decides which cards are left over
  deck.sort((a, b) => rankVal(a) - rankVal(b) || REMOVE_SUIT_ORDER.indexOf(suitOf(a)) - REMOVE_SUIT_ORDER.indexOf(suitOf(b)));
  return deck.slice(deck.length - keep);
}

const clampInt = (v, lo, hi, dflt) => {
  const x = Math.floor(Number(v));
  return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : dflt;
};

/** Cards dealt in each game: an array with one entry per game. */
function buildPlan(n, games, dealing) {
  const max = maxHand(n);
  const g = clampInt(games, 1, MAX_GAMES, 10);
  const plan = [];
  if (dealing === 'up') {
    for (let i = 0; i < g; i++) plan.push(Math.min(max, 1 + i));
  } else if (dealing === 'down') {
    const start = Math.min(g, max);
    for (let i = 0; i < g; i++) plan.push(Math.max(1, start - i));
  } else {
    for (let i = 0; i < g; i++) plan.push(max);
  }
  return plan;
}

/** Points for one player for one game. */
function scoreFor(bid, won) {
  if (bid !== won) return 0;
  if (bid === 0) return 10;
  if (bid === 1) return 15;
  return 10 * bid;
}

function sortHand(hand) {
  return hand.sort((a, b) => {
    const sa = SUITS.indexOf(suitOf(a));
    const sb = SUITS.indexOf(suitOf(b));
    return sa !== sb ? sa - sb : rankVal(b) - rankVal(a);
  });
}

class Game {
  /**
   * @param {{name:string, bot?:boolean, avatar?:string}[]} players
   * @param {{hook?:boolean, games?:number, dealing?:'same'|'up'|'down', removal?:'lowest'|'random', rng?:()=>number, dealer?:number}} opts
   */
  constructor(players, opts = {}) {
    if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) throw new Error(`Judgement needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players`);
    this.rng = opts.rng || Math.random;
    this.hook = !!opts.hook;
    this.n = players.length;
    this.seats = players.map((p) => ({ name: p.name, bot: !!p.bot, avatar: p.avatar || '', score: 0 }));
    this.dealing = DEALINGS.includes(opts.dealing) ? opts.dealing : 'same';
    this.removal = REMOVALS.includes(opts.removal) ? opts.removal : 'lowest';
    this.plan = buildPlan(this.n, opts.games, this.dealing);
    this.pool = cardPool(this.n, this.removal);
    this.roundIdx = -1;
    this.dealer = opts.dealer != null ? opts.dealer : Math.floor(this.rng() * this.n);
    this.history = [];
    this.phase = 'lobby';
    this.hands = [];
    this.bids = [];
    this.tricksWon = [];
    this.trick = [];
    this.resolving = false;
    this.pendingWinner = null;
    this.lastTrick = null;
    this.startRound();
  }

  startRound() {
    this.roundIdx++;
    if (this.roundIdx > 0) this.dealer = (this.dealer + 1) % this.n;
    this.handSize = this.plan[this.roundIdx];
    this.trump = TRUMP_ORDER[this.roundIdx % 4];
    const deck = shuffle(this.pool.slice(), this.rng);
    this.hands = [];
    for (let i = 0; i < this.n; i++) {
      this.hands.push(sortHand(deck.splice(0, this.handSize)));
    }
    this.bids = Array(this.n).fill(null);
    this.tricksWon = Array(this.n).fill(0);
    this.trick = [];
    this.resolving = false;
    this.pendingWinner = null;
    this.lastTrick = null;
    this.tricksPlayed = 0;
    this.leader = (this.dealer + 1) % this.n;
    this.turn = this.leader;
    this.phase = 'bidding';
  }

  /** Cards out of play (only known for 'lowest' removal, where they are the same every game). */
  removedCards() {
    if (this.removal !== 'lowest') return null;
    const inPool = new Set(this.pool);
    return makeDeck().filter((c) => !inPool.has(c));
  }

  bidsMade() {
    return this.bids.filter((b) => b !== null).length;
  }

  legalBids(seat) {
    const all = [];
    for (let k = 0; k <= this.handSize; k++) all.push(k);
    if (this.hook && this.bidsMade() === this.n - 1 && this.bids[seat] === null) {
      const sum = this.bids.reduce((a, b) => a + (b || 0), 0);
      const banned = this.handSize - sum;
      return all.filter((k) => k !== banned);
    }
    return all;
  }

  bid(seat, k) {
    if (this.phase !== 'bidding') throw new Error('Not bidding');
    if (seat !== this.turn) throw new Error('Not your turn');
    if (!Number.isInteger(k) || !this.legalBids(seat).includes(k)) throw new Error('Illegal bid');
    this.bids[seat] = k;
    if (this.bidsMade() === this.n) {
      this.phase = 'playing';
      this.turn = this.leader;
    } else {
      this.turn = (this.turn + 1) % this.n;
    }
  }

  legalPlays(seat) {
    const hand = this.hands[seat];
    if (this.trick.length === 0) return hand.slice();
    const led = suitOf(this.trick[0].card);
    const follow = hand.filter((c) => suitOf(c) === led);
    return follow.length ? follow : hand.slice();
  }

  /** true if card a beats card b in the current trick context */
  beats(a, b) {
    if (suitOf(a) === suitOf(b)) return rankVal(a) > rankVal(b);
    return suitOf(a) === this.trump;
  }

  currentWinner(trick = this.trick) {
    let best = trick[0];
    for (const t of trick) if (this.beats(t.card, best.card)) best = t;
    return best;
  }

  play(seat, card) {
    if (this.phase !== 'playing' || this.resolving) throw new Error('Not playing');
    if (seat !== this.turn) throw new Error('Not your turn');
    if (!this.legalPlays(seat).includes(card)) throw new Error('Illegal card');
    this.hands[seat].splice(this.hands[seat].indexOf(card), 1);
    this.trick.push({ seat, card });
    if (this.trick.length === this.n) {
      this.resolving = true;
      this.pendingWinner = this.currentWinner().seat;
      this.turn = -1;
      return { trickComplete: true, winner: this.pendingWinner };
    }
    this.turn = (this.turn + 1) % this.n;
    return { trickComplete: false };
  }

  finishTrick() {
    if (!this.resolving) return;
    const winner = this.pendingWinner;
    this.tricksWon[winner]++;
    this.tricksPlayed++;
    this.lastTrick = { cards: this.trick.slice(), winner };
    this.trick = [];
    this.resolving = false;
    this.pendingWinner = null;
    this.leader = winner;
    this.turn = winner;
    if (this.tricksPlayed === this.handSize) this.endRound();
  }

  endRound() {
    const points = this.seats.map((_, i) => scoreFor(this.bids[i], this.tricksWon[i]));
    points.forEach((p, i) => (this.seats[i].score += p));
    this.history.push({
      round: this.roundIdx + 1,
      handSize: this.handSize,
      trump: this.trump,
      dealer: this.dealer,
      bids: this.bids.slice(),
      tricks: this.tricksWon.slice(),
      points,
    });
    this.turn = -1;
    this.phase = this.roundIdx === this.plan.length - 1 ? 'gameEnd' : 'roundEnd';
  }

  nextRound() {
    if (this.phase === 'roundEnd') this.startRound();
  }

  standings() {
    return this.seats
      .map((s, i) => ({ seat: i, name: s.name, score: s.score }))
      .sort((a, b) => b.score - a.score);
  }

  /** What a given seat is allowed to see. */
  view(seat) {
    return {
      phase: this.phase,
      round: this.roundIdx + 1,
      rounds: this.plan.length,
      handSize: this.handSize,
      trump: this.trump,
      dealer: this.dealer,
      turn: this.turn,
      leader: this.leader,
      hook: this.hook,
      removal: this.removal,
      removed: this.removedCards(),
      dealing: this.dealing,
      n: this.n,
      bidTotal: this.bids.reduce((a, b) => a + (b || 0), 0),
      players: this.seats.map((p, i) => ({
        name: p.name,
        bot: p.bot,
        avatar: p.avatar,
        score: p.score,
        bid: this.bids[i],
        tricks: this.tricksWon[i],
        cards: this.hands[i].length,
      })),
      you: seat,
      hand: this.hands[seat].slice(),
      trick: this.trick.map((t) => ({ seat: t.seat, card: t.card })),
      resolving: this.resolving,
      winner: this.resolving ? this.pendingWinner : null,
      lastTrick: this.lastTrick,
      legalBids: this.phase === 'bidding' && this.turn === seat ? this.legalBids(seat) : [],
      legalPlays: this.phase === 'playing' && this.turn === seat && !this.resolving ? this.legalPlays(seat) : [],
      history: this.history,
    };
  }
}

/* ------------------------------ Bots ------------------------------ */

function botBid(game, seat) {
  const hand = game.hands[seat];
  const hs = game.handSize;
  let est = 0;
  for (const c of hand) {
    const r = rankVal(c);
    if (suitOf(c) === game.trump) {
      est += 0.12 + (r / 12) * 0.83; // 2 -> .12, A -> .95
    } else {
      est += r === 12 ? 0.7 : r === 11 ? 0.38 : r === 10 ? 0.18 : r === 9 ? 0.07 : 0;
    }
  }
  // More opponents means high cards win less often; very short hands are mostly luck.
  est *= Math.min(1, 6.5 / game.n);
  est += (game.rng() - 0.5) * 0.6;
  const legal = game.legalBids(seat);
  const target = Math.max(0, Math.min(hs, Math.round(est)));
  let best = legal[0];
  for (const k of legal) if (Math.abs(k - est) < Math.abs(best - est) || (Math.abs(k - est) === Math.abs(best - est) && Math.abs(k - target) < Math.abs(best - target))) best = k;
  return best;
}

function botPlay(game, seat) {
  const legal = game.legalPlays(seat);
  if (legal.length === 1) return legal[0];
  const trump = game.trump;
  const power = (c) => rankVal(c) + (suitOf(c) === trump ? 20 : 0);
  const asc = (a, b) => power(a) - power(b);
  const need = game.bids[seat] - game.tricksWon[seat];
  const remaining = game.handSize - game.tricksPlayed;
  const wantTrick = need > 0 && need <= remaining;

  if (game.trick.length === 0) {
    const sorted = legal.slice().sort(asc);
    return wantTrick ? sorted[sorted.length - 1] : sorted[0];
  }
  const cur = game.currentWinner().card;
  const winners = legal.filter((c) => game.beats(c, cur)).sort(asc);
  const losers = legal.filter((c) => !game.beats(c, cur)).sort(asc);
  if (wantTrick) {
    if (winners.length) return winners[0];
    return losers[0];
  }
  if (losers.length) return losers[losers.length - 1];
  return winners[0];
}

module.exports = { Game, botBid, botPlay, buildPlan, scoreFor, maxHand, makeDeck, SUITS, RANKS, TRUMP_ORDER, DEALINGS, REMOVALS, cardPool, MIN_PLAYERS, MAX_PLAYERS, MAX_GAMES, clampInt, rankVal, suitOf };
