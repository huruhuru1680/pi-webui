/**
 * Local backend: JSON disk storage under `data/` + optional CORS proxy for LLM providers.
 *
 * Storage API:
 *   GET    /api/storage/health
 *   GET    /api/storage/config
 *   PUT    /api/storage/config
 *   GET    /api/storage/session/:id
 *   PUT    /api/storage/session/:id
 *   DELETE /api/storage/session/:id
 *   GET    /api/storage/sessions/metadata
 *   DELETE /api/storage/sessions
 *
 * Proxy (existing behavior): any path with ?url=<upstream>, otherwise 400.
 *
 * Env:
 *   BACKEND_HOST / CORS_PROXY_HOST — bind host (default 127.0.0.1)
 *   BACKEND_PORT / CORS_PROXY_PORT — listen port (default 12000)
 *   PI_DATA_DIR — root data directory (default ./data)
 */

import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const HOST = process.env.BACKEND_HOST || process.env.CORS_PROXY_HOST || "127.0.0.1";
const PORT = Number.parseInt(process.env.BACKEND_PORT || process.env.CORS_PROXY_PORT || "12000", 10);

const DATA_DIR = path.resolve(process.env.PI_DATA_DIR || path.join(REPO_ROOT, "data"));
const SESSION_DIR = path.join(DATA_DIR, "session");
const CONFIG_PATH = path.join(DATA_DIR, "config.json");

/** UUID v4 */
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const DEFAULT_CONFIG = () => ({
	version: 1,
	settings: {},
	providerKeys: {},
	customProviders: {},
});

const HOP_BY_HOP_HEADERS = new Set([
	"connection",
	"content-length",
	"host",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
]);

const REQUEST_HEADERS_TO_DROP = new Set([
	...HOP_BY_HOP_HEADERS,
	"origin",
	"referer",
	"sec-fetch-dest",
	"sec-fetch-mode",
	"sec-fetch-site",
	"sec-fetch-user",
]);

const RESPONSE_HEADERS_TO_DROP = new Set([
	...HOP_BY_HOP_HEADERS,
	"access-control-allow-credentials",
	"access-control-allow-headers",
	"access-control-allow-methods",
	"access-control-allow-origin",
	"access-control-expose-headers",
	"content-encoding",
]);

const setStorageCors = (res, req) => {
	const origin = req.headers.origin || "*";
	const requestedHeaders = req.headers["access-control-request-headers"] || "*";
	res.setHeader("Access-Control-Allow-Origin", origin);
	res.setHeader("Access-Control-Allow-Methods", "GET,PUT,DELETE,OPTIONS");
	res.setHeader("Access-Control-Allow-Headers", requestedHeaders);
	res.setHeader("Access-Control-Expose-Headers", "*");
	res.setHeader("Vary", "Origin, Access-Control-Request-Headers");
};

const setProxyCorsHeaders = (res, req) => {
	const origin = req.headers.origin || "*";
	const requestedHeaders = req.headers["access-control-request-headers"] || "*";

	res.setHeader("Access-Control-Allow-Origin", origin);
	res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS,HEAD");
	res.setHeader("Access-Control-Allow-Headers", requestedHeaders);
	res.setHeader("Access-Control-Expose-Headers", "*");
	res.setHeader("Vary", "Origin, Access-Control-Request-Headers");
};

const appendProxyPathAndQuery = (targetUrl, proxyUrl) => {
	if (proxyUrl.pathname && proxyUrl.pathname !== "/") {
		targetUrl.pathname = `${targetUrl.pathname.replace(/\/$/, "")}${proxyUrl.pathname}`;
	}

	for (const [key, value] of proxyUrl.searchParams) {
		if (key !== "url") {
			targetUrl.searchParams.append(key, value);
		}
	}

	return targetUrl;
};

const getTargetUrl = (reqUrl) => {
	const proxyUrl = new URL(reqUrl || "/", `http://${HOST}:${PORT}`);
	const target = proxyUrl.searchParams.get("url");

	if (!target) {
		throw new Error("Missing required ?url=<target-url> query parameter");
	}

	const targetUrl = appendProxyPathAndQuery(new URL(target), proxyUrl);

	if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
		throw new Error("Only http: and https: target URLs are supported");
	}

	return targetUrl;
};

const copyRequestHeaders = (headers) => {
	const forwardedHeaders = new Headers();

	for (const [name, value] of Object.entries(headers)) {
		const lowerName = name.toLowerCase();
		if (REQUEST_HEADERS_TO_DROP.has(lowerName) || value === undefined) {
			continue;
		}

		if (Array.isArray(value)) {
			forwardedHeaders.set(name, value.join(", "));
		} else {
			forwardedHeaders.set(name, value);
		}
	}

	return forwardedHeaders;
};

const copyResponseHeaders = (targetResponse, res, req) => {
	for (const [name, value] of targetResponse.headers) {
		if (!RESPONSE_HEADERS_TO_DROP.has(name.toLowerCase())) {
			res.setHeader(name, value);
		}
	}

	setProxyCorsHeaders(res, req);
};

const sendJson = (res, req, statusCode, payload, corsFn = setStorageCors) => {
	corsFn(res, req);
	res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
	res.end(JSON.stringify(payload));
};

const sendJsonError = (res, req, statusCode, message, corsFn = setStorageCors) => {
	sendJson(res, req, statusCode, { error: message }, corsFn);
};

const ensureDirs = async () => {
	await fs.mkdir(DATA_DIR, { recursive: true });
	await fs.mkdir(SESSION_DIR, { recursive: true });
};

const readJsonFile = async (filePath, fallback) => {
	try {
		const raw = await fs.readFile(filePath, "utf8");
		return JSON.parse(raw);
	} catch (e) {
		if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") {
			return fallback;
		}
		throw e;
	}
};

const writeJsonAtomic = async (filePath, obj) => {
	const dir = path.dirname(filePath);
	await fs.mkdir(dir, { recursive: true });
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	await fs.writeFile(tmp, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
	await fs.rename(tmp, filePath);
};

const loadConfig = async () => {
	await ensureDirs();
	const merged = { ...DEFAULT_CONFIG(), ...(await readJsonFile(CONFIG_PATH, {})) };
	if (!merged.settings || typeof merged.settings !== "object") merged.settings = {};
	if (!merged.providerKeys || typeof merged.providerKeys !== "object") merged.providerKeys = {};
	if (!merged.customProviders || typeof merged.customProviders !== "object") merged.customProviders = {};
	return merged;
};

const sanitizeSessionId = (id) => {
	if (!SESSION_ID_RE.test(id)) {
		throw new Error("Invalid session id");
	}
	return id;
};

const sessionPath = (id) => path.join(SESSION_DIR, `${sanitizeSessionId(id)}.json`);

const readBodyJson = (req, maxBytes = 50 * 1024 * 1024) =>
	new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		req.on("data", (chunk) => {
			size += chunk.length;
			if (size > maxBytes) {
				reject(new Error("Request body too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			try {
				const raw = Buffer.concat(chunks).toString("utf8");
				if (!raw.trim()) {
					resolve(null);
					return;
				}
				resolve(JSON.parse(raw));
			} catch (e) {
				reject(e);
			}
		});
		req.on("error", reject);
	});

/** @returns {Promise<{ data: object, metadata: object } | null>} */
const readSessionFile = async (id) => {
	try {
		const raw = await fs.readFile(sessionPath(id), "utf8");
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object") return null;
		return {
			data: parsed.data ?? null,
			metadata: parsed.metadata ?? null,
		};
	} catch (e) {
		if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
		throw e;
	}
};

const handleStorage = async (req, res, pathname) => {
	if (req.method === "OPTIONS") {
		setStorageCors(res, req);
		res.writeHead(204);
		res.end();
		return;
	}

	try {
		if (pathname === "/api/storage/health" && req.method === "GET") {
			sendJson(res, req, 200, { ok: true, dataDir: DATA_DIR });
			return;
		}

		if (pathname === "/api/storage/config" && req.method === "GET") {
			const config = await loadConfig();
			sendJson(res, req, 200, config);
			return;
		}

		if (pathname === "/api/storage/config" && req.method === "PUT") {
			const body = await readBodyJson(req);
			if (!body || typeof body !== "object") {
				sendJsonError(res, req, 400, "Expected JSON object body");
				return;
			}
			await ensureDirs();
			await writeJsonAtomic(CONFIG_PATH, body);
			sendJson(res, req, 200, { ok: true });
			return;
		}

		const sessionMatch = pathname.match(/^\/api\/storage\/session\/([^/]+)$/);
		if (sessionMatch) {
			const id = sessionMatch[1];
			sanitizeSessionId(id);

			if (req.method === "GET") {
				const pair = await readSessionFile(id);
				if (!pair?.data && !pair?.metadata) {
					sendJsonError(res, req, 404, "Session not found");
					return;
				}
				sendJson(res, req, 200, pair);
				return;
			}

			if (req.method === "PUT") {
				const body = await readBodyJson(req);
				if (!body || typeof body !== "object") {
					sendJsonError(res, req, 400, "Expected JSON object body");
					return;
				}
				await ensureDirs();
				await writeJsonAtomic(sessionPath(id), body);
				sendJson(res, req, 200, { ok: true });
				return;
			}

			if (req.method === "DELETE") {
				try {
					await fs.unlink(sessionPath(id));
				} catch (e) {
					if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") throw e;
				}
				sendJson(res, req, 200, { ok: true });
				return;
			}

			sendJsonError(res, req, 405, "Method not allowed");
			return;
		}

		if (pathname === "/api/storage/sessions/metadata" && req.method === "GET") {
			await ensureDirs();
			const names = await fs.readdir(SESSION_DIR);
			const jsonFiles = names.filter((n) => n.endsWith(".json"));
			/** @type {object[]} */
			const metas = [];
			for (const file of jsonFiles) {
				const full = path.join(SESSION_DIR, file);
				try {
					const raw = await fs.readFile(full, "utf8");
					const parsed = JSON.parse(raw);
					if (parsed?.metadata && typeof parsed.metadata === "object") {
						metas.push(parsed.metadata);
					}
				} catch {
					// skip corrupt files
				}
			}
			metas.sort((a, b) => String(b.lastModified || "").localeCompare(String(a.lastModified || "")));
			sendJson(res, req, 200, metas);
			return;
		}

		if (pathname === "/api/storage/sessions" && req.method === "DELETE") {
			await ensureDirs();
			const names = await fs.readdir(SESSION_DIR);
			for (const file of names) {
				if (!file.endsWith(".json")) continue;
				await fs.unlink(path.join(SESSION_DIR, file));
			}
			sendJson(res, req, 200, { ok: true });
			return;
		}

		sendJsonError(res, req, 404, "Unknown storage route");
	} catch (e) {
		console.error(e);
		sendJsonError(res, req, 500, e instanceof Error ? e.message : String(e));
	}
};

const handleProxy = async (req, res) => {
	let targetUrl;
	try {
		targetUrl = getTargetUrl(req.url || "/");
	} catch (error) {
		sendJsonError(res, req, 400, error instanceof Error ? error.message : String(error), setProxyCorsHeaders);
		return;
	}

	const abortController = new AbortController();
	res.on("close", () => {
		if (!res.writableEnded) {
			abortController.abort();
		}
	});

	try {
		const hasRequestBody = req.method !== "GET" && req.method !== "HEAD";
		const targetResponse = await fetch(targetUrl, {
			method: req.method,
			headers: copyRequestHeaders(req.headers),
			body: hasRequestBody ? Readable.toWeb(req) : undefined,
			duplex: hasRequestBody ? "half" : undefined,
			signal: abortController.signal,
		});

		copyResponseHeaders(targetResponse, res, req);
		res.writeHead(targetResponse.status, targetResponse.statusText);

		if (!targetResponse.body) {
			res.end();
			return;
		}

		Readable.fromWeb(targetResponse.body).pipe(res);
	} catch (error) {
		if (abortController.signal.aborted) {
			return;
		}
		sendJsonError(res, req, 502, error instanceof Error ? error.message : String(error), setProxyCorsHeaders);
	}
};

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
	const pathname = url.pathname.replace(/\/$/, "") || "/";

	if (pathname.startsWith("/api/storage")) {
		await handleStorage(req, res, pathname);
		return;
	}

	if (req.method === "OPTIONS") {
		setProxyCorsHeaders(res, req);
		res.writeHead(204);
		res.end();
		return;
	}

	await handleProxy(req, res);
});

await ensureDirs();

server.listen(PORT, HOST, () => {
	console.log(`Pi backend listening on http://${HOST}:${PORT}`);
	console.log(`  Storage directory: ${DATA_DIR}`);
	console.log(`  Config file:       ${CONFIG_PATH}`);
	console.log(`  Sessions dir:      ${SESSION_DIR}`);
	console.log(`  Use http://${HOST}:${PORT} as the Pi Web UI Proxy URL for LLM requests.`);
});
