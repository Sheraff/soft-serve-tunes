// Run with node --test test/cold-start.test.cjs after installing development dependencies.
const assert = require("node:assert/strict")
const { readFileSync } = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const ts = require("typescript")

const source = readFileSync(path.join(__dirname, "../src/pages/api/cold-start.tsx"), "utf8")
const { outputText } = ts.transpileModule(source, {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
})

// Load the real handler without starting Next, opening a database or watching a directory.
function setup({ images = [], covers = [], index = async () => {} } = {}) {
	const removed = []
	const prisma = {
		image: { findMany: async () => [...images] },
		file: { findMany: async () => [] },
		track: { findMany: async () => [] },
		acoustidStorage: { deleteMany: async () => {} }
	}
	const modules = {
		"server/db/client": { prisma },
		"server/persistent/watcher": { fileWatcher: { scheduleCleanup: () => removed.push("cleanup") } },
		"server/db/createTrack": { default: index, tryAgainLater: async () => {} },
		"server/db/listFilesFromDir": { default: async folder => {
			if (!folder) return ["/library/song.flac"]
			if (covers === null) throw Object.assign(new Error(), { code: "ENOENT", path: "/library/.meta" })
			return covers
		} },
		"utils/logger": { default: () => {} },
		"utils/typedWs/server": { socketServer: { emit() {}, onConnection() {} } },
		"env/server.mjs": { env: { NEXT_PUBLIC_MUSIC_LIBRARY_FOLDER: "/library" } },
		"fs/promises": { unlink: file => removed.push(file) },
		"pages/api/cover/[id]": { removeImageEntry: id => removed.push(id) },
		path
	}
	const api = {}
	vm.runInNewContext(outputText, { exports: api, require: name => modules[name], setInterval() {}, clearInterval() {} })
	const request = (query = {}) => api.default({ query }, { setHeader() {}, status: code => ({ end: () => code }) })
	return { request, status: api.loadingStatus, prisma, removed }
}

test("a failed lookup preserves covers and a status check cannot restart the scan", async () => {
	const { request, status, prisma, removed } = setup({ covers: ["/library/.meta/art.jpg"] })
	let attempts = 0
	prisma.image.findMany = async () => {
		attempts++
		throw new Error("offline")
	}
	const first = request()
	await status.promise
	assert.equal(await first, 202)
	assert.equal(status.populated, false)
	assert.equal(await request({ status: "1" }), 204)
	assert.equal(attempts, 1)

	prisma.image.findMany = async () => [{ path: ".meta/art.jpg" }]
	const retry = request()
	await status.promise
	assert.equal(await retry, 202)
	assert.equal(status.populated, true)
	assert.deepEqual(removed, [])
})

test("a first import can create a cover after the directory walk", async () => {
	const images = []
	const { request, status, removed } = setup({
		images, covers: null, index: async () => images.push({ id: "art", path: ".meta/art.jpg" })
	})
	const first = request()
	assert.equal(await request({ status: "1" }), 202)
	await status.promise
	assert.equal(await first, 202)
	assert.equal(await request(), 204)
	assert.equal(images.length, 1)
	assert.deepEqual(removed, [])
})
