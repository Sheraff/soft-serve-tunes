import type { Match } from "./matcher.js";
import { type Key, type Options } from "./text.js";
export type { Key, Match, Options };
export type WorkerMatcher = {
    /**
     * The best matches, the best first. Nothing if there was a newer search, or if this was closed, before it was done.
     *
     * If the worker fails, so do this and all later searches. A new matcher gets a new worker.
     */
    search(query: string): Promise<Match[] | undefined>;
    /** Frees the memory of the list. */
    close(): void;
};
/** Like `createMatcher`, in a worker. Only getting the text out of the list happens here. */
export declare function createWorkerMatcher<T>(list: Iterable<T>, options?: Options<T>): WorkerMatcher;
