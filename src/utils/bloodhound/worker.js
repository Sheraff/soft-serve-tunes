import { compile, Matcher } from "./matcher.js";
// The types of the page and of workers do not go together.
const scope = self;
const matchers = new Map();
/** The last search for each list, if it has not had its turn yet. */
const waiting = new Map();
const answer = (response) => scope.postMessage(response);
async function run(id) {
    const matcher = matchers.get(id);
    await matcher?.catch(() => { });
    // Let the messages in that have arrived since, one of which may be a newer search.
    await new Promise(resolve => setTimeout(resolve));
    const last = waiting.get(id);
    waiting.delete(id);
    // The list may be closed by now.
    if (!last || !matcher)
        return;
    const { search, query } = last;
    try {
        answer({ id, search, matches: (await matcher).search(query) });
    }
    catch (error) {
        answer({ id, search, error: String(error) });
    }
}
scope.onmessage = ({ data }) => {
    const { id } = data;
    if (data.type === "list") {
        const matcher = compile().then(module => new Matcher(module, data.source));
        // Whoever searches gets to know.
        matcher.catch(() => { });
        matchers.set(id, matcher);
    }
    else if (data.type === "close") {
        matchers.delete(id);
        waiting.delete(id);
    }
    else {
        const { search, query } = data;
        const running = waiting.has(id);
        waiting.set(id, { search, query });
        if (!running)
            run(id);
    }
};
