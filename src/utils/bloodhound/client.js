import { extract } from "./text.js";
let shared;
let lastId = 0;
/** All lists have the same worker, which goes away with the last of them, or if it fails. */
function connect() {
    if (shared)
        return shared;
    const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    const connection = { worker, lists: new Map() };
    worker.onmessage = ({ data: { id, search, matches, error } }) => {
        const list = connection.lists.get(id);
        // An older search may have been running already when the newer one was sent.
        if (!list?.waiting || list.search !== search)
            return;
        const { resolve, reject } = list.waiting;
        list.waiting = undefined;
        if (matches)
            resolve(matches);
        else
            reject(new Error(error));
    };
    // Errors of a search come as messages, so after any other there is nothing to expect from this worker.
    const fail = (reason) => {
        connection.failed = new Error(reason);
        disconnect(connection);
        for (const list of connection.lists.values()) {
            list.waiting?.reject(connection.failed);
            list.waiting = undefined;
        }
    };
    worker.onerror = event => fail(event.message || "The worker could not start");
    worker.onmessageerror = () => fail("The worker sent something that could not be read");
    return shared = connection;
}
/** The next list gets a new worker. */
function disconnect(connection) {
    connection.worker.terminate();
    if (shared === connection)
        shared = undefined;
}
/** Like `createMatcher`, in a worker. Only getting the text out of the list happens here. */
export function createWorkerMatcher(list, options = {}) {
    const source = extract(list, options);
    const connection = connect();
    const { worker, lists } = connection;
    const id = ++lastId;
    const own = { search: 0 };
    lists.set(id, own);
    const send = (request) => worker.postMessage(request);
    send({ type: "list", id, source });
    return {
        search(query) {
            if (!lists.has(id))
                return Promise.resolve(undefined);
            if (connection.failed)
                return Promise.reject(connection.failed);
            own.waiting?.resolve(undefined);
            return new Promise((resolve, reject) => {
                own.waiting = { resolve, reject };
                send({ type: "search", id, search: ++own.search, query });
            });
        },
        close() {
            if (!lists.delete(id))
                return;
            own.waiting?.resolve(undefined);
            if (connection.failed)
                return;
            if (lists.size)
                send({ type: "close", id });
            else
                disconnect(connection);
        },
    };
}
