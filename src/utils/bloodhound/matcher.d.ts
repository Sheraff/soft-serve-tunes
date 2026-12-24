import { type Source } from "./text.js";
export type Match = {
    /** The place of the item in the list. */
    index: number;
    /** From 0 to 1. */
    score: number;
};
/** The engine, which is compiled only once. */
export declare function compile(): Promise<WebAssembly.Module>;
/** Searches a list, without keeping it. */
export declare class Matcher {
    #private;
    constructor(module: WebAssembly.Module, source: Source);
    /** How much memory this uses, in bytes. */
    get size(): number;
    /** The best matches, the best first. */
    search(query: string): Match[];
}
