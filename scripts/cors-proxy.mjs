import http from "node:http";
import { Readable } from "node:stream";

const HOST = process.env.CORS_PROXY_HOST || "127.0.0.1";
const PORT = Number.parseInt(process.env.CORS_PROXY_PORT || "12000", 10);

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

const setCorsHeaders = (res, req) => {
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

const getTargetUrl = (req) => {
	const proxyUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);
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

	setCorsHeaders(res, req);
};

const sendJsonError = (res, req, statusCode, message) => {
	setCorsHeaders(res, req);
	res.writeHead(statusCode, { "Content-Type": "application/json" });
	res.end(JSON.stringify({ error: message }));
};

const server = http.createServer(async (req, res) => {
	if (req.method === "OPTIONS") {
		setCorsHeaders(res, req);
		res.writeHead(204);
		res.end();
		return;
	}

	let targetUrl;
	try {
		targetUrl = getTargetUrl(req);
	} catch (error) {
		sendJsonError(res, req, 400, error instanceof Error ? error.message : String(error));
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
		sendJsonError(res, req, 502, error instanceof Error ? error.message : String(error));
	}
});

server.listen(PORT, HOST, () => {
	console.log(`CORS proxy listening on http://${HOST}:${PORT}`);
	console.log(`Use http://${HOST}:${PORT} as the Pi Web UI Proxy URL.`);
});
