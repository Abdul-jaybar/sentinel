/** Portfolios, coins and settings. No price data here, so the page can load it early. */
import { PRESETS } from "@/lib/presets";

export const BENCHMARK = "bitcoin";
export const TRAIN_WINDOW = 120;
export const HORIZON = 30;
export const STRIDE = 3;
export const BACKTEST_PATHS = 400;
export const PATHS = 2000;

/** One line of a portfolio, the way a person would describe it. */
export interface Holding {
  coinId: string;
  symbol: string;
  side: "long" | "short";
  /** Your own money behind this position, in dollars. */
  money: number;
  leverage: number;
}

export interface Book {
  id: string;
  holdings: Holding[];
}

export interface Settings {
  /** Days of history the forecast is built from. */
  lookback: number;
  horizon: number;
  /** Loss that counts as ruin, e.g. 0.5. */
  ruin: number;
  blockLength: number;
  drift: "zero" | "sample";
}

export const DEFAULTS: Settings = {
  lookback: TRAIN_WINDOW,
  horizon: HORIZON,
  ruin: 0.5,
  blockLength: 5,
  drift: "zero",
};

export const COINS: { coinId: string; symbol: string; name: string }[] = [
  { coinId: "bitcoin", symbol: "BTC", name: "Bitcoin" },
  { coinId: "ethereum", symbol: "ETH", name: "Ethereum" },
  { coinId: "solana", symbol: "SOL", name: "Solana" },
  { coinId: "ripple", symbol: "XRP", name: "XRP" },
  { coinId: "cardano", symbol: "ADA", name: "Cardano" },
  { coinId: "avalanche-2", symbol: "AVAX", name: "Avalanche" },
  { coinId: "chainlink", symbol: "LINK", name: "Chainlink" },
  { coinId: "dogecoin", symbol: "DOGE", name: "Dogecoin" },
  { coinId: "polkadot", symbol: "DOT", name: "Polkadot" },
  { coinId: "uniswap", symbol: "UNI", name: "Uniswap" },
];

/**
 * The app's four presets, each opened fresh at the last close with $10,000.
 *
 * The presets carry entry prices from when they were written. At the dataset's
 * last close some of those positions would already have been liquidated, so the
 * site keeps the mix and the leverage and opens every position at today's price.
 */
export const BOOKS: Book[] = PRESETS.map((preset) => {
  const own = preset.positions.map((p) => Math.abs(p.quantity * p.entryPrice) / p.leverage);
  const total = own.reduce((a, b) => a + b, 0);
  return {
    id: preset.id,
    holdings: preset.positions.map((p, i) => ({
      coinId: p.coinId,
      symbol: p.symbol,
      side: p.quantity < 0 ? ("short" as const) : ("long" as const),
      money: Math.round((own[i] / total) * 10_000),
      leverage: p.leverage,
    })),
  };
});
