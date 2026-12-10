import { NextApiRequest } from "next"

export function getLocalNetworkAuth (req: NextApiRequest) {
	const ip = getClientIp(req)
	if (!ip) {
		return false
	}
	return isLocalNetworkIp(ip)
}

/**
 * Behind a reverse proxy, the socket's address is the proxy's own, which is always local.
 * The proxy appends the address it received the request from to `X-Forwarded-For`,
 * so the last entry of that header is the client, whatever the client itself sent.
 * Without the header (direct connection), the socket's address is the client.
 */
function getClientIp (req: NextApiRequest) {
	const header = req.headers["x-forwarded-for"]
	const entries = (Array.isArray(header) ? header.join(",") : header ?? "").split(",")
	const forwarded = entries[entries.length - 1]!.trim()
	return forwarded || req.socket.remoteAddress
}

function isLocalNetworkIp (ip: string) {
	return (
		ip === "::1"
		|| ip.startsWith("192.168.")
		|| ip.startsWith("10.0.")
		|| ip.startsWith("0.0.")
		|| ip.startsWith("127.0.")
	)
}
