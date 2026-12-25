# The Sentinel website

A static page that explains the engine twice, once in plain words and once with the maths, and runs the real code in the visitor's browser.

```bash
cd site
npm ci
npm run results   # reruns every backtest and rewrites src/results.json
npm run build     # writes dist/
```

- `src/bridge.ts` is the only file that talks to the engine in `../src/lib/risk`. The worker, the build and the results script all go through it.
- `src/results.json` holds the backtest numbers. `tests/site.test.ts` fails if they stop matching the engine.
- `src/values.ts` writes every sentence that contains a number.
- Formulas are rendered by KaTeX at build time. Code excerpts are cut from the engine's source at build time, so they can't drift.

The four portfolios are the app's presets, with the same mix and leverage, opened fresh at the last close in the dataset with $10,000. That's why the numbers differ from the table in the main README, which uses the entry prices the presets were written with.

On Vercel: root directory `site`, with files outside the root directory included.
