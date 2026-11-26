// TETR.IO compatible Park–Miller PRNG + 7-bag generator.
import { PIECE_ORDER, PieceType } from "./pieces";

export function normalizeSeed(s: number): number {
  let t = s % 2147483647;
  if (t <= 0) t += 2147483646;
  return t;
}

export class RNG {
  state: number;
  constructor(seed: number) {
    this.state = normalizeSeed(seed);
  }
  next(): number {
    this.state = (16807 * this.state) % 2147483647;
    return this.state;
  }
  nextFloat(): number {
    return (this.next() - 1) / 2147483646;
  }
  shuffle<T>(arr: T[]): T[] {
    let i = arr.length;
    if (i === 0) return arr;
    while (--i) {
      const j = Math.floor(this.nextFloat() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }
}

export function nextBag(rng: RNG): PieceType[] {
  return rng.shuffle(PIECE_ORDER.slice());
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 2147483646) + 1;
}
