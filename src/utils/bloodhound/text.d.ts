/** Where to find the text of an item: a path such as `artist.name`, which can go through arrays, or a function. */
export type Key<T> = string | ((item: T) => string | readonly string[] | null | undefined);
export type Options<T> = {
    /** The fields to search in, with a weight from 0 to 1. Without keys, items have to be strings. */
    keys?: readonly (Key<T> | {
        key: Key<T>;
        weight: number;
    })[];
    /** The most results that a search can return: 12 if not given. */
    limit?: number;
    /** The lowest score of a match, from 0 to 1: 0.2 if not given. */
    threshold?: number;
    /**
     * Whether to add what is least different when there are fewer matches than `limit`, so that there are always as many results if
     * the list has them. Those come after all matches, and their scores are below the threshold.
     */
    fill?: boolean;
};
/** The text of a list, which is all that a matcher needs of it. */
export type Source = {
    /** Records, each with a `RECORD_END`, in strings of any size. */
    parts: string[];
    count: number;
    /** Out of `PERFECT`, as is the threshold. */
    weights: number[];
    threshold: number;
    limit: number;
    fill: boolean;
};
export declare const PERFECT = 1000000;
export declare function extract<T>(list: Iterable<T>, { keys, limit, threshold, fill }: Options<T>): Source;
/**
 * Text without what people leave out when they type: diacritics, case, and variants such as `ﬁ` and `Ａ`.
 *
 * The engine does the rest: case of ASCII, punctuation, and letters like `ø` that Unicode does not decompose.
 */
export declare function fold(text: string): string;
/** A query, folded and without what separates values. */
export declare function foldQuery(query: string): string;
