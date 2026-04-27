import type { StorageBackend, StorageTransaction } from "@mariozechner/pi-web-ui";

/**
 * Persist settings / keys / providers in `data/config.json` and sessions under `data/session/` via local backend HTTP API (`scripts/backend.mjs`).
 */

type SessionPair = {
	data?: unknown;
	metadata?: unknown;
};

type AppConfigFile = {
	version?: number;
	settings?: Record<string, unknown>;
	providerKeys?: Record<string, string>;
	customProviders?: Record<string, unknown>;
};

type SessionWriteBatch = {
	id?: string;
	data?: unknown;
	meta?: unknown;
};

export class DiskStorageBackend implements StorageBackend {
	private configCache: AppConfigFile | null = null;

	constructor(private readonly baseUrl: string) {}

	private api(subpath: string): string {
		const base = this.baseUrl.replace(/\/$/, "");
		return `${base}${subpath}`;
	}

	/** Verify the repo backend is reachable before initializing stores */
	async ensureHealthy(): Promise<void> {
		const r = await fetch(this.api("/api/storage/health"));
		if (!r.ok) {
			const t = await r.text();
			throw new Error(`Local storage backend not reachable (${r.status}): ${t}\nStart it with: npm run backend`);
		}
	}

	private async loadConfig(): Promise<AppConfigFile> {
		if (this.configCache) {
			return this.configCache;
		}
		const r = await fetch(this.api("/api/storage/config"));
		if (!r.ok) {
			throw new Error(`Failed to read config from storage backend: ${r.status}`);
		}
		const j = (await r.json()) as AppConfigFile;
		this.configCache = {
			version: j.version ?? 1,
			settings: j.settings ?? {},
			providerKeys: j.providerKeys ?? {},
			customProviders: j.customProviders ?? {},
		};
		return this.configCache;
	}

	private async saveConfig(config: AppConfigFile): Promise<void> {
		const r = await fetch(this.api("/api/storage/config"), {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				version: config.version ?? 1,
				settings: config.settings ?? {},
				providerKeys: config.providerKeys ?? {},
				customProviders: config.customProviders ?? {},
			}),
		});
		if (!r.ok) {
			throw new Error(`Failed to save config to storage backend: ${r.status}`);
		}
		this.configCache = config;
	}

	async get<T>(storeName: string, key: string): Promise<T | null> {
		if (storeName === "sessions" || storeName === "sessions-metadata") {
			const r = await fetch(this.api(`/api/storage/session/${encodeURIComponent(key)}`));
			if (r.status === 404) {
				return null;
			}
			if (!r.ok) {
				throw new Error(`Session read failed (${r.status})`);
			}
			const pair = (await r.json()) as SessionPair;
			const piece = storeName === "sessions" ? pair.data : pair.metadata;
			return piece !== undefined ? (piece as T) : null;
		}

		const cfg = await this.loadConfig();
		if (storeName === "settings") {
			const v = cfg.settings?.[key];
			return v !== undefined ? (v as T) : null;
		}
		if (storeName === "provider-keys") {
			const v = cfg.providerKeys?.[key];
			return v !== undefined ? (v as T) : null;
		}
		if (storeName === "custom-providers") {
			const v = cfg.customProviders?.[key];
			return v !== undefined ? (v as T) : null;
		}

		throw new Error(`DiskStorageBackend: unsupported store "${storeName}"`);
	}

	async set<T>(storeName: string, key: string, value: T): Promise<void> {
		if (storeName === "sessions" || storeName === "sessions-metadata") {
			let pair: SessionPair = {};
			const prev = await fetch(this.api(`/api/storage/session/${encodeURIComponent(key)}`));
			if (prev.ok) {
				pair = ((await prev.json()) as SessionPair) ?? {};
			} else if (prev.status !== 404) {
				throw new Error(`Session load failed (${prev.status})`);
			}

			if (storeName === "sessions") {
				pair.data = value;
			} else {
				pair.metadata = value;
			}

			const put = await fetch(this.api(`/api/storage/session/${encodeURIComponent(key)}`), {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(pair),
			});
			if (!put.ok) {
				throw new Error(`Session save failed (${put.status})`);
			}
			return;
		}

		const cfg = await this.loadConfig();
		cfg.settings ??= {};
		cfg.providerKeys ??= {};
		cfg.customProviders ??= {};

		if (storeName === "settings") {
			cfg.settings[key] = value as unknown;
		} else if (storeName === "provider-keys") {
			cfg.providerKeys[key] = String(value);
		} else if (storeName === "custom-providers") {
			cfg.customProviders[key] = value as unknown;
		} else {
			throw new Error(`DiskStorageBackend: unsupported store "${storeName}"`);
		}

		await this.saveConfig(cfg);
	}

	async delete(storeName: string, key: string): Promise<void> {
		if (storeName === "sessions" || storeName === "sessions-metadata") {
			const del = await fetch(this.api(`/api/storage/session/${encodeURIComponent(key)}`), {
				method: "DELETE",
			});
			if (!del.ok && del.status !== 404) {
				throw new Error(`Session delete failed (${del.status})`);
			}
			return;
		}

		const cfg = await this.loadConfig();
		cfg.settings ??= {};
		cfg.providerKeys ??= {};
		cfg.customProviders ??= {};

		if (storeName === "settings") {
			delete cfg.settings[key];
		} else if (storeName === "provider-keys") {
			delete cfg.providerKeys[key];
		} else if (storeName === "custom-providers") {
			delete cfg.customProviders[key];
		} else {
			throw new Error(`DiskStorageBackend: unsupported store "${storeName}"`);
		}

		await this.saveConfig(cfg);
	}

	async keys(storeName: string, prefix?: string): Promise<string[]> {
		const pref = prefix ?? "";

		const matchesPrefix = (k: string) => pref === "" || k.startsWith(pref);

		if (storeName === "sessions") {
			const r = await fetch(this.api("/api/storage/sessions/metadata"));
			if (!r.ok) {
				throw new Error(`sessions metadata listing failed (${r.status})`);
			}
			const rows = (await r.json()) as Array<{ id?: string }>;
			return rows.filter((row) => row?.id && matchesPrefix(row.id)).map((row) => row.id as string);
		}

		const cfg = await this.loadConfig();

		let ks: string[] = [];
		if (storeName === "settings") {
			ks = Object.keys(cfg.settings ?? {});
		} else if (storeName === "provider-keys") {
			ks = Object.keys(cfg.providerKeys ?? {});
		} else if (storeName === "custom-providers") {
			ks = Object.keys(cfg.customProviders ?? {});
		}

		return ks.filter(matchesPrefix);
	}

	async getAllFromIndex<T>(storeName: string, indexName: string, direction?: "asc" | "desc"): Promise<T[]> {
		if (storeName !== "sessions-metadata" || indexName !== "lastModified") {
			return [];
		}

		const r = await fetch(this.api("/api/storage/sessions/metadata"));
		if (!r.ok) {
			throw new Error(`sessions metadata listing failed (${r.status})`);
		}

		let rows = (await r.json()) as T[];

		const dir = direction ?? "desc";
		if (dir === "asc") {
			rows = [...rows].reverse();
		}

		return rows;
	}

	async clear(storeName: string): Promise<void> {
		if (storeName === "sessions" || storeName === "sessions-metadata") {
			const del = await fetch(this.api("/api/storage/sessions"), {
				method: "DELETE",
			});
			if (!del.ok) {
				throw new Error(`Clear sessions failed (${del.status})`);
			}
			return;
		}

		const cfg = await this.loadConfig();
		cfg.settings ??= {};
		cfg.providerKeys ??= {};
		cfg.customProviders ??= {};

		if (storeName === "settings") {
			cfg.settings = {};
		} else if (storeName === "provider-keys") {
			cfg.providerKeys = {};
		} else if (storeName === "custom-providers") {
			cfg.customProviders = {};
		} else {
			throw new Error(`DiskStorageBackend: unsupported clear on "${storeName}"`);
		}

		await this.saveConfig(cfg);
	}

	async has(storeName: string, key: string): Promise<boolean> {
		const v = await this.get(storeName, key);
		return v !== null && v !== undefined;
	}

	async transaction<R>(
		storeNames: string[],
		mode: "readonly" | "readwrite",
		operation: (tx: StorageTransaction) => Promise<R>,
	): Promise<R> {
		const batchSessions =
			storeNames.includes("sessions") && storeNames.includes("sessions-metadata") && mode === "readwrite";

		if (!batchSessions) {
			const tx = this.passThroughTx();
			return operation(tx);
		}

		const sessionWrite: SessionWriteBatch = {};
		let batchedDeleteId: string | null = null;

		const tx: StorageTransaction = {
			get: async (sn, key) => this.get(sn, key),
			set: async (sn, key, value) => {
				if (sn === "sessions") {
					sessionWrite.id = key;
					sessionWrite.data = value;
				} else if (sn === "sessions-metadata") {
					sessionWrite.id = key;
					sessionWrite.meta = value;
				} else {
					await this.set(sn, key, value);
				}
			},
			delete: async (sn, key) => {
				if (sn === "sessions" || sn === "sessions-metadata") {
					batchedDeleteId = key;
				} else {
					await this.delete(sn, key);
				}
			},
		};

		const result = await operation(tx);

		if (batchedDeleteId) {
			const del = await fetch(this.api(`/api/storage/session/${encodeURIComponent(batchedDeleteId)}`), {
				method: "DELETE",
			});
			if (!del.ok && del.status !== 404) {
				throw new Error(`Session delete failed (${del.status})`);
			}
			return result;
		}

		if (
			sessionWrite.id !== undefined &&
			sessionWrite.id !== "" &&
			sessionWrite.data !== undefined &&
			sessionWrite.meta !== undefined
		) {
			const put = await fetch(this.api(`/api/storage/session/${encodeURIComponent(sessionWrite.id)}`), {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					data: sessionWrite.data,
					metadata: sessionWrite.meta,
				}),
			});
			if (!put.ok) {
				throw new Error(`Session batch save failed (${put.status})`);
			}
			return result;
		}

		if (sessionWrite.id !== undefined && sessionWrite.id !== "") {
			if (sessionWrite.data !== undefined) {
				await this.set("sessions", sessionWrite.id, sessionWrite.data);
			}
			if (sessionWrite.meta !== undefined) {
				await this.set("sessions-metadata", sessionWrite.id, sessionWrite.meta);
			}
		}

		return result;
	}

	private passThroughTx(): StorageTransaction {
		return {
			get: (sn, key) => this.get(sn, key),
			set: (sn, key, value) => this.set(sn, key, value),
			delete: (sn, key) => this.delete(sn, key),
		};
	}

	async getQuotaInfo(): Promise<{ usage: number; quota: number; percent: number }> {
		return { usage: 0, quota: Number.MAX_SAFE_INTEGER, percent: 0 };
	}

	async requestPersistence(): Promise<boolean> {
		return true;
	}
}
