import engine from "./engine.js";
import { fold, foldQuery, PERFECT } from "./text.js";
// As in the engine.
const MAX_TOKENS = 16;
const TOKEN_BYTES = 128;
const TOKEN_JOINS = 64 * 3;
/** Words come in blocks. */
const BLOCK = 16;
const PAGE = 65536;
/** Enough for 16 long words, which is all that counts if it is not the same as something in the list. */
const QUERY_BYTES = 2048;
const encoder = new TextEncoder();
let compiled;
/** The engine, which is compiled only once. */
export function compile() {
    return compiled ??= WebAssembly.compile(Uint8Array.from(atob(engine), c => c.charCodeAt(0)));
}
/** The memory of an instance, from which parts can be taken but not given back. */
class Memory {
    exports;
    #end;
    constructor(module) {
        this.exports = new WebAssembly.Instance(module).exports;
        this.#end = this.size;
    }
    get size() {
        return this.exports.memory.buffer.byteLength;
    }
    /** The address of zeroed memory for a number of bytes, right after what was taken before. */
    take(bytes) {
        const at = this.#end;
        const end = at + Math.ceil(bytes / 8) * 8;
        const missing = end - this.size;
        if (missing > 0)
            this.exports.memory.grow(Math.ceil(missing / PAGE));
        // Only now, as there may not be that much.
        this.#end = end;
        return at;
    }
    /** Valid until memory is taken again. */
    bytes(at, length) {
        return new Uint8Array(this.exports.memory.buffer, at, length);
    }
}
/** Memory for a number of elements of a size in bytes. */
const slice = (memory, length, size = 1) => [memory.take(length * size), length];
/**
 * Makes an index in memory that is only for this, a part of the text at a time. Nothing is returned if there is not enough room:
 * for the words, of which there can be three quarters of `slots`, or for the text of a part.
 */
function build(work, parts, slots, room) {
    const words = slots / 4 * 3;
    const source = work.take(room);
    const done = slice(work, 5, 4);
    const text = slice(work, words * 10);
    const sizes = slice(work, words);
    const letters = slice(work, words, 4);
    const table = slice(work, slots, 4);
    const starts = slice(work, words, 4);
    // Last in memory, to grow with each part.
    const records = work.take(0);
    let entries = 0;
    for (const part of parts) {
        const folded = fold(part);
        const { read, written } = encoder.encodeInto(folded, work.bytes(source, room));
        if (read < folded.length)
            return;
        const [, , used] = new Uint32Array(work.exports.memory.buffer, ...done);
        const missing = used + written * 2 + 2 - entries;
        if (missing > 0) {
            work.take(missing * 2);
            entries += missing;
        }
        if (!work.exports.bh_build(source, written, ...done, ...text, ...sizes, ...letters, records, entries, ...table, ...starts))
            return;
    }
    const [count, textBytes, used, longest, longestBytes] = new Uint32Array(work.exports.memory.buffer, ...done);
    const padded = Math.ceil(count / BLOCK) * BLOCK;
    return {
        parts: [[[text[0], textBytes], 1], [[sizes[0], padded], 1], [[letters[0], padded], 4], [[records, used], 2]],
        longest: longest,
        longestBytes: longestBytes,
    };
}
/** Searches a list, without keeping it. */
export class Matcher {
    #module;
    #memory;
    /** Everything that does not change between searches, in the order of the engine's parameters. */
    #fixed;
    #words;
    #query;
    /** What the engine remembers of the last search. */
    #state;
    /** For the words of a query after the first ones. */
    #rest;
    #best;
    /** Last in memory, to have it grow with the number of words in a query. */
    #grades;
    #room = 0;
    #threshold;
    #fill;
    #count;
    constructor(module, source) {
        this.#module = module;
        // Most lists have few different words. If this one has more, it needs another try with more room.
        let slots = 4096;
        while (slots < source.parts.reduce((sum, part) => sum + part.length, 0) / 48)
            slots *= 2;
        // UTF-8 takes at most three bytes for each unit of UTF-16. Very few characters become more than one when they are folded.
        let room = source.parts.reduce((most, part) => Math.max(most, part.length), 0) * 3;
        let work = new Memory(module);
        let index = build(work, source.parts, slots, room);
        while (!index) {
            slots *= 2;
            room *= 2;
            work = new Memory(module);
            index = build(work, source.parts, slots, room);
        }
        // Building takes more memory than searching, and memory cannot be given back, so only the result moves to a new one.
        const memory = this.#memory = new Memory(module);
        const parts = index.parts.map(([[at, length], size]) => {
            const part = slice(memory, length, size);
            memory.bytes(part[0], length * size).set(work.bytes(at, length * size));
            return part;
        });
        const weights = slice(memory, source.weights.length, 4);
        new Uint32Array(memory.exports.memory.buffer, ...weights).set(source.weights);
        this.#fixed = [...parts, weights].flat();
        this.#words = parts[1][1];
        // The words of any text of the list fit, to find out that it is the same.
        this.#query = slice(memory, Math.max(QUERY_BYTES, index.longestBytes));
        this.#state = [...slice(memory, MAX_TOKENS * TOKEN_BYTES), ...slice(memory, MAX_TOKENS * TOKEN_JOINS, 8)];
        this.#rest = slice(memory, Math.max(0, index.longest - MAX_TOKENS), 4);
        this.#best = slice(memory, source.limit, 8);
        this.#grades = memory.take(0);
        this.#threshold = source.threshold;
        this.#fill = source.fill;
        this.#count = source.count;
    }
    /** How much memory this uses, in bytes. */
    get size() {
        return this.#memory.size;
    }
    /** Puts a query in memory. If there is no room for all of it, only its words go there, and if those do not fit, the first ones. */
    #write(folded) {
        const [at, room] = this.#query;
        const { read, written } = encoder.encodeInto(folded, this.#memory.bytes(at, room));
        if (read === folded.length)
            return [at, written, true];
        // This is rare, so the memory for it is not kept.
        const work = new Memory(this.#module);
        const size = slice(work, 1, 4);
        const out = slice(work, room);
        const text = slice(work, folded.length * 3);
        const all = encoder.encodeInto(folded, work.bytes(...text)).written;
        const whole = work.exports.bh_normalize(text[0], all, ...out, ...size) !== 0;
        const [bytes] = new Uint32Array(work.exports.memory.buffer, ...size);
        this.#memory.bytes(at, room).set(work.bytes(out[0], bytes));
        return [at, bytes, whole];
    }
    /** The best matches, the best first. */
    search(query) {
        const [at, written, whole] = this.#write(foldQuery(query));
        const words = this.#memory.exports.bh_count_words(at, written);
        if (words > this.#room) {
            this.#memory.take((words - this.#room) * this.#words * 2);
            this.#room = words;
        }
        if (!words)
            return [];
        const run = (least, loose) => {
            const found = this.#memory.exports.bh_search(...this.#fixed, at, written, whole ? 1 : 0, least, loose ? 1 : 0, ...this.#state, this.#grades, this.#room * this.#words, ...this.#rest, ...this.#best);
            // Each result is a number of 64 bits, with the place in the low half and the score in the high one.
            const best = new Uint32Array(this.#memory.exports.memory.buffer, this.#best[0], found * 2);
            return Array.from({ length: found }, (_, i) => ({ index: best[i * 2], score: best[i * 2 + 1] / PERFECT }));
        };
        const matches = run(this.#threshold, false);
        const [, limit] = this.#best;
        if (!this.#fill || matches.length >= limit)
            return matches;
        // There is room for all matches among these, so without them there are still enough.
        const known = new Set(matches.map(match => match.index));
        const most = (this.#threshold - 1) / PERFECT;
        const add = ({ index, score }) => {
            if (matches.length >= limit || known.has(index))
                return;
            known.add(index);
            matches.push({ index, score: Math.min(score, most) });
        };
        run(1, true).forEach(add);
        // Some may have nothing in common with the query at all.
        for (let index = 0; matches.length < Math.min(limit, this.#count); index++)
            add({ index, score: 0 });
        return matches;
    }
}
