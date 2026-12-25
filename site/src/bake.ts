/** Run by the build: the default portfolio's sentences, so the HTML ships with real numbers in it. */
import { BOOKS, DEFAULTS, fullReport, futures } from "./bridge";
import results from "./results.json";
import { heroValues, proofValues, reportValues, type BookResult } from "./values";

const f = futures(BOOKS[0].holdings, DEFAULTS);
const full = fullReport(BOOKS[0].holdings, DEFAULTS);
console.log(JSON.stringify({ ...heroValues(BOOKS[0], DEFAULTS, f), ...reportValues(BOOKS[0], full), ...proofValues(results as unknown as BookResult[]) }));
