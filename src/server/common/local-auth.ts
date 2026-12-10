import { NextApiRequest } from "next"

/**
 * The "home network" shortcut. It is turned off: this always returns false.
 *
 * What it is for: when this returns true, the file, upload and local ping routes skip sign-in,
 * so that devices on the home network can fetch media and upload without a session.
 * It goes with `NEXT_PUBLIC_INTRANET_HOST`: the browser probes `<intranet host>/api/local/ping`
 * and, if that answers, talks to the app directly over the home network for media and uploads.
 * The session cookie belongs to the public origin and is not sent there, hence the shortcut.
 * While this returns false, the ping answers 401 and the browser stays on the public origin,
 * where sign-in applies.
 *
 * Why it is off: it never knew who the visitor was.
 * - It first looked at `req.socket.remoteAddress`. With `next start` (Next 13.4), a front process
 *   hands every request to a second process over 127.0.0.1
 *   (`next/dist/server/lib/start-server.js`, an `http-proxy` with `xfwd: true`).
 *   That address is always 127.0.0.1, with or without a reverse proxy in front of the app.
 *   Every request counted as local, and the file and upload routes were open to the internet
 *   without sign-in.
 * - It then looked at the last entry of `X-Forwarded-For`. That entry is the one Next's front
 *   process adds: the address of whoever connected to Next. Behind a reverse proxy, that is
 *   the proxy and not the visitor. Almost nobody counted as local, by accident.
 *
 * What turning it back on takes: behind one reverse proxy, the header reads
 * `..., <visitor, added by the reverse proxy>, <reverse proxy, added by Next>`.
 * - Only the entries added by Next and by your own proxies can be trusted. Anything to their left
 *   can be sent by the client and must never be trusted.
 * - Picking the visitor's entry therefore needs a setting that says how many proxies stand
 *   in front of the app: skip that many entries from the right, the next one is the visitor.
 * - Skipping the loopback entries is not enough: the reverse proxy's address as Next sees it
 *   is not always loopback (in a container it can be a private address).
 * - Once the visitor's address is known, `isLocalNetworkIp` below is the test to apply to it.
 *
 * The three callers are unchanged, so this function is the only place to change.
 */
export function getLocalNetworkAuth (_req: NextApiRequest): boolean {
	return false
}

/** Not called while the shortcut is off. Kept for whoever turns it back on. */
export function isLocalNetworkIp (ip: string) {
	return (
		ip === "::1"
		|| ip.startsWith("192.168.")
		|| ip.startsWith("10.0.")
		|| ip.startsWith("0.0.")
		|| ip.startsWith("127.0.")
	)
}
